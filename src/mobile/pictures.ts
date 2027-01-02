/**
 * @module mobile/pictures
 * The pictures of a chat that are files in the workspace: the ones a reply shows or links to, and the ones an agent wrote.
 * The window finds them while it draws. A phone cannot look in the workspace, so it is told with each reply.
 */

import { classifyMarkdownLink, isPicturePath, markdownLinksIn, toWorkspaceRelative } from '../shared/markdown-links.js';
import type { OpenChat } from './chats.js';

export interface ReplyPictures {
  /** Shown in the text, by what the text calls them. */
  readonly shown: { readonly href: string; readonly path: string }[];
  /** They go below the text. */
  readonly below: string[];
}

/**
 * By the id of the reply. A picture that was written goes with the last reply of its agent in that turn, never by itself:
 * the phone and the computer must agree on which message is the newest. `written` is for a phone that may see what a step did.
 */
export function picturesOf({ entries, room }: OpenChat, cwd: string, written: boolean): Map<string, ReplyPictures> {
  const found = new Map<string, ReplyPictures>();
  const of = (id: string) => found.get(id) ?? found.set(id, { shown: [], below: [] }).get(id)!;
  let made = new Map<string, string | undefined>();
  let linked = new Map<string, string>();
  let shown = new Set<string>();
  let replies = new Map<string | undefined, string>();
  const finish = () => {
    for (const path of new Set([...made.keys(), ...linked.keys()])) {
      const reply = linked.get(path) ?? replies.get(made.get(path));
      if (reply && !shown.has(path)) of(reply).below.push(path);
    }
    made = new Map();
    linked = new Map();
    shown = new Set();
    replies = new Map();
  };
  entries.forEach(({ kind, text = '', tool, status, paths = [] }, index) => {
    const meta = room?.entryMeta[index];
    if (!meta) return;
    if (kind === 'user') finish();
    if (kind === 'agent' && text.trim()) {
      replies.set(meta.participantId, meta.entryId);
      for (const { href, shows } of markdownLinksIn(text)) {
        const target = classifyMarkdownLink(href, { workspaceRoot: cwd });
        if (target.kind !== 'workspace-file' || !isPicturePath(target.path)) continue;
        if (!shows) linked.set(target.path, meta.entryId);
        else {
          shown.add(target.path);
          const { shown: here } = of(meta.entryId);
          if (!here.some((one) => one.href === href)) here.push({ href, path: target.path });
        }
      }
    }
    if (!written || kind !== 'activity' || status !== 'completed' || !['edit', 'delete', 'move'].includes(tool ?? '')) return;
    for (const one of paths) {
      const path = toWorkspaceRelative(one, cwd);
      if (!path || !isPicturePath(path)) continue;
      made.delete(path);
      if (tool === 'edit') made.set(path, meta.participantId);
    }
  });
  finish();
  return found;
}
