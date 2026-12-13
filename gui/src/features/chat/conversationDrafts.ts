export interface ConversationDraft {
  text: string;
  recipient?: string;
}

export type ConversationDrafts = Record<string, ConversationDraft>;

const keyFor = (workspace: string) => `contextspace:conversation-drafts:${workspace}`;

function readConversationDrafts(workspace: string): ConversationDrafts {
  try {
    const raw = sessionStorage.getItem(keyFor(workspace))
      ?? window.contextspaceBridge?.conversationDrafts?.read(workspace);
    return raw ? JSON.parse(raw) as ConversationDrafts : {};
  } catch {
    return {};
  }
}

function storeConversationDrafts(workspace: string, drafts: ConversationDrafts): boolean {
  const raw = JSON.stringify(drafts);
  const desktop = window.contextspaceBridge?.conversationDrafts;
  try {
    if (desktop?.write(workspace, raw)) {
      sessionStorage.removeItem(keyFor(workspace));
      return true;
    }
    sessionStorage.setItem(keyFor(workspace), raw);
    return !desktop;
  } catch {
    return false;
  }
}

interface DraftState {
  drafts: ConversationDrafts;
  saved: boolean;
}

const workspaces = new Map<string, DraftState>();
const listeners = new Set<() => void>();

export function subscribeToDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function conversationDraftState(workspace: string): DraftState {
  let state = workspaces.get(workspace);
  if (!state) {
    state = { drafts: readConversationDrafts(workspace), saved: true };
    workspaces.set(workspace, state);
  }
  return state;
}

export function moveConversationDraft(
  current: ConversationDrafts, from: string, to: string, recipient?: string,
): ConversationDrafts {
  const saved = current[from];
  if (!saved?.text || from === to) return current;
  const next = { ...current };
  delete next[from];
  const previous = current[to]?.text;
  next[to] = { text: previous ? `${previous}\n\n${saved.text}` : saved.text, recipient };
  return next;
}

export function updateConversationDrafts(
  workspace: string, update: (current: ConversationDrafts) => ConversationDrafts,
): void {
  const { drafts } = conversationDraftState(workspace);
  const next = update(drafts);
  if (next === drafts) return;
  workspaces.set(workspace, { drafts: next, saved: storeConversationDrafts(workspace, next) });
  for (const listener of listeners) listener();
}
