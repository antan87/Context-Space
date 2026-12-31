/**
 * @module mobile/phones
 * The phones this computer knows, and this computer's own key. A phone is its public key: there is no password or token
 * that could be copied from here and used. The file is only for this user, and one process at a time uses it, so a phone
 * that is removed is gone everywhere at once.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';

import { getErrorCode } from '../utils/errors.js';
import { atomicWriteFile } from '../utils/fs-safety.js';
import { acquireLock, createMutationQueue, type ReleaseLock } from '../utils/locks.js';
import { NOISE_KEY_BYTES, type NoiseKeyPair } from '../shared/noise.js';
import type { PhoneWorkspaces } from '../shared/phone-access.js';
import { MAX_PHONE_NAME, fromBase64Url, toBase64Url } from '../shared/phone-link.js';
import { RELAY_SECRET_BYTES, isRingTarget, type RingTarget } from '../shared/phone-relay.js';
import { nodeNoiseCrypto, publicKeyFor } from './node-crypto.js';

export const MAX_PHONES = 10;

const keyText = z.string().refine((text) => {
  try {
    return fromBase64Url(text).length === NOISE_KEY_BYTES;
  } catch {
    return false;
  }
});
const phoneSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1).max(MAX_PHONE_NAME),
  publicKey: keyText,
  /** The workspaces it may see. Unless the person chose all of them, a new one is not in it until they add it. */
  workspaces: z.union([z.literal('all'), z.array(z.string().min(1))]),
  /** It may also allow what an agent asks permission for. */
  approves: z.literal(true).optional(),
  /** Where it is rung when an agent waits. Only there while the person wants that. */
  ring: z.custom<RingTarget>(isRingTarget).optional(),
  addedAt: z.string(),
  lastSeenAt: z.string().optional(),
});
const fileSchema = z.strictObject({
  version: z.literal(1), on: z.boolean(), privateKey: keyText, phones: z.array(phoneSchema).max(MAX_PHONES),
  /** The secret stays the same when it is turned off, so phones find this computer again. */
  away: z.strictObject({ on: z.boolean(), secret: keyText }).optional(),
});

export type Phone = Readonly<z.infer<typeof phoneSchema>>;
type PhonesFile = z.infer<typeof fileSchema>;

export class PhonesError extends Error {
  override readonly name = 'PhonesError';
}

async function readFile(file: string): Promise<PhonesFile> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (getErrorCode(error) !== 'ENOENT') throw error;
    return { version: 1, on: false, privateKey: toBase64Url(nodeNoiseCrypto.generateKeyPair().privateKey), phones: [] };
  }
  try {
    return fileSchema.parse(JSON.parse(text));
  } catch {
    // Never replaced by a new one: that would silently forget every phone and this computer's key.
    throw new PhonesError(`The list of phones cannot be read, so no phone can connect. Move ${file} away to start again.`);
  }
}

const once = (workspaces: PhoneWorkspaces) => (workspaces === 'all' ? workspaces : [...new Set(workspaces)]);

const fileIn = (dir: string) => path.join(dir, 'phones.json');

export class Phones {
  private readonly removed = new Set<(phoneId: string) => void>();
  private readonly gone = new Set<string>();
  /** Removed here, but still in the file, because writing it failed. */
  private readonly unsaved = new Map<string, Phone>();
  /** May not approve, whatever the file says, until switching it on was saved. */
  private readonly approvingOff = new Set<string>();
  /** The last time each phone's right to approve was chosen. What was chosen before that no longer switches it on. */
  private readonly chosen = new Map<string, number>();
  private choices = 0;
  private readonly inTurn = createMutationQueue();
  readonly computerKeys: NoiseKeyPair;

  private constructor(private readonly file: string, private data: PhonesFile, private readonly release: ReleaseLock) {
    const privateKey = fromBase64Url(data.privateKey);
    this.computerKeys = { privateKey, publicKey: publicKeyFor(privateKey) };
  }

  static async exist(dir: string): Promise<boolean> {
    return fs.access(fileIn(dir)).then(() => true, () => false);
  }

  /** Looks without taking the file. One that cannot be read counts as on, so that opening it says what is wrong. */
  static async isOn(dir: string): Promise<boolean> {
    if (!await Phones.exist(dir)) return false;
    return readFile(fileIn(dir)).then(({ on }) => on, () => true);
  }

  static async open(dir: string): Promise<Phones> {
    const file = fileIn(dir);
    const release = await acquireLock(`${file}.lock`, {
      staleMs: 30_000, timeoutMs: 0, timeoutMessage: 'Another ContextSpace on this computer already connects to phones. Change it there, or close it.',
    });
    try {
      const phones = new Phones(file, await readFile(file), release);
      await phones.save(phones.data);
      return phones;
    } catch (error) {
      await release();
      throw error;
    }
  }

  async close(): Promise<void> {
    // The last chance for a removal that could not be written.
    await this.inTurn(async () => {
      if (this.unsaved.size) await this.save(this.data).catch(() => undefined);
    });
    await this.release();
  }

  /** Whether the person lets phones connect to this computer. */
  get on(): boolean {
    return this.data.on;
  }

  async setOn(on: boolean): Promise<void> {
    await this.inTurn(async () => {
      if (this.data.on === on) return;
      await this.save({ ...this.data, on });
      this.data = { ...this.data, on };
    });
  }

  /** What this computer shows the relay, while phones may also connect from elsewhere. */
  get awaySecret(): Uint8Array | null {
    return this.data.away?.on ? fromBase64Url(this.data.away.secret) : null;
  }

  async setAway(on: boolean): Promise<void> {
    await this.inTurn(async () => {
      if ((this.data.away?.on ?? false) === on) return;
      const away = { on, secret: this.data.away?.secret ?? toBase64Url(randomBytes(RELAY_SECRET_BYTES)) };
      await this.save({ ...this.data, away });
      this.data = { ...this.data, away };
    });
  }

  list(): readonly Phone[] {
    return this.data.phones;
  }

  /** Cut off now, but back after a restart unless removing them again works. */
  removedButNotSaved(): readonly Phone[] {
    return [...this.unsaved.values()];
  }

  byKey(publicKey: Uint8Array): Phone | undefined {
    const text = toBase64Url(publicKey);
    return this.data.phones.find((phone) => phone.publicKey === text);
  }

  /** Asked again for everything a phone does, so a change counts at once, also for a phone that is connected. */
  mayUse(phoneId: string, workspaceId: string): boolean {
    return this.data.phones.some((phone) => phone.id === phoneId && (phone.workspaces === 'all' || phone.workspaces.includes(workspaceId)));
  }

  /** Also asked again every time. */
  mayApprove(phoneId: string): boolean {
    return !this.approvingOff.has(phoneId) && this.data.phones.some((phone) => phone.id === phoneId && phone.approves === true);
  }

  has(phoneId: string): boolean {
    return this.data.phones.some((phone) => phone.id === phoneId);
  }

  /** A phone that pairs again keeps its place, with the name and workspaces it has now. */
  async add(phone: { readonly name: string; readonly publicKey: Uint8Array; readonly workspaces: PhoneWorkspaces; readonly approves?: boolean }): Promise<Phone> {
    const publicKey = toBase64Url(phone.publicKey);
    const choice = ++this.choices;
    let added: Phone | undefined;
    await this.change((phones) => {
      const known = phones.find((other) => other.publicKey === publicKey);
      if (!known && phones.length >= MAX_PHONES) throw new PhonesError(`Up to ${MAX_PHONES} phones can be connected. Remove one first.`);
      if (known && (this.chosen.get(known.id) ?? 0) < choice) this.chosen.set(known.id, choice);
      added = phoneSchema.parse({
        id: known?.id ?? randomUUID(), name: phone.name, publicKey, workspaces: once(phone.workspaces),
        ...(phone.approves ? { approves: true } : {}), addedAt: new Date().toISOString(),
      });
      return [...phones.filter((other) => other !== known), added];
    });
    this.allowIfLast(added!, choice);
    return added!;
  }

  async setWorkspaces(phoneId: string, workspaces: PhoneWorkspaces): Promise<void> {
    await this.changeOne(phoneId, (phone) => ({ ...phone, workspaces: once(workspaces) }));
  }

  /** Next to what the phone has when this is saved, so a choice made elsewhere meanwhile stays. */
  async addWorkspace(phoneId: string, workspace: string): Promise<void> {
    await this.changeOne(phoneId, (phone) => (phone.workspaces === 'all' ? phone : { ...phone, workspaces: once([...phone.workspaces, workspace]) }));
  }

  async setRing(phoneId: string, ring: RingTarget | null): Promise<void> {
    const now = this.data.phones.find(({ id }) => id === phoneId)?.ring;
    if (now?.token === ring?.token && now?.service === ring?.service) return;
    await this.changeOne(phoneId, ({ ring: _before, ...phone }) => ({ ...phone, ...(ring ? { ring } : {}) }));
  }

  /** Off takes effect at once, before the file is written, and stays so here should the write fail. */
  async setApproves(phoneId: string, on: boolean): Promise<void> {
    const change = this.changeOne(phoneId, ({ approves: _before, ...phone }) => ({ ...phone, ...(on ? { approves: true as const } : {}) }));
    const choice = ++this.choices;
    this.chosen.set(phoneId, choice);
    if (on) {
      await change;
      this.allowIfLast({ id: phoneId, approves: true }, choice);
      return;
    }
    this.approvingOff.add(phoneId);
    await change.catch((error: unknown) => {
      if (error instanceof PhonesError) throw error;
      throw new PhonesError('This phone can no longer approve, but that could not be saved. It can again after ContextSpace restarts. Turn it on and off to try again.', { cause: error });
    });
  }

  private allowIfLast({ id, approves }: Pick<Phone, 'id' | 'approves'>, choice: number): void {
    if (approves && (this.chosen.get(id) ?? choice) === choice) this.approvingOff.delete(id);
  }

  async seen(phoneId: string): Promise<void> {
    await this.changeOne(phoneId, (phone) => ({ ...phone, lastSeenAt: new Date().toISOString() }));
  }

  /** Takes effect at once, before the file is written. Should the write fail, it says so, and can be done again. */
  async remove(phoneId: string): Promise<void> {
    const without = (phones: readonly Phone[]) => phones.filter((phone) => phone.id !== phoneId);
    const phone = this.data.phones.find(({ id }) => id === phoneId);
    this.gone.add(phoneId);
    this.data = { ...this.data, phones: without(this.data.phones) };
    for (const listener of this.removed) listener(phoneId);
    await this.inTurn(async () => {
      this.data = { ...this.data, phones: without(this.data.phones) };
      await this.save(this.data).catch((error: unknown) => {
        if (phone) this.unsaved.set(phoneId, phone);
        throw new PhonesError('The phone is disconnected, but this could not be saved. It can connect again after ContextSpace restarts. Try again.', { cause: error });
      });
    });
  }

  onRemoved(listener: (phoneId: string) => void): () => void {
    this.removed.add(listener);
    return () => this.removed.delete(listener);
  }

  private async changeOne(phoneId: string, change: (phone: Phone) => Phone): Promise<void> {
    await this.change((phones) => {
      if (!phones.some((phone) => phone.id === phoneId)) throw new PhonesError('This phone is no longer connected.');
      return phones.map((phone) => (phone.id === phoneId ? change(phone) : phone));
    });
  }

  private async change(next: (phones: readonly Phone[]) => Phone[]): Promise<void> {
    await this.inTurn(async () => {
      const phones = next(this.data.phones);
      await this.save({ ...this.data, phones });
      // One may have been removed while this was written. Its removal waits for its turn to write.
      this.data = { ...this.data, phones: phones.filter((phone) => !this.gone.has(phone.id)) };
    });
  }

  private async save(data: PhonesFile): Promise<void> {
    await atomicWriteFile(this.file, `${JSON.stringify(data, null, 2)}\n`, undefined, { mode: 0o600, renameOnly: true });
    for (const id of [...this.unsaved.keys()]) {
      if (!data.phones.some((phone) => phone.id === id)) this.unsaved.delete(id);
    }
  }
}
