/**
 * @module mcp/screen-tools
 * Tools that let the AI drive the screen: open a document or diff beside the
 * chat, leave a note on a line, suggest the next move, and ask what the user is
 * looking at. They only show things: none edits a file, and none presses a key
 * for the user. Now is stored alongside the plan.
 */

import * as fs from 'node:fs/promises';
import { z } from 'zod';
import {
  SCREEN_COMMENT_LIMIT, SCREEN_NOTE_LIMIT, SCREEN_PATH_MAX_LENGTH, SCREEN_REASON_LIMIT, SCREEN_TEXT_LIMIT, SCREEN_TITLE_LIMIT,
} from '../core/board/screen-limits.js';
import type { PullRequestListItem } from '../core/commits/pull-request-view.js';
import { cleanRelativePath } from '../core/board/screen-clean.js';
import { PLAN_LINE_MAX, findPlanItem } from '../core/plan/plan-file.js';
import { mcpActorName } from './actor.js';
import type { NexusFlowTool } from './tools.js';

const harness = z.string().max(40).optional().describe('Optional name of the assistant calling this, for example "claude" or "codex".');
const repo = z.string().max(200).optional().describe('Name of one of the workspace repositories. Only needed when the path is relative to that repository and could be ambiguous.');
const line = z.number().int().min(1).max(10_000_000);

interface ScreenToolContext { root: string; workspacePath: string }

function friendly(error: unknown): string {
  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    return issue ? `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}` : 'The input is not valid.';
  }
  return error instanceof Error ? error.message : String(error);
}

function screenTool<T extends z.ZodObject>(
  name: string,
  description: string,
  schema: T,
  action: (input: z.output<T>, ctx: ScreenToolContext) => Promise<unknown>,
  readOnly = false,
): NexusFlowTool {
  const inputSchema = z.toJSONSchema(schema, { io: 'input' });
  return {
    name,
    description,
    annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: !readOnly ? false : true, openWorldHint: false },
    inputSchema: {
      ...inputSchema,
      additionalProperties: false,
      properties: {
        ...inputSchema.properties,
        workspaceId: { type: 'string', description: 'Optional ID/branchName of the workspace. Defaults to the workspace this server is bound to (or the current directory). Interactive and full sessions may name another workspace; other roles get an error for a different workspace.' },
      },
    },
    handler: async (args, ctx) => {
      try {
        const { workspaceId: _workspaceId, ...input } = args;
        z.string().optional().parse(_workspaceId);
        const validated = schema.strict().parse(input) as z.output<T>;
        const { findWorkspaceRoot, loadFeatureConfig } = await import('../core/workspace/workspace.js');
        if (!(await loadFeatureConfig(ctx.workspacePath))) throw new Error('Workspace not found.');
        // This server can be started below the workspace root; the ledgers live at the root.
        const root = (await findWorkspaceRoot(ctx.workspacePath)) ?? ctx.workspacePath;
        const result = await action(validated, { root, workspacePath: ctx.workspacePath });
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: friendly(error) }] };
      }
    },
  };
}

const DOCUMENT_EXTENSIONS = /\.(md|markdown|txt|html?|pdf|csv|json)$/i;

/** Reads one bounded text snapshot for both line validation and the saved anchor. */
async function lineText(absolute: string): Promise<string | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    // One open file for the check and the read, so they cannot be two different files.
    handle = await fs.open(absolute, 'r');
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return undefined;
    const content = await handle.readFile('utf8');
    if (content.includes('\u0000')) return undefined;
    return content;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

const SHOWN = 'It is shown to the user beside their chat. This only opens it: they decide whether to look, so keep going and say in the chat what to look at.';

const showSchema = z.object({
  path: z.string().max(SCREEN_PATH_MAX_LENGTH).optional().describe('A file or document inside the workspace, relative to the workspace folder or to a repository, or an absolute path inside either. For view "pull-request", a file path in that pull request. Required unless you are showing every change in a repository or a pull request.'),
  repo,
  view: z.enum(['document', 'file', 'diff', 'pull-request']).optional().describe('document for something to read, file for code, diff for changes, pull-request for the pull request view beside the chat. Chosen from the path when left out.'),
  line: line.optional().describe('First line to bring into view and highlight.'),
  endLine: line.optional().describe('Last line of a highlighted range. Not before line.'),
  number: line.optional().describe('Pull request number (view "pull-request" only). Defaults to the branch’s one open pull request.'),
  tab: z.enum(['code', 'comments', 'checks']).optional().describe('Pull request tab to open (view "pull-request" only): code, comments, or checks.'),
  comment: z.string().min(1).max(SCREEN_COMMENT_LIMIT).optional().describe('A pull request comment id (such as discussion_r123 or issuecomment-456) or its pull request comment URL (view "pull-request" only).'),
  note: z.string().max(SCREEN_NOTE_LIMIT).optional().describe('One short sentence on why you are showing it.'),
  harness,
});

const GITHUB_PR_PATH = /^\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/;
const GITHUB_COMMENT_FRAGMENT = /^(discussion_r\d+|issuecomment-\d+|pullrequestreview-\d+)$/;
const COMMENT_ID_PLAIN = /^(?:discussion_r\d+|issuecomment-\d+|pullrequestreview-\d+|\d+)$/;

function parseGithubPrUrl(raw: string): { hostRepo: string; number: number } | null {
  try {
    const url = new URL(raw);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.hostname.toLowerCase() !== 'github.com') return null;
    const match = GITHUB_PR_PATH.exec(url.pathname);
    if (!match) return null;
    const num = Number(match[2]);
    if (!Number.isInteger(num) || num < 1) return null;
    return { hostRepo: match[1]!, number: num };
  } catch {
    return null;
  }
}

function cleanPullRequestComment(raw: string, pr: PullRequestListItem): string {
  const trimmed = raw.trim();
  if (pr.host === 'azure') {
    try {
      const expected = new URL(pr.url);
      const url = new URL(trimmed);
      const thread = url.searchParams.get('discussionId');
      if (url.origin === expected.origin && url.pathname === expected.pathname &&
          thread && /^\d+$/.test(thread) && /^#comment-\d+$/.test(url.hash)) {
        return expected.href + '?discussionId=' + thread + url.hash;
      }
    } catch { /* Invalid comment URL. */ }
    throw new Error(`Give an Azure DevOps comment link on ${pr.repo} #${pr.number}.`);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error('Give a GitHub pull request comment link or comment id.');
    }
    if (url.hostname.toLowerCase() !== 'github.com') {
      throw new Error(`That comment is not on ${pr.repo} #${pr.number}.`);
    }
    const pathMatch = GITHUB_PR_PATH.exec(url.pathname);
    const fragment = url.hash.startsWith('#') ? url.hash.slice(1) : '';
    const fragmentMatch = GITHUB_COMMENT_FRAGMENT.exec(fragment);
    if (!pathMatch || !fragmentMatch) {
      throw new Error('Give a GitHub pull request comment link (with #discussion_r… or #issuecomment-…) or comment id.');
    }
    const expected = parseGithubPrUrl(pr.url);
    const linkHostRepo = pathMatch[1]!.toLowerCase();
    const linkNumber = Number(pathMatch[2]);
    if (expected && (linkHostRepo !== expected.hostRepo.toLowerCase() || linkNumber !== expected.number)) {
      throw new Error(`That comment is not on ${pr.repo} #${pr.number}.`);
    }
    if (!expected && linkNumber !== pr.number) {
      throw new Error(`That comment is not on ${pr.repo} #${pr.number}.`);
    }
    return fragmentMatch[1]!;
  }
  const id = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (!COMMENT_ID_PLAIN.test(id)) {
    throw new Error('Give a GitHub pull request comment link or comment id (such as discussion_r123 or issuecomment-456).');
  }
  return id;
}

/** The path as given (a folder named like the repository can be real); the PR view matches it to the PR's files. */
function cleanPullRequestPath(raw: string): string {
  const cleaned = cleanRelativePath(raw.trim().replace(/\\/g, '/'));
  if (!cleaned) throw new Error('The pull request file path must be a relative path inside the repository.');
  return cleaned;
}

const annotateSchema = z.object({
  path: z.string().min(1).max(SCREEN_PATH_MAX_LENGTH).describe('The file or document the note is about.'),
  repo,
  line: line.describe('The first source line the note is attached to.'),
  endLine: line.optional().describe('The last source line, inclusive. Defaults to line; cannot be before it or past the file.'),
  text: z.string().min(1).max(SCREEN_TEXT_LIMIT).describe('The note itself, in a few sentences at most.'),
  tag: z.enum(['question', 'risk', 'todo']).optional().describe('question for something you need decided (the default), risk for a concern, todo for something left to do.'),
  harness,
});

const nextSchema = z.object({
  title: z.string().min(1).max(SCREEN_TITLE_LIMIT).describe('The next move, as a short imperative: "Answer two questions in the plan".'),
  reason: z.string().min(1).max(SCREEN_REASON_LIMIT).describe('Why this is the next move, in a sentence or two.'),
  path: z.string().max(SCREEN_PATH_MAX_LENGTH).optional().describe('A file the move starts from, opened when the user takes it.'),
  repo,
  line: line.optional(),
  harness,
});

const contextSchema = z.object({ harness });

const currentStepSchema = z.object({
  step: z.string().min(1).max(PLAN_LINE_MAX).optional().describe('The step you are starting, as its key or the start of its words in PLAN.md.'),
  clear: z.boolean().optional().describe('true says no step is being worked on.'),
  harness,
});

export const screenTools: NexusFlowTool[] = [
  screenTool(
    'show_in_reader',
    `Open a document, a file at a line, a diff, or a pull request (view "pull-request") beside the user's chat. Use it when you want the user to read something you wrote or changed, or when they ask about the pull request (what a reviewer said, what changed, what is left before merge), and say in your answer what you opened. It only shows the thing: nothing is edited, and the user decides whether to look. Showing the same thing twice within a minute is ignored.`,
    showSchema,
    async (input, { root, workspacePath }) => {
      const [{ resolveScreenRepo, resolveScreenTarget }, { appendScreenEvent }] = await Promise.all([
        import('../core/board/screen-paths.js'),
        import('../core/board/screen-events.js'),
      ]);
      if (input.view === 'pull-request') {
        if (input.line !== undefined && input.path === undefined) {
          throw new Error('line needs a path.');
        }
        if (input.endLine !== undefined && (input.line === undefined || input.endLine < input.line)) {
          throw new Error('endLine needs a line, and cannot come before it.');
        }
        const [{ listPullRequests }, resolvedRepo] = await Promise.all([
          import('../core/commits/pull-request-view.js'),
          input.repo !== undefined ? resolveScreenRepo(workspacePath, input.repo) : Promise.resolve(undefined),
        ]);
        const list = await listPullRequests(root, { refresh: false });
        const candidates = resolvedRepo
          ? list.pullRequests.filter((p) => p.repo.toLowerCase() === resolvedRepo.name.toLowerCase())
          : list.pullRequests;
        let pr: PullRequestListItem;
        if (input.number !== undefined) {
          const matches = candidates.filter((p) => p.number === input.number);
          if (matches.length === 0) {
            throw new Error(resolvedRepo
              ? `Pull request #${input.number} is not on ${resolvedRepo.name} in this workspace.`
              : `Pull request #${input.number} is not one of this workspace’s pull requests.`);
          }
          if (matches.length > 1) {
            throw new Error(`Several repositories have pull request #${input.number} (${matches.map((p) => p.repo).join(', ')}); pass repo to choose one.`);
          }
          pr = matches[0]!;
        } else {
          // The current branch's comes before one left open on an earlier branch.
          const allOpen = candidates.filter((p) => p.state === 'OPEN');
          const ofNow = allOpen.filter((p) => !p.earlierBranch);
          const open = ofNow.length ? ofNow : allOpen;
          if (open.length === 0) {
            throw new Error(resolvedRepo
              ? `${resolvedRepo.name} has no open pull request on this branch.`
              : 'This workspace has no open pull request on its branch.');
          }
          if (open.length > 1) {
            throw new Error(`Several repositories have open pull requests (${open.map((p) => `${p.repo} #${p.number}`).join(', ')}); pass repo or number to choose one.`);
          }
          pr = open[0]!;
        }
        const prPath = input.path !== undefined ? cleanPullRequestPath(input.path) : undefined;
        const commentId = input.comment !== undefined ? cleanPullRequestComment(input.comment, pr) : undefined;
        const { status, event } = await appendScreenEvent(root, {
          harness: input.harness,
          event: 'show',
          payload: {
            view: 'pull-request',
            repo: pr.repo,
            number: pr.number,
            ...(input.tab ? { tab: input.tab } : {}),
            ...(prPath ? { path: prPath } : {}),
            ...(input.line !== undefined ? { line: input.line } : {}),
            ...(input.endLine !== undefined ? { endLine: input.endLine } : {}),
            ...(commentId ? { comment: commentId } : {}),
            ...(input.note ? { note: input.note } : {}),
          },
        });
        return {
          status,
          view: 'pull-request' as const,
          repo: pr.repo,
          number: pr.number,
          ...(input.tab ? { tab: input.tab } : {}),
          ...(prPath ? { path: prPath } : {}),
          ...(input.line !== undefined ? { line: input.line } : {}),
          ...(commentId ? { comment: commentId } : {}),
          message: status === 'shown' ? SHOWN : 'The user was already shown this a moment ago.',
          eventId: event.id,
        };
      }
      if (input.number !== undefined || input.tab !== undefined || input.comment !== undefined) {
        throw new Error('number, tab and comment only apply when view is "pull-request".');
      }
      let target: { path?: string; repo?: string } = {};
      let view = input.view;
      if (input.path !== undefined) {
        const resolved = await resolveScreenTarget(workspacePath, { path: input.path, repo: input.repo });
        view ??= resolved.repo ? 'file' : DOCUMENT_EXTENSIONS.test(resolved.path) ? 'document' : 'file';
        if (resolved.isDirectory && view !== 'diff') throw new Error(`"${input.path}" is a folder. Name a file, or use view "diff" with the repository.`);
        target = { path: resolved.path, repo: resolved.repo };
      } else {
        if (view !== undefined && view !== 'diff') throw new Error('Give a path, or use view "diff" with a repository to show every change.');
        if (!input.repo) throw new Error('Give a path, or a repository to show its changes.');
        const found = await resolveScreenRepo(workspacePath, input.repo);
        view = 'diff';
        target = { repo: found.name };
      }
      if (input.endLine !== undefined && (input.line === undefined || input.endLine < input.line)) {
        throw new Error('endLine needs a line, and cannot come before it.');
      }
      const { status, event } = await appendScreenEvent(root, {
        harness: input.harness,
        event: 'show',
        payload: { view: view!, ...target, line: input.line, endLine: input.endLine, note: input.note },
      });
      return { status, view, ...target, ...(input.line ? { line: input.line } : {}), message: status === 'shown' ? SHOWN : 'The user was already shown this a moment ago.', eventId: event.id };
    },
  ),

  screenTool(
    'annotate_document',
    `Leave a lasting note on a line or range of a file or document. The file opens beside the user's chat and the note is drawn in its margin, labelled as yours, until the user presses Done. Use tag question for something you need decided, risk for a concern, todo for something left to do. It never changes the file. The file and line must exist.`,
    annotateSchema,
    async (input, { root, workspacePath }) => {
      const [{ resolveScreenTarget }, { addLineNote, lineAnchor }, { appendScreenEvent }] = await Promise.all([
        import('../core/board/screen-paths.js'),
        import('../core/commits/line-notes.js'),
        import('../core/board/screen-events.js'),
      ]);
      const resolved = await resolveScreenTarget(workspacePath, { path: input.path, repo: input.repo });
      if (resolved.isDirectory) throw new Error(`"${input.path}" is a folder. Name a file.`);
      const endLine = input.endLine ?? input.line;
      if (endLine < input.line) throw new Error('endLine cannot come before line.');
      const snapshot = await lineText(resolved.absolute);
      const lines = snapshot === undefined ? undefined : snapshot.split('\n').length - (snapshot.endsWith('\n') ? 1 : 0);
      if (lines !== undefined && input.line > lines) throw new Error(`"${resolved.path}" has ${lines} lines, so line ${input.line} does not exist.`);
      if (lines !== undefined && endLine > lines) throw new Error(`"${resolved.path}" has ${lines} lines, so endLine ${endLine} does not exist.`);
      if (input.endLine !== undefined && lines === undefined) throw new Error('A range requires a readable text file under 2 MB.');
      const content = snapshot ?? '';
      const note = await addLineNote(root, { path: resolved.path, repo: resolved.repo, line: input.line, endLine, text: input.text, tag: input.tag ?? 'question', harness: input.harness?.trim() || 'ai', ...lineAnchor(content, input.line, endLine) });
      const { status, event } = await appendScreenEvent(root, {
        harness: input.harness,
        event: 'annotate',
        payload: { path: resolved.path, repo: resolved.repo, line: input.line, ...(input.endLine !== undefined ? { endLine } : {}), text: input.text, tag: input.tag ?? 'question' },
      });
      return { status, path: resolved.path, ...(resolved.repo ? { repo: resolved.repo } : {}), line: input.line, endLine, noteId: note.id, message: 'The note is pinned beside those lines until the user presses Done.', eventId: event.id };
    },
  ),

  screenTool(
    'suggest_next',
    `Tell the user the one next move you suggest, with the reason. It appears as a Next button in the progress strip, and a newer suggestion replaces the older one. Call it at the end of a turn when there is a clear next step for the user. It is a suggestion only: nothing happens until they choose it.`,
    nextSchema,
    async (input, { root, workspacePath }) => {
      const [{ resolveScreenTarget }, { appendScreenEvent }] = await Promise.all([
        import('../core/board/screen-paths.js'),
        import('../core/board/screen-events.js'),
      ]);
      let target: { path?: string; repo?: string; line?: number } = {};
      if (input.path !== undefined) {
        const resolved = await resolveScreenTarget(workspacePath, { path: input.path, repo: input.repo });
        target = { path: resolved.path, repo: resolved.repo, line: input.line };
      }
      const { status, event } = await appendScreenEvent(root, {
        harness: input.harness,
        event: 'next',
        payload: { title: input.title, reason: input.reason, ...target },
      });
      return { status, title: event.event === 'next' ? event.payload.title : input.title, message: status === 'shown' ? 'The suggestion is in the user\'s progress strip.' : 'The user already has this suggestion.', eventId: event.id };
    },
  ),

  screenTool(
    'get_screen_context',
    `Ask what the user is looking at: the open file or document, any text they selected, and what they have marked reviewed. It answers only if the user switched sharing on in the app, and says so when they have not. If it is off, do not ask the user to switch it on: ask your question in the chat instead.`,
    contextSchema,
    async (_input, { root }) => {
      const { readScreenContext } = await import('../core/board/screen-context.js');
      return readScreenContext(root);
    },
    true,
  ),

  screenTool(
    'set_current_step',
    `Say which plan step you are working on now, when you start it. The board and the header then show that step as Now, with your name and when; without it they show only the plan's order as "Next up". Give the step (its key, or the start of its words); clear: true says none. It shows where you are. In a file-based workspace PLAN.md is not changed. Ticking or removing the step clears Now.`,
    currentStepSchema,
    async (input, { root, workspacePath }) => {
      const { storeOf } = await import('../core/database/workspace-db-app.js');
      const database = storeOf(root) === 'database';
      const by = await mcpActorName(input.harness);
      if (input.clear) {
        if (database) {
          const { changePlanDbForApp } = await import('../core/plan/plan-db-app.js');
          await changePlanDbForApp(root, { type: 'now-clear' }, { by });
        } else {
          const { clearPlanNow } = await import('../core/plan/plan-file-store.js');
          await clearPlanNow(workspacePath);
        }
        return { cleared: true, message: 'No step is marked as being worked on.' };
      }
      if (!input.step) throw new Error('Give the step you are working on, or clear: true.');
      const read = database ? (await (await import('../core/plan/plan-db-app.js')).planDbParts(root, 0)).read : undefined;
      const plan = read?.plan ?? (await (await import('../core/plan/plan-file-store.js')).readPlanFile(workspacePath)).plan;
      const item = findPlanItem(plan, input.step, 'step');
      let text: string;
      if (read && 'text' in item) {
        const { changePlanDbForApp } = await import('../core/plan/plan-db-app.js');
        await changePlanDbForApp(root, { type: 'now', key: item.key }, { by, read });
        text = item.text;
      } else {
        const { setPlanNow } = await import('../core/plan/plan-file-store.js');
        text = (await setPlanNow(workspacePath, item.key, by)).text;
      }
      return { step: text, message: `The board shows "${text}" as Now.` };
    },
  ),
];
