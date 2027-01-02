/**
 * @module mobile/waits
 * What waits for the person outside a chat, for a phone: the same as in "Waiting for you" on the computer. What a phone may
 * use is looked up for everything it asks. It only gets a name for each thing, made of what was shown, so an answer never
 * lands on a question that changed.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';

import { alsoText, heldAnswers, heldTitle, heldVerb } from '../shared/held-change.js';
import type { PhoneWorkspaces } from '../shared/phone-access.js';
import type { ReplyOutcome } from '../shared/phone-turns.js';
import type { PhoneWait, PhoneWaitList } from '../shared/phone-waits.js';
import { PLAN_LINE_MAX } from '../shared/plan-file.js';
import type { WorkspaceNeeds } from '../shared/plan.js';
import { questionWhy, suggestedAnswers, whoName } from '../shared/plan-words.js';
import { mapWithConcurrency } from '../utils/concurrency.js';
import type { PhoneRequest } from './computer-link.js';

const MAX_WAITS = 50;
/** All the words of one thing together. What is longer is not answered from a phone: nobody should agree to what they cannot see. */
const MAX_CHARS = 8_000;
const MAX_DONE = 100;
const AT_ONCE = 8;

interface Workspace { readonly id: string; readonly name: string; readonly cwd: string }

/** What is answered, as the computer knows it. */
export type Decision =
  | { readonly kind: 'question'; readonly key: string; readonly expected: string; readonly rev?: number; readonly dbId?: string; readonly answer: string }
  | { readonly kind: 'change'; readonly id: string; readonly dbId: string; readonly yes: boolean };

export interface WaitsOptions {
  readonly workspacesOf: (phoneId: string) => PhoneWorkspaces;
  readonly everyWorkspace: () => Promise<readonly Workspace[]>;
  /** One workspace as it is now. Null when it is gone or archived. */
  readonly workspace: (id: string) => Promise<Workspace | null>;
  readonly needs: (id: string, cwd: string) => Promise<WorkspaceNeeds>;
  /** Saves it in the plan, as the person. */
  readonly decide: (cwd: string, decision: Decision) => Promise<ReplyOutcome>;
}

type Found = { readonly shown: PhoneWait; readonly decide?: (input: { answer?: string; yes?: boolean }) => Decision | null };

const requestId = z.string().regex(/^[\w-]{1,64}$/);
const wait = z.string().max(64);
const decideInput = z.union([
  z.strictObject({ wait, requestId, answer: z.string().trim().min(1).max(PLAN_LINE_MAX).refine((text) => !text.includes('\0')) }),
  z.strictObject({ wait, requestId, yes: z.boolean() }),
]);

const since = (at: string) => Date.parse(at) || 0;

function waitsIn(phoneId: string, { id, name }: Workspace, needs: WorkspaceNeeds): Found[] {
  const found = (key: unknown, words: Omit<PhoneWait, 'wait' | 'workspaceName'>, decide?: Found['decide']): Found => {
    // Whether an agent still waits for it makes it no other question.
    const handle = createHash('sha256').update(JSON.stringify([phoneId, id, key, { ...words, waiting: undefined }])).digest('hex').slice(0, 32);
    const long = JSON.stringify(words).length > MAX_CHARS;
    const shown = { wait: handle, workspaceName: name };
    if (!long) return { shown: { ...shown, ...words }, ...(decide ? { decide } : {}) };
    const { kind, from, text, at } = words;
    return { shown: { ...shown, kind, from, text: `${Array.from(text.slice(0, 400)).slice(0, -1).join('')}…`, at, long: true } };
  };
  const questions = needs.questions.filter(({ holdsUp, waiting }) => holdsUp.length > 0 || waiting).map((question) => {
    const { id: key, title, detail, holdsUp, askedBy, waiting, rev, dbId } = question;
    const about = questionWhy(detail);
    const suggested = suggestedAnswers(detail);
    return found([key, rev, dbId], {
      kind: 'question', from: whoName(askedBy), text: title, ...(about ? { about } : {}), ...(holdsUp.length ? { holdsUp } : {}),
      ...(suggested.length ? { suggested } : {}), ...(waiting ? { waiting } : {}), at: since(question.at),
    }, ({ answer }) => answer === undefined ? null : {
      kind: 'question', key, expected: title, ...(rev === undefined ? {} : { rev }), ...(dbId === undefined ? {} : { dbId }), answer,
    });
  });
  const changes = needs.proposals.map((held) => {
    const also = alsoText(held);
    return found([held.id, held.dbId], {
      kind: 'change', from: whoName(held.by), text: heldTitle(held), ...(held.why ? { about: held.why } : {}), ...(also ? { also } : {}), ...heldAnswers(held),
      changes: held.asks.map(({ kind, title, after }) => ({ does: heldVerb(kind), text: title, ...(after ? { after } : {}) })), at: since(held.at),
    }, ({ yes }) => yes === undefined ? null : { kind: 'change', id: held.id, dbId: held.dbId, yes });
  });
  const asked = needs.chatQuestion;
  return [...questions, ...changes, ...(asked ? [found(asked.timestamp, {
    kind: 'terminal', from: whoName(asked.harness), text: asked.message, ...(asked.options?.length ? { suggested: asked.options } : {}), at: since(asked.timestamp),
  })] : [])];
}

export class PhoneWaits {
  /** Per phone, what it answered, so that asking twice saves it once. */
  private readonly done = new Map<string, Map<string, { readonly what: string; readonly result: Promise<ReplyOutcome> }>>();

  constructor(private readonly options: WaitsOptions) {}

  static knows(ask: string): boolean {
    return ask === 'waits' || ask === 'decide';
  }

  async handle(phone: { readonly id: string }, { ask, with: input }: PhoneRequest): Promise<PhoneWaitList | { outcome: ReplyOutcome }> {
    if (ask === 'waits') return this.list(phone.id);
    const parsed = decideInput.safeParse(input);
    if (!parsed.success) return { outcome: 'invalid' };
    const { requestId: id, ...rest } = parsed.data;
    const what = JSON.stringify(rest);
    const done = this.done.get(phone.id) ?? new Map<string, { readonly what: string; readonly result: Promise<ReplyOutcome> }>();
    this.done.set(phone.id, done);
    const known = done.get(id);
    if (known) return { outcome: known.what === what ? await known.result : 'invalid' };
    const result = this.decide(phone.id, rest).catch((): ReplyOutcome => 'unavailable').then((outcome) => {
      // Nothing was saved, so the person may try the same again.
      if (outcome !== 'accepted') done.delete(id);
      return outcome;
    });
    done.set(id, { what, result });
    if (done.size > MAX_DONE) done.delete(done.keys().next().value!);
    return { outcome: await result };
  }

  private async list(phoneId: string): Promise<PhoneWaitList> {
    const { everyWorkspace, needs } = this.options;
    const shared = (await everyWorkspace()).filter(({ id }) => this.mayUse(phoneId, id));
    let missed = false;
    const found = await mapWithConcurrency([...shared], AT_ONCE, async (one) => {
      try {
        return { id: one.id, waits: waitsIn(phoneId, one, await needs(one.id, one.cwd)) };
      } catch {
        // One that cannot be read says nothing about the others.
        missed = true;
        return { id: one.id, waits: [] };
      }
    });
    // Reading took a moment, in which the phone may have lost one.
    const waits = found.flatMap(({ id, waits: here }) => this.mayUse(phoneId, id) ? here.map(({ shown }) => shown) : [])
      .sort((a, b) => (a.at || Infinity) - (b.at || Infinity) || 0);
    return { waits: waits.slice(0, MAX_WAITS), most: PLAN_LINE_MAX, ...(missed || waits.length > MAX_WAITS ? { more: true as const } : {}) };
  }

  private async decide(phoneId: string, { wait: handle, ...input }: { wait: string; answer?: string; yes?: boolean }): Promise<ReplyOutcome> {
    const { everyWorkspace, workspace, needs, decide } = this.options;
    let missed = false;
    for (const one of await everyWorkspace()) {
      if (!this.mayUse(phoneId, one.id)) continue;
      const here = await needs(one.id, one.cwd).catch(() => null);
      if (!here) missed = true;
      const found = here && waitsIn(phoneId, one, here).find(({ shown }) => shown.wait === handle);
      if (!found) continue;
      const decision = found.decide?.(input);
      if (!decision) return 'invalid';
      const now = await workspace(one.id);
      return now?.cwd === one.cwd && this.mayUse(phoneId, one.id) ? decide(one.cwd, decision) : 'unavailable';
    }
    return missed ? 'unavailable' : 'stale';
  }

  private mayUse(phoneId: string, workspaceId: string): boolean {
    const granted = this.options.workspacesOf(phoneId);
    return granted === 'all' || granted.includes(workspaceId);
  }
}
