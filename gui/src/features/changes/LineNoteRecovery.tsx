import { DraftRecovery } from '../../components/DraftRecovery.js';
import { isDraftRecovery, withoutDraft } from '../../lib/draftStorage.js';
import {
  describeNote, earlierLineNoteDrafts, lineNoteDraftKey, lineNoteDraftStore, partitionLineNoteDrafts, useLineNoteDrafts,
  type DraftFile, type LineNoteDraft,
} from './lineNoteDrafts.js';

export function LineNoteRecovery({ workspace, draft, entryKey = lineNoteDraftKey(draft.anchor), restore, restoreBlocked, legacy }: {
  workspace: string;
  draft: LineNoteDraft;
  entryKey?: string;
  restore?: (opener: HTMLButtonElement) => void;
  legacy?: boolean;
  restoreBlocked?: boolean;
}) {
  const { path, line, endLine } = draft.anchor;
  const label = isDraftRecovery(entryKey)
    ? `Your earlier unsent note on ${path} lines ${line}–${endLine}`
    : `${describeNote(draft.anchor)} ${legacy ? '(earlier workspace)' : '(written on an older version)'}`;
  return <DraftRecovery key={entryKey} label={label} text={draft.text} restore={restore}
    restoreBlocked={restoreBlocked ? 'Choose a change without an unsent note' : undefined}
    discard={() => lineNoteDraftStore.update(workspace, (drafts) => withoutDraft(drafts, entryKey, draft))}
    hint={restore ? undefined : 'There are no changed lines to attach this note to.'}
    copyError="Could not copy the note." />;
}

export function LineNoteRecoveryWithoutDiff({ workspace, legacyWorkspace, file, revision }: {
  workspace: string;
  legacyWorkspace: string;
  file: DraftFile;
  revision: string;
}) {
  const { drafts, saved } = useLineNoteDrafts(workspace);
  const legacy = useLineNoteDrafts(legacyWorkspace);
  const { older } = partitionLineNoteDrafts(drafts, file, revision);
  const prior = partitionLineNoteDrafts(legacy.drafts, file, '');
  return <div className="max-h-36 shrink-0 overflow-y-auto">
    {(!saved || !legacy.saved) && <p role="status" className="px-2 py-1 text-xs">The draft change could not be saved for restart.</p>}
    {older.map((draft) => <LineNoteRecovery key={lineNoteDraftKey(draft.anchor)} workspace={workspace} draft={draft} />)}
    {earlierLineNoteDrafts(drafts, file).map(([key, draft]) =>
      <LineNoteRecovery key={key} entryKey={key} workspace={workspace} draft={draft} />)}
    {[...prior.current, ...prior.older].map((draft) => <LineNoteRecovery key={`legacy:${lineNoteDraftKey(draft.anchor)}`}
      workspace={legacyWorkspace} draft={draft} legacy />)}
  </div>;
}
