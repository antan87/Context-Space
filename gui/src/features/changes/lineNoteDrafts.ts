import { useSyncExternalStore } from 'react';
import { createDraftStore, isDraftRecovery, withoutDraft } from '../../lib/draftStorage.js';
import type { LineRange } from '../../lib/content/lineNotes.js';
import type { DiffHunkAction } from './types.js';
import { hunkLineKind } from './utils/diffParser.js';

export interface DraftFile {
  repo: string;
  path: string;
}

export interface LineNoteAnchor extends DraftFile, LineRange {
  side: 'original' | 'modified';
  revision: string;
}

export interface LineNoteDraft {
  anchor: LineNoteAnchor;
  text: string;
}

export const lineNoteDraftStore = createDraftStore<LineNoteDraft>('line-note');

const EMPTY_STATE: ReturnType<typeof lineNoteDraftStore.state> = { drafts: {}, saved: true };

export function useLineNoteDrafts(workspace: string) {
  return useSyncExternalStore(lineNoteDraftStore.subscribe, () => workspace ? lineNoteDraftStore.state(workspace) : EMPTY_STATE, () => EMPTY_STATE);
}

export const describeNote = (anchor: LineNoteAnchor) =>
  `Your unsent note on ${anchor.path} lines ${anchor.line}–${anchor.endLine}`;

export const lineNoteDraftKey = ({ repo, path, side, line, endLine, revision }: LineNoteAnchor) =>
  JSON.stringify([repo, path, side, line, endLine, revision]);

export function lineNoteAnchor(file: DraftFile, revision: string, hunk: DiffHunkAction): LineNoteAnchor {
  const modified = hunk.lines.some((line) => hunkLineKind(line) === 'added');
  const start = modified ? hunk.startLineModified : hunk.startLineOriginal;
  const count = modified ? hunk.lineCountModified : hunk.lineCountOriginal;
  return {
    ...file, revision, side: modified ? 'modified' : 'original',
    line: Math.max(1, start), endLine: Math.max(1, start + count - 1),
  };
}

export function partitionLineNoteDrafts(
  drafts: Record<string, LineNoteDraft>, file: DraftFile, revision: string,
) {
  const current: LineNoteDraft[] = [];
  const older: LineNoteDraft[] = [];
  for (const [key, draft] of Object.entries(drafts)) {
    if (isDraftRecovery(key) || draft.anchor.repo !== file.repo || draft.anchor.path !== file.path) continue;
    (draft.anchor.revision === revision ? current : older).push(draft);
  }
  return { current, older };
}

export function earlierLineNoteDrafts(drafts: Record<string, LineNoteDraft>, file: DraftFile) {
  return Object.entries(drafts).filter(([key, { anchor }]) =>
    isDraftRecovery(key) && anchor.repo === file.repo && anchor.path === file.path);
}

export function editLineNoteDraft(workspace: string, anchor: LineNoteAnchor, text: string): void {
  const key = lineNoteDraftKey(anchor);
  lineNoteDraftStore.update(workspace, (drafts) =>
    text ? { ...drafts, [key]: { anchor, text } } : withoutDraft(drafts, key));
}

export function restoreLineNoteDraft(workspace: string, from: LineNoteAnchor, to: LineNoteAnchor, source = workspace, fromKey = lineNoteDraftKey(from)): boolean {
  const toKey = lineNoteDraftKey(to);
  let restored = false;
  const original = lineNoteDraftStore.state(source).drafts[fromKey];
  if (!original) return false;
  const saved = lineNoteDraftStore.update(workspace, (drafts) => {
    if (drafts[toKey]) return drafts;
    restored = true;
    return { ...(source === workspace ? withoutDraft(drafts, fromKey) : drafts), [toKey]: { anchor: to, text: original.text } };
  });
  if (restored && saved && source !== workspace) {
    lineNoteDraftStore.update(source, (drafts) => withoutDraft(drafts, fromKey, original));
  }
  return restored;
}

export function clearSentLineNoteDraft(workspace: string, sent: LineNoteDraft): void {
  lineNoteDraftStore.update(workspace, (drafts) =>
    withoutDraft(drafts, lineNoteDraftKey(sent.anchor), sent));
}
