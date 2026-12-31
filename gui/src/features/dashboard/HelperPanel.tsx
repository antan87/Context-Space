import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUp, ChevronDown, FolderGit2, History, Plus, Sparkles, Square, X } from 'lucide-react';
import { isWaitingForPerson, type ConversationSnapshot } from '../../../../src/agent/conversation-types.js';
import { DASHBOARD_HELPER_ID } from '../../../../src/shared/dashboard.js';
import type { MarkdownDocumentLinks } from '../../components/ChatMarkdown.js';
import { Button, IconButton, Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from '../../design/index.js';
import { useSteadyCallback } from '../../lib/useSteadyCallback.js';
import { groupWork } from '../chat/chatWork.js';
import { conversationListQuery, useShowConversation } from '../chat/conversationList.js';
import { MessageEntries } from '../chat/pane/MessageEntries.js';
import { useConversationActions } from '../chat/pane/useConversationActions.js';
import { useFollowNewest } from '../chat/pane/useFollowNewest.js';
import { useRoom } from '../chat/pane/useRoom.js';
import { useConversationAgents } from '../chat/useConversationAgents.js';
import { conversationPath, useConversationView } from '../chat/useConversationView.js';

const PATH = conversationPath(DASHBOARD_HELPER_ID);
const NO_ENTRIES: ConversationSnapshot['entries'] = [];
const NO_FILES = new Map();
const NO_IDS: ReadonlySet<string> = new Set();
const nothing = () => null;
const ignore = () => {};
// The helper has no files, so nothing it writes is a link to one.
const LINKS: MarkdownDocumentLinks = { workspaceRoot: '', resolveReferences: false, fileUrl: () => '', onOpenFile: ignore };

/** What the page asks the helper, such as from the box under the dashboard. A new `key` is a new question. */
export interface HelperQuestion { key: number; text: string }

interface Props {
  question: HelperQuestion | null;
  /** The question is with the helper now, or in the text box. */
  onTaken: (key: number) => void;
  /** Makes sure that there is a dashboard and that the helper knows which one is on screen. */
  prepare: () => Promise<unknown>;
  onClose: () => void;
  /** A card for a source is open: that comes first. */
  asksPerson: boolean;
  /** The person wrote a message, so what the page said before is old. */
  onWritten: () => void;
  /** The widgets that the next message is about. */
  about: ReactNode;
  /** Adds which widgets the message is about. */
  withPicked: (text: string) => string;
  /** The card for a source, and what the page has to say. */
  children?: ReactNode;
  workspaces: { id: string; title: string }[];
  /** Null: a new workspace. */
  onSendTo: (workspace: string | null, text: string) => void;
}

/** The dashboard helper: a chat beside the dashboard that belongs to no workspace. */
export function HelperPanel({ question, onTaken, prepare, onClose, asksPerson, onWritten, about, withPicked, children, workspaces, onSendTo }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [fresh, setFresh] = useState(false);
  const focusBox = () => box.current?.focus({ preventScroll: true });

  const view = useConversationView(PATH);
  const open = view.known && view.connection === 'open';
  const snapshot = fresh ? null : view.snapshot;
  const { room } = useRoom(snapshot);
  const agents = useConversationAgents(PATH, true);
  const agent = agents.data?.find((item) => item.installed);
  const actions = useConversationActions({ path: PATH, conversationId: view.snapshot?.id ?? null, open, setError, focusMessageBox: focusBox });
  const chats = useQuery(conversationListQuery(DASHBOARD_HELPER_ID));
  const show = useShowConversation(DASHBOARD_HELPER_ID, setError);
  const { follow, ...scrolling } = useFollowNewest(list, snapshot, true, false);

  const entries = snapshot?.entries ?? NO_ENTRIES;
  const items = useMemo(() => groupWork(entries), [entries]);
  const status = snapshot?.status;
  const busy = status === 'working' || status === 'starting' || status === 'stopping';
  const waits = entries.some(isWaitingForPerson);
  const ready = open && !busy && !actions.pending && agent !== undefined;

  const [sending, setSending] = useState(false);
  const submit = async (words: string): Promise<boolean> => {
    if (!ready || sending || !agent) return false;
    setSending(true);
    setError('');
    try {
      await prepare();
      follow();
      const participant = room.participants[0];
      if (!snapshot) {
        const started = await actions.act({ action: 'start', agent: agent.id, id: view.snapshot?.id ?? null, firstMessage: words });
        if (started) setFresh(false);
        return started;
      }
      if (status === 'ended' && participant) return await actions.act({ action: 'join', agent: participant.agent, reconnectParticipantId: participant.id, firstMessage: words });
      return await actions.act({ action: 'send', text: words });
    } catch (failure) {
      setError((failure as Error).message);
      return false;
    } finally {
      setSending(false);
    }
  };

  // A question from the page goes out as soon as the chat is ready. While the helper is at work it waits in the text box instead.
  const taken = useRef<number | null>(null);
  const take = useSteadyCallback((asked: HelperQuestion) => {
    taken.current = asked.key;
    onTaken(asked.key);
    const keep = () => setText((before) => [before.trim(), asked.text].filter(Boolean).join('\n\n'));
    if (busy) { keep(); focusBox(); return; }
    void submit(asked.text).then((sent) => { if (!sent) keep(); });
  });
  useEffect(() => {
    if (question && taken.current !== question.key && open && (ready || busy)) take(question);
  }, [question, open, ready, busy, take]);
  useEffect(focusBox, []);

  function send(event?: FormEvent) {
    event?.preventDefault();
    const words = text.trim();
    if (!words) return;
    void submit(withPicked(words)).then((sent) => { if (sent) { setText(''); onWritten(); } });
  }

  const last = (kind: 'user' | 'agent') => entries.findLast((entry) => entry.kind === kind);
  const answer = last('agent'), asked = last('user');
  const handOver = (workspace: string | null) => {
    const said = (entry: typeof answer) => (entry && 'text' in entry ? entry.text : '');
    onSendTo(workspace, `${said(asked)}\n\nThe dashboard helper answered this. It cannot see the code, so check it:\n\n${said(answer)}`);
  };
  const older = (chats.data ?? []).filter((chat) => fresh || chat.id !== snapshot?.id);
  const working = room.participants[0];

  return (
    <aside aria-label="Dashboard helper" className="fixed inset-x-0 top-11 bottom-0 z-20 flex flex-col border-l bg-card lg:left-auto lg:w-[400px]">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b pr-2 pl-4">
        <Sparkles aria-hidden="true" className="size-4 shrink-0 text-primary" />
        <h2 className="ml-1 min-w-0 flex-1 truncate text-sm font-semibold">Dashboard helper</h2>
        {snapshot && <IconButton label="New chat" icon={<Plus />} disabled={busy} onClick={() => { setFresh(true); setError(''); focusBox(); }} />}
        {older.length > 0 && (
          <Menu>
            <MenuTrigger render={<IconButton label="Earlier chats" icon={<History />} />} />
            <MenuPopup align="end" className="max-h-72">
              {older.slice(0, 20).map((chat) => <MenuItem key={chat.id} onClick={() => { setFresh(false); show(chat.id); }}><span className="max-w-64 truncate">{chat.title}</span></MenuItem>)}
            </MenuPopup>
          </Menu>
        )}
        <IconButton label="Close the helper" icon={<X />} onClick={onClose} />
      </div>

      <div ref={list} {...scrolling} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {!view.known && <p role="status" className="text-sm text-muted-foreground">Opening the helper…</p>}
        {view.known && !snapshot && !sending && <p className="text-sm text-muted-foreground">Tell me what you want to keep an eye on, or ask about a number.</p>}
        {snapshot && (
          <MessageEntries workspaceId={DASHBOARD_HELPER_ID} snapshot={snapshot} room={room} items={items} from={0} arrivedFrom={entries.length}
            filesMade={NO_FILES} turns={[]} openTurnKey={undefined} onToggleSteps={ignore} open={open} changingIds={NO_IDS} handoffDisabled
            links={LINKS} renderAfterParagraph={nothing} renderChecks={nothing} onOpenFile={ignore}
            onPermission={actions.answerPermission} onQuestion={actions.answerQuestion} onSignIn={actions.answerSignIn} onPrefillReview={ignore} onDismiss={ignore} />
        )}
        {(busy || sending) && !waits && <p role="status" className="text-sm text-muted-foreground">{status === 'working' ? 'Working on it…' : 'Starting…'}</p>}
        {answer && !busy && !asksPerson && (
          <Menu>
            <MenuTrigger render={<Button size="sm" variant="outline" />}><FolderGit2 /> Send to a workspace <ChevronDown /></MenuTrigger>
            <MenuPopup align="start" className="max-h-72 min-w-52">
              {workspaces.map(({ id, title }) => <MenuItem key={id} onClick={() => handOver(id)}><span className="max-w-64 truncate">{title}</span></MenuItem>)}
              {workspaces.length > 0 && <MenuSeparator />}
              <MenuItem onClick={() => handOver(null)}><Plus /> New workspace</MenuItem>
            </MenuPopup>
          </Menu>
        )}
      </div>

      {children}
      <div className="shrink-0 space-y-2 p-3">
        {agents.isSuccess && !agent && <p role="alert" className="text-xs text-warning-foreground">The helper works with Claude for now. Install Claude Code and sign in, then open the helper again.</p>}
        {error && <p role="alert" className="text-xs break-words text-destructive">{error}</p>}
        {view.connection === 'offline' && <p role="status" className="text-xs text-muted-foreground">Connecting again…</p>}
        {about}
        <form onSubmit={send} className="rounded-lg border bg-card p-2 pl-3 focus-within:border-primary">
          <textarea ref={box} value={text} onChange={(event) => setText(event.target.value)} maxLength={20_000} rows={2} aria-label="Message to the dashboard helper"
            placeholder="Ask, or say what you want to see" className="field-sizing-content max-h-40 min-h-10 w-full resize-none bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }} />
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">{agent?.name}</span>
            <span className="ml-auto" />
            {status === 'working' && working?.turnId
              ? <IconButton label="Stop" icon={<Square />} disabled={actions.stopPending} onClick={() => void actions.stop(working.id, working.turnId)} />
              : <Button type="submit" size="icon-sm" aria-label="Send" title="Send" disabled={!ready || sending || !text.trim()}><ArrowUp /></Button>}
          </div>
        </form>
      </div>
    </aside>
  );
}
