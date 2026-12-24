import { useSyncExternalStore, type ClipboardEvent } from 'react';
import { joinFiles, MAX_CHAT_FILES, type ConversationFile, type ConversationQueued } from '../../../../../src/agent/conversation-types.js';
import { DRAFT_LENGTH_MESSAGE, isDraftRecovery, MAX_DRAFT_LENGTH, withoutDraft } from '../../../lib/draftStorage.js';
import { FILE_COUNT_MESSAGE, pastedFiles, useFileUploads } from '../chatFiles.js';
import {
  changeConversationDraft, conversationDraftState, moveConversationDraft, restartConversationDraft, subscribeToDrafts,
  updateConversationDrafts, type ConversationDraft,
} from '../conversationDrafts.js';

const NO_FILES: ConversationFile[] = [];
const withParagraph = (before: string | undefined, text: string) => before ? `${before}\n\n${text}` : text;

/** A draft that is not in the message box: from another chat, or from an earlier version of the app. */
export interface OtherDraft extends ConversationDraft {
  /** The key of the drafts it is kept with. */
  source: string;
  id: string;
}

/**
 * The message being written: its words and files, saved at every change so a restart loses nothing. A draft belongs to one
 * chat, or to `unassigned` while no agent has been started for it.
 */
export function useMessageDraft({ workspaceId, workspaceKey, legacyKey, draftKey, agent, isElsewhere, canAttach, moving, error, setError, focusMessageBox }: {
  workspaceId: string;
  workspaceKey: string;
  /** Where an earlier version of the app kept this workspace's drafts. */
  legacyKey: string;
  draftKey: string;
  agent: { agentId?: string; recipient?: string };
  /** The draft belongs to a chat that is in the menu, and waits there. */
  isElsewhere: (id: string) => boolean;
  canAttach: boolean;
  /** The draft is on its way to the chat that is starting. */
  moving: boolean;
  error: string;
  setError: (message: string) => void;
  focusMessageBox: () => void;
}) {
  const { drafts, saved } = useSyncExternalStore(subscribeToDrafts, () => conversationDraftState(workspaceKey));
  const legacy = useSyncExternalStore(subscribeToDrafts, () => conversationDraftState(legacyKey));
  const draft = drafts[draftKey];
  const text = draft?.text ?? '';
  const files = draft?.files ?? NO_FILES;
  const { uploads: allUploads, add: upload } = useFileUploads(workspaceId, (key, file) => {
    // The person may have moved on meanwhile: the file stays with the message it was added to.
    updateConversationDrafts(workspaceKey, (current) => changeConversationDraft(current, key,
      current[key] ? { agentId: current[key].agentId, recipient: current[key].recipient } : key === draftKey ? agent : {},
      { files: joinFiles(current[key]?.files, [file]) }));
  }, setError);
  const uploads = allUploads.filter((one) => one.draftKey === draftKey);

  /** False when the text is too long or could not be saved. */
  function edit(next: string, nextFiles?: ConversationFile[]): boolean {
    if (next.length > MAX_DRAFT_LENGTH) {
      setError(DRAFT_LENGTH_MESSAGE);
      return false;
    }
    if (error === DRAFT_LENGTH_MESSAGE) setError('');
    return updateConversationDrafts(workspaceKey, (current) =>
      changeConversationDraft(current, draftKey, agent, { text: next, ...(nextFiles ? { files: nextFiles } : {}) }));
  }

  /** Adds words after what is there. */
  function append(added: string): { fits: boolean; saved: boolean } {
    let fits = true;
    const persisted = updateConversationDrafts(workspaceKey, (current) => {
      const next = withParagraph(current[draftKey]?.text, added);
      if (next.length > MAX_DRAFT_LENGTH) {
        fits = false;
        return current;
      }
      return changeConversationDraft(current, draftKey, agent, { text: next });
    });
    if (!fits) setError(DRAFT_LENGTH_MESSAGE);
    return { fits, saved: persisted && fits };
  }

  function attach(added: File[]) {
    if (!added.length || !canAttach) return;
    if (moving) {
      // The question is moving to the new conversation; a file added now would stay behind.
      setError('Attach the file again when the agent has started.');
      return;
    }
    setError('');
    upload(added, draftKey, files.length);
    focusMessageBox();
  }

  return {
    text, files, uploads,
    /** Every draft was saved for a restart. */
    saved: saved && legacy.saved,
    hasMessage: Boolean(text.trim() || files.length) && uploads.length === 0,
    /** Something is in the message box, or on its way to it. */
    started: Boolean(text || files.length || uploads.length),
    edit, append, attach,
    paste(event: ClipboardEvent<HTMLTextAreaElement>) {
      const pasted = pastedFiles(event.clipboardData);
      if (!pasted.length) return;
      event.preventDefault();
      attach(pasted);
    },
    detach(file: ConversationFile) {
      updateConversationDrafts(workspaceKey, (current) => changeConversationDraft(current, draftKey, agent,
        { files: (current[draftKey]?.files ?? []).filter(({ id }) => id !== file.id) }));
      focusMessageBox();
    },
    /** Empties the message box after its message has arrived. What the person changed in it meanwhile stays. */
    clear() {
      updateConversationDrafts(workspaceKey, (current) => withoutDraft(current, draftKey, draft));
    },
    /** Gives the draft to the chat that was just started with this agent; without one, the draft of the chat it started from, if named. */
    moveTo(conversationId: string, starter: { agentId: string; recipient: string }, from?: string) {
      updateConversationDrafts(workspaceKey, (current) => restartConversationDraft(current, conversationId, starter, from));
    },
    /**
     * A message the ended conversation never sent goes back to the message box, after what is there.
     * 'saved' only once the box is saved, so the queued copy is removed only then; asked again, it
     * only checks the save.
     */
    keepQueued(item: ConversationQueued, again: boolean): 'saved' | 'unsaved' | 'refused' {
      if (again) return edit(text) ? 'saved' : 'unsaved';
      const next = [text, item.text].filter(Boolean).join('\n\n');
      if (next.length > MAX_DRAFT_LENGTH) {
        setError(DRAFT_LENGTH_MESSAGE);
        return 'refused';
      }
      const joined = joinFiles(files, item.files);
      if (joined.length + uploads.length > MAX_CHAT_FILES) {
        setError(FILE_COUNT_MESSAGE);
        return 'refused';
      }
      return edit(next, joined) ? 'saved' : 'unsaved';
    },

    /** Unsent messages of chats that are gone, which can be used in this one. In an ended chat its own is one of them. */
    others(ended: boolean): OtherDraft[] {
      return [
        ...Object.entries(drafts).filter(([id]) => !isDraftRecovery(id) && (id !== draftKey || ended) && !isElsewhere(id))
          .map(([id, value]) => ({ source: workspaceKey, id, ...value })),
        ...Object.entries(legacy.drafts).map(([id, value]) => ({ source: legacyKey, id, ...value })),
      ];
    },
    isLegacy: ({ source }: OtherDraft) => source === legacyKey,
    use({ source, id, text: other, files: otherFiles }: OtherDraft) {
      if ((text ? text.length + 2 : 0) + other.length > MAX_DRAFT_LENGTH) {
        setError(DRAFT_LENGTH_MESSAGE);
        return;
      }
      if (allUploads.some((one) => one.draftKey === id)) {
        setError('A file is still being attached to that draft. Try again in a moment.');
        return;
      }
      if (joinFiles(files, otherFiles).length + uploads.length > MAX_CHAT_FILES) {
        setError(FILE_COUNT_MESSAGE);
        return;
      }
      if (source === workspaceKey) {
        updateConversationDrafts(workspaceKey, (current) => moveConversationDraft(current, id, draftKey, agent));
        return;
      }
      const original = legacy.drafts[id];
      const persisted = updateConversationDrafts(workspaceKey, (current) =>
        changeConversationDraft(current, draftKey, agent, { text: withParagraph(current[draftKey]?.text, other) }));
      if (persisted) updateConversationDrafts(source, (current) => withoutDraft(current, id, original));
    },

    /** What was saved before, when the person wrote something new while the saved drafts could not be read. */
    earlier: Object.entries(drafts).filter(([id]) => isDraftRecovery(id)).map(([id, value]) => ({ id, value })),
    restore: (id: string, earlier: ConversationDraft) => updateConversationDrafts(workspaceKey, (current) =>
      current[draftKey] || current[id] !== earlier ? current : moveConversationDraft(current, id, draftKey, agent)),
    discard: (id: string, earlier: ConversationDraft) => updateConversationDrafts(workspaceKey, (current) => withoutDraft(current, id, earlier)),
  };
}

export type MessageDraft = ReturnType<typeof useMessageDraft>;
