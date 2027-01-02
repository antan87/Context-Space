import { useCallback, useDeferredValue, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { lastSaidAt } from '../../../../src/agent/conversation-summary.js';
import { hasNextInQueue, isWaitingForPerson, type ConversationSnapshot } from '../../../../src/agent/conversation-types.js';
import { isArchivedWorkspace } from '../../app/workspaceList.js';
import type { MarkdownDocumentLinks } from '../../components/ChatMarkdown.js';
import { Late } from '../../components/Late.js';
import { Button } from '../../design/index.js';
import { workspaceDraftKeys } from '../../lib/draftStorage.js';
import { useClockTick } from '../../lib/useClockTick.js';
import { useSteadyCallback } from '../../lib/useSteadyCallback.js';
import type { Feature } from '../../types.js';
import { documentFileUrl } from '../board/boardActions.js';
import { WhereAreWeNotices } from '../progress/WhereAreWeStrip.js';
import { useWhereAreWe } from '../progress/useWhereAreWe.js';
import { PullRequestCardsActive } from '../pulls/pullRequestCardsActive.js';
import { PullRequestNews } from '../pulls/PullRequestNews.js';
import { PullRequestSuggestions } from '../pulls/PullRequestSuggestions.js';
import { toPromptText } from '../terminal/promptFill.js';
import { workspaceMenuPath } from '../workspace-shell/destinations.js';
import { openInAppBrowser } from '../workspace-shell/openRequests.js';
import { useOpenFileReference } from '../workspace-shell/useOpenFileReference.js';
import { EmptyRoomLauncher, HARNESS_DRAG_TYPE } from './AddAgent.js';
import { droppedFiles, madeFiles } from './chatFiles.js';
import { limitedIds, usageNow } from './chatLimits.js';
import { groupWork } from './chatWork.js';
import { useIsListed, useShowConversation } from './conversationList.js';
import { conversationAvailability } from './conversationViewState.js';
import { GoalReachedCard } from './GoalReachedCard.js';
import type { JoinOptions } from './HarnessPopout.js';
import { AgentPicker } from './pane/AgentPicker.js';
import { ChatEnd } from './pane/ChatEnd.js';
import { ConversationHeader } from './pane/ConversationHeader.js';
import { MessageEntries } from './pane/MessageEntries.js';
import { MessageForm } from './pane/MessageForm.js';
import { FOCUS_ONLY, messageAvailability, messageRecipients, withoutMentions } from './pane/messageTargets.js';
import { EarlierDrafts, OtherDrafts } from './pane/OtherDrafts.js';
import { knownConfig } from './pane/roomView.js';
import { useAgentPicker, useResumeRequest, useShowRequest } from './pane/useAgentPicker.js';
import { useAskedSuggestions } from './pane/useAskedSuggestions.js';
import { useChatPullRequests } from './pane/useChatPullRequests.js';
import { useConversationActions } from './pane/useConversationActions.js';
import { useFollowNewest } from './pane/useFollowNewest.js';
import { useIncomingDraft, type IncomingDraft } from './pane/useIncomingDraft.js';
import { useMessageBoxFocus } from './pane/useMessageBoxFocus.js';
import { useMessageDraft } from './pane/useMessageDraft.js';
import { useNoticeAnnouncement } from './pane/useNoticeAnnouncement.js';
import { useRoom } from './pane/useRoom.js';
import { useSendMessage } from './pane/useSendMessage.js';
import { useTurnClock } from './pane/useTurnClock.js';
import { useTurnSteps } from './pane/useTurnSteps.js';
import { useWaitingQuestion } from './pane/useWaitingQuestion.js';
import { WorkingLines } from './pane/WorkingLines.js';
import { QueuedMessages } from './QueuedMessages.js';
import { useConversationAgents } from './useConversationAgents.js';
import { conversationPath, useConversationView, lastKnownView } from './useConversationView.js';
import { useNewestFirst } from './useNewestFirst.js';

const NO_ENTRIES: ConversationSnapshot['entries'] = [];

/**
 * A workspace's chat. This component brings the parts together; what each one does is in its own file in `pane/`. It stays
 * alive while another workspace is on screen, and then keeps showing what it last knew.
 */
export function ConversationPane({ workspace, active, onTerminal, incomingDraft, onDraftSeen }: {
  workspace: Feature;
  active: boolean;
  onTerminal: () => void;
  incomingDraft?: IncomingDraft;
  onDraftSeen: (id: string, saved: boolean) => void;
}) {
  const id = workspace.branchName;
  const path = conversationPath(id);
  const { current: workspaceKey, legacy: legacyKey } = workspaceDraftKeys(workspace);
  const pane = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const reply = useRef<((target: string) => void) | null>(null);
  const focusMessageBox = () => composer.current?.focus({ preventScroll: true });
  const [error, setError] = useState('');
  const statusId = useId();

  // A pane drawn again starts from what it last showed, until the server answers.
  // Keep a visited pane's stream while the dock retains it. Hidden panes can
  // skip rendering incoming changes and pick up the latest view when shown.
  const [lastView, setLastView] = useState<ReturnType<typeof useConversationView> | undefined>(() => lastKnownView(path));
  const liveView = useConversationView(active || lastView?.known ? path : null, active);
  if (active && liveView.known && liveView !== lastView) setLastView(liveView);
  const known = active && liveView.known;
  const view = known || !lastView ? liveView : { ...lastView, connection: liveView.connection };
  const { snapshot, connection } = view;
  const connected = connection === 'open';
  const { canSend: chatIsReady } = conversationAvailability(view);
  // An error belongs to the chat it happened in.
  const [shownId, setShownId] = useState(snapshot?.id);
  if (shownId !== snapshot?.id) {
    setShownId(snapshot?.id);
    if (shownId) setError('');
  }
  const { room, choice, setChoice, choose, unchoose } = useRoom(snapshot);
  const agents = useConversationAgents(path, active);
  const picker = useAgentPicker({ workspaceId: id, active, known, drawn: view.known, open: connected, snapshot });
  const { selecting } = picker;
  const actions = useConversationActions({ path, conversationId: snapshot?.id ?? null, open: connected, setError, focusMessageBox });
  const { act, pending, changingIds } = actions;
  const disabled = !connected || pending;

  // What the person is writing.
  // Only the work's own archivedAt: restored work keeps its old archive record.
  const archived = isArchivedWorkspace(workspace);
  const ownDraft = !selecting && snapshot && !room.ended ? snapshot : null;
  const isListed = useIsListed(id, active, snapshot?.id ?? null);
  // An ended chat shows its own draft itself, and gives it to the chat the person starts from there.
  const offersOwnDraft = room.ended && (!picker.choosing || picker.bringDraft);
  const canAttach = known && !archived && connected && (selecting || (snapshot !== null && !room.ended));
  const draft = useMessageDraft({
    workspaceId: id, workspaceKey, legacyKey, draftKey: ownDraft?.id ?? 'unassigned',
    agent: { agentId: ownDraft?.agent, recipient: ownDraft ? room.name : undefined },
    isElsewhere: (draftId) => isListed(draftId) && !(offersOwnDraft && draftId === snapshot?.id),
    canAttach, moving: selecting && pending, error, setError, focusMessageBox,
  });
  const incoming = incomingDraft?.workspaceKey === workspaceKey ? incomingDraft : undefined;
  const showQuestion = useWaitingQuestion(selecting ? `${workspaceKey}:${snapshot?.id ?? 'none'}` : null, active, draft.started || Boolean(incoming));
  const now = usageNow(useClockTick(), room.participants);
  const limited = limitedIds(room.participants, now);
  const recipients = messageRecipients(draft.text, room, choice, limited);
  const availability = messageAvailability({
    room,
    targets: recipients.targets,
    connection,
    changingIds,
    queued: snapshot?.queue?.length ?? 0,
    queueBlocks: Boolean(snapshot?.queuePaused || snapshot?.queueHold || hasNextInQueue(snapshot?.queue ?? [])),
    now,
  });

  // What the chat shows.
  const openFile = useOpenFileReference(id, workspace.workspacePath, workspace.repos);
  const pullRequests = useChatPullRequests(id, active, archived);
  const asked = useAskedSuggestions(workspaceKey, snapshot);
  const announcement = useNoticeAnnouncement(snapshot);
  const clock = useTurnClock(snapshot, room);
  const steps = useTurnSteps(id, snapshot, room, connected);
  const entries = snapshot?.entries ?? NO_ENTRIES;
  const items = useMemo(() => groupWork(entries), [entries]);
  const filesMade = useMemo(() => madeFiles(entries, workspace.workspacePath, workspace.repos), [entries, workspace.workspacePath, workspace.repos]);
  const strip = useWhereAreWe({
    workspace: id,
    active,
    fillPrompt,
    fillUnavailableNotice: known && (!snapshot || room.ended || selecting) ? 'Start a conversation first. Nothing was added.' : undefined,
    replyRef: reply,
    openFile: (reference) => { void openFile(reference); },
    openPullRequest: pullRequests.show,
  });
  const from = useNewestFirst(list, snapshot?.id ?? null, items.length, active);
  const { follow, ...scrolling } = useFollowNewest(list, snapshot, active, selecting, from);
  // Entries that arrive while the conversation is open rise into place; the ones it opened with do not.
  const [opened, setOpened] = useState<{ id: string; entries: number }>();
  if (snapshot && opened?.id !== snapshot.id) setOpened({ id: snapshot.id, entries: entries.length });

  const { submit, ask } = useSendMessage({
    conversationId: snapshot?.id ?? null, room, recipients, availability, connected, draft, actions,
    onSent: {
      leaves: follow,
      arrived: () => {
        const agent = room.focused?.agent ?? snapshot?.agent;
        if (agent) reply.current?.(agent);
      },
    },
  });
  useIncomingDraft({ incoming, ready: known, append: draft.append, onSeen: onDraftSeen, pane, composer });
  useResumeRequest({
    workspaceId: id, active, known, open: connected, pending,
    onResume: (agent, sessionId) => {
      picker.close();
      void act({ action: 'start', agent, id: snapshot?.id ?? null, resume: { sessionId } });
    },
  });
  const showConversation = useShowConversation(id, setError);
  useShowRequest({
    workspaceId: id, active,
    onShow: (chosen) => {
      picker.close();
      setError('');
      showConversation(chosen);
    },
  });
  useMessageBoxFocus({ pane, composer, active, selecting, canSend: chatIsReady, agents, connection, pending, showQuestion });

  function fillPrompt(text: string): boolean {
    const words = toPromptText(text);
    if (!words || !connected || !snapshot || room.ended || selecting || !draft.append(words).fits) return false;
    requestAnimationFrame(focusMessageBox);
    return true;
  }

  function newConversation() {
    picker.ask(room.ended);
    setError('');
  }

  function focusAgent(participantId: string) {
    if (disabled) return;
    setChoice(FOCUS_ONLY);
    moveFocus(participantId);
  }

  /** The person chose who gets the message: one agent, some of them, or everyone who can answer. */
  function writeTo(participantIds: string[], everyone = false) {
    const [first] = participantIds;
    if (disabled || first === undefined) return;
    // Names typed with @ count before what is chosen, so they become plain words.
    const words = withoutMentions(draft.text, room.participants);
    if (words !== draft.text) draft.edit(words);
    setChoice(participantIds.length === 1 ? FOCUS_ONLY
      : { ids: participantIds, kept: everyone ? [] : participantIds.filter((participantId) => limited.has(participantId)) });
    if (!room.focusedId || !participantIds.includes(room.focusedId)) moveFocus(first);
  }

  function moveFocus(participantId: string) {
    choose(participantId);
    void act({ action: 'focus', participantId }).then((ok) => { if (!ok) unchoose(participantId); });
  }

  function sendTo(participantId: string | null, text: string) {
    follow();
    void act({ action: 'send', text, ...(participantId ? { targetParticipantIds: [participantId] } : {}) });
  }
  const compact = (participantId: string, invocation: string) => {
    if (!room.reservedIds.has(participantId)) sendTo(participantId, invocation);
  };
  const reconnect = ({ agent, id: participantId }: { agent: string; id: string }) =>
    void act({ action: 'join', agent, reconnectParticipantId: participantId });
  const reconnectAll = (participants: readonly { agent: string; id: string }[]) => {
    const ended = participants.filter((participant) => participant.id);
    if (!ended.length) return;
    // Put the currently focused participant last so it stays in focus after all reconnects queue.
    const ordered = [
      ...ended.filter((participant) => participant.id !== room.focusedId),
      ...ended.filter((participant) => participant.id === room.focusedId),
    ];
    void actions.reconnectAll(ordered);
  };

  // The form of the agent that is about to join.
  const [joining, setJoining] = useState<{ id: string | null; agentId: string | null }>({ id: null, agentId: null });
  const conversationId = snapshot?.id ?? null;
  const setJoiningAgent = (agentId: string | null) => setJoining({ id: conversationId, agentId });
  const launcher = {
    conversationPath: path,
    agents: agents.data ?? [],
    entryCount: entries.length,
    openAgentId: joining.id === conversationId ? joining.agentId : null,
    knownConfigByAgent: knownConfig(agents.data ?? [], room.live),
    disabled,
    connecting: connection === 'connecting' && !pending,
    onOpenChange: setJoiningAgent,
    onJoin: (options: JoinOptions) => act({ action: 'join', ...options }, (result) => {
      if (typeof result?.participantId !== 'string') return;
      setChoice(FOCUS_ONLY);
      choose(result.participantId);
    }),
  };

  // For the messages, which are drawn again only when one of these is another one.
  const openMessageFile = useSteadyCallback((file: string, line?: number) => { void openFile({ path: file, line }); });
  const links = useMemo<MarkdownDocumentLinks>(() => ({
    workspaceRoot: workspace.workspacePath,
    resolveReferences: true,
    fileUrl: (file) => documentFileUrl(id, file),
    onOpenFile: openMessageFile,
  }), [workspace.workspacePath, id, openMessageFile]);
  const openMadeFile = useCallback((file: string) => openMessageFile(file), [openMessageFile]);
  const navigate = useNavigate();
  const openPageInBrowser = useSteadyCallback((url: string, title?: string) => {
    openInAppBrowser(id, { url, title });
    navigate(workspaceMenuPath(id, 'browser'));
  });
  const answerPermission = useSteadyCallback(actions.answerPermission);
  const answerQuestion = useSteadyCallback(actions.answerQuestion);
  const answerSignIn = useSteadyCallback(actions.answerSignIn);
  const prefillReview = useSteadyCallback((peerId: string, peerAlias: string, author: string) => {
    setChoice(FOCUS_ONLY);
    if (peerId !== room.focusedId) focusAgent(peerId);
    fillPrompt(`@${peerAlias} Review ${author}'s response above.`);
  });
  const dismissAgent = useSteadyCallback((participantId: string) => { void act({ action: 'remove', participantId }); });
  // Every message has these buttons, so what is on the way to the person is drawn before they are.
  const handoffDisabled = useDeferredValue(room.participants.length > 1 && disabled);

  const [dropHover, setDropHover] = useState(false);
  return (
    <section ref={pane} aria-label="Conversation" tabIndex={-1}
      data-conversation-picker={selecting || !known ? '' : undefined}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes(HARNESS_DRAG_TYPE)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          if (!dropHover) setDropHover(true);
        } else if (event.dataTransfer.types.includes('Files')) {
          // Always taken, or the browser would leave the app and open the file.
          event.preventDefault();
          event.dataTransfer.dropEffect = canAttach ? 'copy' : 'none';
          if (canAttach && !dropHover) setDropHover(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropHover(false);
      }}
      onDrop={(event) => {
        setDropHover(false);
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          const { files, folder } = droppedFiles(event.dataTransfer);
          draft.attach(files);
          if (folder && canAttach) setError('Folders cannot be attached. Drop the files in it instead.');
          return;
        }
        const dropped = event.dataTransfer.getData(HARNESS_DRAG_TYPE);
        if (!dropped || !agents.data?.some((agent) => agent.id === dropped && agent.installed)) return;
        event.preventDefault();
        setJoiningAgent(dropped);
      }}
      className={`flex h-full min-h-0 min-w-0 flex-col bg-card ${dropHover ? 'ring-2 ring-inset ring-primary' : ''}`}>
      <ConversationHeader workspace={workspace} active={active} title={selecting ? undefined : room.title} strip={strip} onTerminal={onTerminal}
        newConversation={snapshot && !selecting && !room.ended
          ? { disabled, onStart: newConversation }
          : undefined} />
      <div className="shrink-0">
        <WhereAreWeNotices strip={strip} />
      </div>

      {selecting ? (
        <AgentPicker workspaceId={id} agents={agents} draft={draft} showQuestion={showQuestion} composer={composer}
          startsLater={disabled || draft.uploads.length > 0}
          connecting={connection === 'connecting'}
          onStart={(agent) => void act({ action: 'start', agent: agent.id, id: picker.previousId }, (result) => {
            if (typeof result?.id === 'string') {
              // Any other chat stays in the menu, and keeps its own unsent text.
              draft.moveTo(result.id, { agentId: agent.id, recipient: agent.name },
                snapshot && picker.bringDraft ? snapshot.id : typeof result.replacedId === 'string' ? result.replacedId : undefined);
            }
            picker.closeFor(picker.previousId);
            follow();
          })}
          onCheckAgain={() => {
            pane.current?.focus({ preventScroll: true });
            void agents.checkAgain();
          }}>
          <OtherDrafts draft={draft} ended={room.ended} canUse={false} />
          <EarlierDrafts draft={draft} />
          {picker.choosing && <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={picker.close}>Back</Button>}
        </AgentPicker>
      ) : (
        <>
          <div ref={list} {...scrolling} className={`min-h-0 flex-1 overflow-y-auto px-4 py-4 ${from > 0 ? 'filling' : ''}`}>
            <p className="sr-only" aria-live="polite" data-conversation-announcer="">{announcement}</p>
            <div className="mx-auto max-w-[72ch] space-y-4">
              {!snapshot && !view.known && <Late><p role="status" className="text-sm text-muted-foreground">Opening conversation…</p></Late>}
              {snapshot && (
                <PullRequestCardsActive value={active}>
                  <MessageEntries workspaceId={id} snapshot={snapshot} room={room} items={items} from={from}
                    arrivedFrom={opened?.entries ?? 0} filesMade={filesMade}
                    turns={steps.finished} openTurnKey={steps.openKey} onToggleSteps={steps.toggle}
                    open={connected} changingIds={changingIds} handoffDisabled={handoffDisabled}
                    links={links} renderAfterParagraph={pullRequests.cardsFor} renderChecks={pullRequests.checksFor} onOpenFile={openMadeFile}
                    onOpenInBrowser={archived ? undefined : openPageInBrowser}
                    onPermission={answerPermission} onQuestion={answerQuestion} onSignIn={answerSignIn}
                    onPrefillReview={prefillReview} onDismiss={dismissAgent} />
                </PullRequestCardsActive>
              )}
              {room.empty && (
                <div className="space-y-2 py-6 text-center">
                  <p role="status" className="text-sm text-muted-foreground">No agents in this room. Bring one in to keep going.</p>
                  <EmptyRoomLauncher {...launcher} />
                </div>
              )}
              {snapshot && !archived && <GoalReachedCard workspaceId={id} active={active} busy={snapshot.status === 'working'} saidAt={lastSaidAt(snapshot)} onNotDone={() => composer.current?.focus()} />}
              {snapshot && room.ended && <ChatEnd workspaceId={id} snapshot={snapshot} room={room} disabled={disabled} connecting={connection === 'connecting' && !pending} onContinue={reconnect} onContinueAll={reconnectAll} onNew={newConversation} />}
              {connected && snapshot?.status === 'starting' && <p role="status" className="text-sm text-muted-foreground">Starting {room.name}…</p>}
              {connection !== 'offline' && snapshot && <WorkingLines snapshot={snapshot} room={room} steps={steps} clock={clock} statusId={statusId} renderChecks={pullRequests.checksFor} />}
              <OtherDrafts draft={draft} ended={room.ended} canUse={snapshot !== null && !room.ended} />
              {(!snapshot || room.ended) && <EarlierDrafts draft={draft} />}
              {snapshot && room.ended && (
                <QueuedMessages queue={snapshot.queue ?? []} participants={room.participants} now={now} paused={false} hold={null} working={false} ended
                  disabled={disabled} act={(body, after) => void act(body, after)} keep={draft.keepQueued} />
              )}
              {connected && snapshot?.status === 'stopping' && <p role="status" className="text-xs text-muted-foreground">Stopping {room.name}…</p>}
            </div>
          </div>
          {snapshot && !room.ended && (
            <MessageForm workspaceId={id} snapshot={snapshot} room={room} recipients={recipients} limitedIds={limited} now={now} draft={draft} availability={availability}
              connected={connected} connecting={connection === 'connecting'} archived={archived} canAttach={canAttach} actions={actions} launcher={launcher} composer={composer}
              describedBy={connected && snapshot.status === 'working' ? statusId : undefined}
              onSubmit={submit} onTargets={writeTo} onFocusAgent={focusAgent} onCompact={compact} onReconnect={reconnect} onRemove={dismissAgent} onHandedOver={() => setChoice(FOCUS_ONLY)}
              onCommand={(text) => sendTo(room.participants.length > 1 ? room.focusedId : null, text)}
              suggestions={!archived && <>
                <PullRequestNews workspaceId={id} prs={pullRequests.all} active={active} onShow={pullRequests.show} />
                {!entries.some(isWaitingForPerson) && !room.empty && pullRequests.openOne && (
                  <PullRequestSuggestions workspaceId={id} pr={pullRequests.openOne} active={active}
                    disabled={!(availability.canSend || availability.canQueue) || pending}
                    askedIds={asked.ids} askedTexts={asked.texts}
                    onAsk={(suggestion, text) => ask(text, () => asked.mark(suggestion))} />
                )}
              </>} />
          )}
        </>
      )}
      {connection === 'offline' && <p role="status" className="shrink-0 px-4 pb-2 text-xs text-muted-foreground">Conversation disconnected. Reconnecting…</p>}
      {!draft.saved && <p role="alert" className="px-4 pb-2 text-xs text-destructive">The app could not save this draft for restart.</p>}
      {error && <p role="alert" className="shrink-0 break-words px-4 pb-2 text-xs text-destructive">{error}</p>}
    </section>
  );
}
