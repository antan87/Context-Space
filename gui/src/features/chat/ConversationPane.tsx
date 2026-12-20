import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { ArrowRight, BookOpen, Ellipsis, Gauge, Shrink, Terminal } from 'lucide-react';

import { FULL_ACCESS_MODES, isWaitingForPerson, type ConversationCommand, type ConversationLimits } from '../../../../src/agent/conversation-types.js';
import { useClockTick } from '../../lib/useClockTick.js';
import { ChatMarkdown } from '../../components/ChatMarkdown.js';
import { DraftRecovery } from '../../components/DraftRecovery.js';
import { HarnessIcon } from '../../components/icons/HarnessIcon.js';
import {
  Button, Composer, IconButton, Menu, MenuItem, MenuPopup, MenuTrigger,
  Popover, PopoverPopup, PopoverTrigger, Select, SelectItem, SelectPopup, SelectTrigger, SelectValue,
  Tooltip, TooltipPopup, TooltipTrigger,
} from '../../design/index.js';
import { useLaunchTerminal, useWorkspaceRepositories } from '../../lib/api/queries.js';
import { DRAFT_LENGTH_MESSAGE, isDraftRecovery, MAX_DRAFT_LENGTH, withoutDraft, workspaceDraftKeys } from '../../lib/draftStorage.js';
import { repoName } from '../../lib/status.js';
import type { Feature } from '../../types.js';
import { WhereAreWeNotices, WhereAreWeSummary } from '../progress/WhereAreWeStrip.js';
import { useWhereAreWe } from '../progress/useWhereAreWe.js';
import { dashboardSessionFetch } from '../terminal/client.js';
import { toPromptText } from '../terminal/promptFill.js';
import { useOpenFileReference } from '../workspace-shell/useOpenFileReference.js';
import { closeCodeWindow, invalidateReferenceIntent, isCodeWindowOpen, pullRequestRequests, type PullRequestOpenRequest } from '../workspace-shell/openRequests.js';
import { isArchivedWorkspace } from '../../app/workspaceList.js';
import { browserPath, goToWorkspace, parseWorkspacePath } from './chatRoute.js';
import { usePullRequests } from '../pulls/pullRequests.js';
import {
  matchWorkspacePullRequestLink,
  normalizeSuggestionText,
  type PullRequestSuggestion,
  type WorkspacePullRequestLink,
} from '../pulls/pullRequestLinks.js';
import { ChatPullRequestCard } from '../pulls/ChatPullRequestCard.js';
import { PullRequestSuggestions } from '../pulls/PullRequestSuggestions.js';
import { ConversationPermissionCard } from './ConversationPermissionCard.js';
import { ConversationQuestionCard, type QuestionAnswerContent, type QuestionAnswerResult } from './ConversationQuestionCard.js';
import { ConversationSignInCard } from './ConversationSignInCard.js';
import { McpServers } from './McpServers.js';
import { conversationDraftState, moveConversationDraft, restartConversationDraft, subscribeToDrafts, updateConversationDrafts } from './conversationDrafts.js';
import { useLocation, useNavigate } from 'react-router-dom';
import { conversationPath, useConversationView } from './useConversationView.js';
import { conversationAvailability, conversationTitle } from './conversationViewState.js';
import { useConversationAgents } from './useConversationAgents.js';
import { QueuedMessages } from './QueuedMessages.js';
import { groupWork } from './chatWork.js';
import { WorkRun } from './WorkRun.js';
import { AgentWorking } from './AgentWorking.js';
import { limitDetails, limitNotice } from './chatLimits.js';

class ConversationActionError extends Error {
  field?: string;
  readonly reported: boolean;
  constructor(message: string, field?: string, reported = false) {
    super(message);
    this.field = field;
    this.reported = reported;
  }
}
function CommandList({ commands }: { commands: ConversationCommand[] | null }) {
  const groups = [
    { kind: 'workspace', label: 'Workspace skills' },
    { kind: 'command', label: 'Agent commands' },
    { kind: 'plugin', label: 'Plugins' },
  ] as const;
  return (
    <Popover>
      <PopoverTrigger render={<Button type="button" size="sm" variant="ghost" className="shrink-0" />}>
        <BookOpen className="size-4" aria-hidden="true" /> Skills
      </PopoverTrigger>
      <PopoverPopup side="top" className="max-h-72 w-80 max-w-[calc(100vw-32px)] overflow-auto p-3">
        {!commands && <p className="text-sm text-muted-foreground">The agent has not reported its skills and commands yet.</p>}
        {commands && groups.map(({ kind, label }) => {
          const rows = commands.filter((command) => command.kind === kind);
          return (
            <section key={kind} aria-label={label} className="mb-3 last:mb-0">
              <h3 className="mb-1 text-xs font-semibold">{label}</h3>
              {rows.length ? (
                <ul className="space-y-2">
                  {rows.map((command, index) => (
                    <li key={index} className="text-xs">
                      <code className="break-all">{command.invocation}</code>
                      {command.clash && <span className="ml-2 text-muted-foreground">Name clash</span>}
                      <p className="text-muted-foreground">{command.description}</p>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-xs text-muted-foreground">None reported</p>}
            </section>
          );
        })}
      </PopoverPopup>
    </Popover>
  );
}

const EMPTY_ASKED: ReadonlySet<string> = new Set();

export function ConversationPane({ workspace, active, onTerminal, incomingDraft: queuedDraft, onDraftSeen }: {
  workspace: Feature;
  active: boolean;
  onTerminal: () => void;
  incomingDraft?: { id: string; text: string; workspaceKey?: string };
  onDraftSeen: (id: string, saved: boolean) => void;
}) {
  const path = conversationPath(workspace.branchName);
  const location = useLocation();
  const navigate = useNavigate();
  const pickerRequest = useRef<string>(undefined);
  const resumeRequest = useRef<string>(undefined);
  const launchTerminal = useLaunchTerminal();
  const { current: workspaceKey, legacy: legacyKey } = workspaceDraftKeys(workspace);
  const incomingDraft = queuedDraft?.workspaceKey === workspaceKey ? queuedDraft : undefined;
  const liveView = useConversationView(active ? path : null);
  const [lastView, setLastView] = useState(liveView);
  if (active && liveView.known && liveView !== lastView) setLastView(liveView);
  const view = active && liveView.known ? liveView : { ...lastView, connection: liveView.connection };
  const known = active && liveView.known;
  const [picker, setPicker] = useState<{ previous: string }>();
  const { drafts, saved } = useSyncExternalStore(subscribeToDrafts, () => conversationDraftState(workspaceKey));
  const legacy = useSyncExternalStore(subscribeToDrafts, () => conversationDraftState(legacyKey));
  const draftSeen = useRef<string>(undefined);
  const [pending, setPending] = useState(false);
  const request = useRef(false);
  const [error, setError] = useState('');
  const messages = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLElement>(null);
  const follow = useRef(true);
  const composer = useRef<HTMLTextAreaElement>(null);
  const replyRef = useRef<((target: string) => void) | null>(null);
  const openFile = useOpenFileReference(workspace.branchName, workspace.workspacePath, workspace.repos);
  // Only the work's own archivedAt: restored work keeps its old archive record.
  const archived = isArchivedWorkspace(workspace);
  const prList = usePullRequests(workspace.branchName, active);
  const workspacePrs = useMemo(() => prList.data?.pullRequests ?? [], [prList.data?.pullRequests]);
  const openPr = useMemo(() => (archived ? null : (workspacePrs.find((p) => p.state === 'OPEN') ?? null)), [archived, workspacePrs]);
  const openPullRequest = useCallback((target: PullRequestOpenRequest) => {
    // A file still being located would open over the PR view when it answers: this newer request wins.
    invalidateReferenceIntent();
    pullRequestRequests.open(workspace.branchName, target);
    if (isCodeWindowOpen(workspace.branchName)) closeCodeWindow(workspace.branchName, null);
    const here = parseWorkspacePath(browserPath());
    if (here?.workspace !== workspace.branchName || here.section !== 'pulls') {
      goToWorkspace(navigate, workspace.branchName, 'pulls');
    }
  }, [navigate, workspace.branchName]);
  const [askedChipsByConv, setAskedChipsByConv] = useState<Record<string, ReadonlySet<string>>>({});
  const { snapshot, connection } = view;
  const { canSend, canStop, ended } = conversationAvailability(view);
  // New notices (a refused model, effort or mode change, a stopped agent) are read out once. Notices already
  // there when a conversation opens are not.
  const noticeCount = snapshot?.entries.reduce((count, entry) => count + (entry.kind === 'notice' ? 1 : 0), 0) ?? 0;
  const seenNotices = useRef<{ id: string; count: number } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    const id = snapshot?.id;
    if (!id) return;
    const seen = seenNotices.current;
    seenNotices.current = { id, count: noticeCount };
    if (seen?.id !== id || noticeCount <= seen.count) return;
    const latest = snapshot.entries.findLast((entry) => entry.kind === 'notice');
    if (latest?.kind === 'notice') setAnnouncement(latest.text);
  }, [snapshot, noticeCount]);
  const queue = snapshot?.queue ?? [];
  const turnRunning = snapshot?.status === 'working' || snapshot?.status === 'stopping' || snapshot?.status === 'changing-model';
  // While the agent works, a message waits in the queue and goes after the turn.
  const canQueue = connection === 'open' && turnRunning && queue.length < 10;
  const queuedRequest = useRef<{ text: string; id: string } | null>(null);
  // When each turn began here, for the working clock. A turn already running when the page opened counts from then.
  const turnStarts = useRef(new Map<string, number>());
  function turnStarted(turnId: string | undefined): number {
    if (!turnId) return Date.now();
    let start = turnStarts.current.get(turnId);
    if (start === undefined) turnStarts.current.set(turnId, start = Date.now());
    return start;
  }
  // Entries that arrive while the conversation is open rise into place; the ones it opened with do not.
  const arrived = useRef<{ id: string; from: number } | null>(null);
  if (snapshot && arrived.current?.id !== snapshot.id) arrived.current = { id: snapshot.id, from: snapshot.entries.length };
  const isNew = (index: number) => arrived.current !== null && index >= arrived.current.from;
  // Runs of tool calls fold into one line; these are the ones the person opened.
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(() => new Set());
  // Free up memory runs the agent's own compact command, so it shows only when the agent lists one.
  const compactCommand = snapshot?.commands?.find((command) => command.kind === 'command'
    && command.invocation.replace(/^[/$]/, '').toLowerCase() === 'compact');
  const choosing = picker?.previous === snapshot?.id && picker !== undefined;
  const selecting = (!snapshot && known) || choosing;
  const agents = useConversationAgents(path, active && selecting);
  const repos = useWorkspaceRepositories(active ? workspace.branchName : null).data;
  const firstMessage = snapshot?.entries.find((entry) => entry.kind === 'user');
  const name = snapshot?.agentName ?? snapshot?.agent ?? '';
  const title = snapshot ? conversationTitle(firstMessage?.kind === 'user' ? firstMessage.text : undefined, name, ended) : 'Conversation';
  const draftInputId = useId();
  const draftHintId = useId();
  const agentDetailsId = useId();
  const workingStatusId = useId();
  // Seen working (even while it waits for an answer), the turn's clock starts now.
  const workingSince = snapshot?.status === 'working' ? turnStarted(snapshot.turnId) : undefined;
  const waitingForAnswer = snapshot?.entries.some(isWaitingForPerson);
  const draftKey = !selecting && snapshot && !ended ? snapshot.id : 'unassigned';
  const draftAgentId = draftKey === 'unassigned' ? undefined : snapshot?.agent;
  const draftRecipient = draftAgentId ? name : undefined;
  const draft = drafts[draftKey]?.text ?? '';
  const pickerSession = selecting ? `${workspaceKey}:${snapshot?.id ?? 'none'}` : null;
  const [waitingQuestionSession, setWaitingQuestionSession] = useState<string | null>(null);
  if (pickerSession && (draft || incomingDraft) && waitingQuestionSession !== pickerSession) {
    setWaitingQuestionSession(pickerSession);
  } else if (waitingQuestionSession !== null && (!pickerSession || (!active && !draft && !incomingDraft))) {
    setWaitingQuestionSession(null);
  }
  const showWaitingQuestion = Boolean(draft || incomingDraft || (pickerSession && waitingQuestionSession === pickerSession));

  const fillPrompt = (text: string) => {
    const data = toPromptText(text);
    if (!data || connection !== 'open' || !snapshot || ended || selecting) return false;
    let tooLong = false;
    updateConversationDrafts(workspaceKey, (current) => {
      const previous = current[draftKey]?.text;
      const nextText = previous ? `${previous}\n\n${data}` : data;
      if (nextText.length > MAX_DRAFT_LENGTH) {
        tooLong = true;
        return current;
      }
      return { ...current, [draftKey]: { text: nextText, agentId: draftAgentId, recipient: draftRecipient } };
    });
    if (tooLong) {
      setError(DRAFT_LENGTH_MESSAGE);
      return false;
    }
    requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }));
    return true;
  };
  const strip = useWhereAreWe({
    workspace: workspace.branchName,
    active,
    fillPrompt,
    fillUnavailableNotice: known && (!snapshot || ended || selecting)
      ? 'Start a conversation first. Nothing was added.'
      : undefined,
    replyRef,
    openFile: (reference) => { void openFile(reference); },
    openPullRequest,
  });

  const convKey = snapshot ? `${workspaceKey}:${snapshot.id}` : null;
  const askedChipIds = (convKey ? askedChipsByConv[convKey] : undefined) ?? EMPTY_ASKED;
  const askedChipTexts = useMemo(() => {
    const texts = new Set<string>();
    for (const entry of snapshot?.entries ?? []) {
      if (entry.kind === 'user') texts.add(normalizeSuggestionText(entry.text));
    }
    for (const item of snapshot?.queue ?? []) {
      texts.add(normalizeSuggestionText(item.text));
    }
    return texts;
  }, [snapshot?.entries, snapshot?.queue]);

  const markChipAsked = useCallback((id: string) => {
    if (!convKey) return;
    setAskedChipsByConv((prev) => {
      const current = prev[convKey];
      if (current?.has(id)) return prev;
      const next = new Set(current);
      next.add(id);
      return { ...prev, [convKey]: next };
    });
  }, [convKey]);

  const renderPrCards = useCallback((hrefs: string[]) => {
    if (hrefs.length === 0 || workspacePrs.length === 0) return null;
    const matched: WorkspacePullRequestLink[] = [];
    const seen = new Set<string>();
    for (const href of hrefs) {
      const link = matchWorkspacePullRequestLink(href, workspacePrs);
      if (!link || seen.has(link.url)) continue;
      seen.add(link.url);
      matched.push(link);
    }
    if (matched.length === 0) return null;
    return (
      <>
        {matched.map((link) => (
          <ChatPullRequestCard
            key={link.url}
            workspaceId={workspace.branchName}
            link={link}
            active={active}
            canMerge={!archived}
            onShow={openPullRequest}
          />
        ))}
      </>
    );
  }, [workspacePrs, workspace.branchName, active, archived, openPullRequest]);

  /**
   * A message the ended conversation never sent goes back to the message box, after what is there.
   * 'saved' only once the box is saved, so the queued copy is removed only then; asked again, it
   * only checks the save.
   */
  function keepQueued(text: string, again: boolean): 'saved' | 'unsaved' | 'refused' {
    if (again) return editDraft(draft) ? 'saved' : 'unsaved';
    const next = draft ? `${draft}\n\n${text}` : text;
    if (next.length > MAX_DRAFT_LENGTH) {
      setError(DRAFT_LENGTH_MESSAGE);
      return 'refused';
    }
    return editDraft(next) ? 'saved' : 'unsaved';
  }

  /** False when the text is too long or could not be saved. */
  function editDraft(text: string): boolean {
    if (text.length > MAX_DRAFT_LENGTH) {
      setError(DRAFT_LENGTH_MESSAGE);
      return false;
    }
    if (error === DRAFT_LENGTH_MESSAGE) setError('');
    return updateConversationDrafts(workspaceKey, (current) => {
      const next = { ...current };
      if (text) next[draftKey] = { text, agentId: draftAgentId, recipient: draftRecipient };
      else delete next[draftKey];
      return next;
    });
  }

  useEffect(() => {
    if (!active || !incomingDraft || !known || incomingDraft.id === draftSeen.current) return;
    draftSeen.current = incomingDraft.id;
    let tooLong = false;
    const persisted = updateConversationDrafts(workspaceKey, (current) => {
      const previous = current[draftKey]?.text;
      const text = previous ? `${previous}\n\n${incomingDraft.text}` : incomingDraft.text;
      if (text.length > MAX_DRAFT_LENGTH) {
        tooLong = true;
        return current;
      }
      return {
        ...current,
        [draftKey]: {
          text,
          agentId: draftAgentId,
          recipient: draftRecipient,
        },
      };
    });
    if (tooLong) setError(DRAFT_LENGTH_MESSAGE);
    onDraftSeen(incomingDraft.id, persisted && !tooLong);
    requestAnimationFrame(() => {
      const focused = document.activeElement;
      if ((focused === document.body || focused === pane.current) && composer.current?.getClientRects().length) {
        composer.current.focus({ preventScroll: true });
      }
    });
  }, [active, known, incomingDraft, draftKey, draftAgentId, draftRecipient, onDraftSeen, workspaceKey]);

  useEffect(() => {
    if (!active || connection !== 'open' || !known || location.state?.newConversation !== workspace.branchName
        || pickerRequest.current === location.key) return;
    pickerRequest.current = location.key;
    if (snapshot && (snapshot.status === 'ready' || snapshot.status === 'ended')) {
      setPicker({ previous: snapshot.id });
    }
    // The request is used once. Take it off the history entry, so Back to it after this pane was
    // unmounted shows the conversation rather than the picker again. Other state on the entry stays.
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: { ...location.state, newConversation: undefined } });
  }, [active, connection, known, location.key, location.pathname, location.search, location.hash, location.state, snapshot, workspace.branchName, navigate]);

  // Resume in chat from a past session's transcript: open it here once, unless a turn is still running.
  useEffect(() => {
    const asked = (location.state as { resumeSession?: { workspace?: unknown; agent?: unknown; sessionId?: unknown } } | null)?.resumeSession;
    // A request still in flight (a model change, say) would swallow the start: wait for it to finish.
    if (!active || connection !== 'open' || !known || pending || asked?.workspace !== workspace.branchName
        || typeof asked.agent !== 'string' || typeof asked.sessionId !== 'string' || resumeRequest.current === location.key) return;
    resumeRequest.current = location.key;
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: { ...location.state, resumeSession: undefined } });
    if (snapshot && snapshot.status !== 'ready' && snapshot.status !== 'ended') {
      setError('Finish or stop the current turn, then resume that session again.');
      return;
    }
    setPicker(undefined);
    void act({ action: 'start', agent: asked.agent, id: snapshot?.id ?? null, resume: { sessionId: asked.sessionId } });
    // `act` is recreated each render; the request is guarded by its history entry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, connection, known, pending, location.key, location.pathname, location.search, location.hash, location.state, snapshot, workspace.branchName, navigate]);

  function chooseAgain() {
    if (snapshot) setPicker({ previous: snapshot.id });
    setError('');
  }

  useLayoutEffect(() => {
    if (active && messages.current && follow.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [active, snapshot]);

  // The list shrinks when the message box grows (a queued message, its editor, Send now's question): keep the
  // newest line in view if it was. Content that grows inside the list, like an opened run of work, does not move it.
  useEffect(() => {
    const box = messages.current;
    if (!active || selecting || !box || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (follow.current) box.scrollTop = box.scrollHeight;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [active, selecting]);

  useLayoutEffect(() => {
    if (!active || !selecting || document.activeElement !== pane.current) return;
    const target = composer.current ?? pane.current?.querySelector<HTMLElement>('[data-conversation-agent]:not(:disabled)');
    target?.focus({ preventScroll: true });
  }, [active, selecting, agents.data, agents.isError, agents.isFetching, connection, pending, showWaitingQuestion]);

  useEffect(() => {
    const focused = document.activeElement;
    if (canSend && active && !selecting && (focused === document.body || focused === pane.current)) {
      composer.current?.focus({ preventScroll: true });
    }
  }, [active, canSend, selecting]);

  async function postAction(body: Record<string, unknown>) {
    const response = await dashboardSessionFetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: snapshot?.id ?? null, ...body }),
    });
    const result = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok) {
      throw new ConversationActionError(
        typeof result?.error === 'string' ? result.error : 'The app could not reach the conversation.',
        typeof result?.field === 'string' ? result.field : undefined,
        result?.reported === true,
      );
    }
    return result;
  }

  async function answerPermission(requestId: string, decision: 'allow' | 'deny'): Promise<boolean> {
    setError('');
    try {
      await postAction({ action: 'permission', requestId, decision });
      composer.current?.focus({ preventScroll: true });
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The app could not reach the conversation.');
      return false;
    }
  }

  async function answerQuestion(
    requestId: string,
    decision: 'accept' | 'decline',
    content?: QuestionAnswerContent,
  ): Promise<QuestionAnswerResult> {
    setError('');
    try {
      await postAction({
        action: 'answer',
        requestId,
        decision,
        ...(content !== undefined ? { content } : {}),
      });
      composer.current?.focus({ preventScroll: true });
      return { ok: true };
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'The app could not reach the conversation.';
      const field = reason instanceof ConversationActionError ? reason.field : undefined;
      if (!field) setError(message);
      return { ok: false, error: message, field };
    }
  }

  async function answerSignIn(requestId: string, decision: 'accept' | 'decline'): Promise<boolean> {
    setError('');
    try {
      await postAction({ action: 'sign-in', requestId, decision });
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The app could not reach the conversation.');
      return false;
    }
  }

  async function act(body: Record<string, unknown>, after?: (result: Record<string, unknown> | null) => void) {
    if (request.current) return;
    request.current = true;
    setPending(true);
    setError('');
    try {
      const result = await postAction(body);
      after?.(result);
    } catch (reason) {
      // The stream keeps the latest state even if the request lost its connection.
      if (!(reason instanceof ConversationActionError && reason.reported)) {
        setError(reason instanceof Error ? reason.message : 'The app could not reach the conversation.');
      }
    } finally {
      request.current = false;
      setPending(false);
    }
  }

  function send(event: FormEvent) {
    event.preventDefault();
    // A queued request whose answer was lost is retried as itself, even once the turn ended, so the
    // server can tell it already has it and it is never sent a second time.
    const retryQueued = queuedRequest.current !== null && queuedRequest.current.text === draft && connection === 'open' && !ended;
    if (!pending && draft.trim() && ((!canSend && canQueue) || retryQueued)) {
      const sent = drafts[draftKey];
      const text = draft;
      // A retry of the same words keeps its ID, so the queue never takes them twice.
      if (queuedRequest.current?.text !== text) queuedRequest.current = { text, id: crypto.randomUUID() };
      const queuedId = queuedRequest.current.id;
      void act({ action: 'queue', queuedId, text }, () => {
        queuedRequest.current = null;
        updateConversationDrafts(workspaceKey, (current) => withoutDraft(current, draftKey, sent));
      });
      return;
    }
    if (!canSend || pending || !draft.trim()) return;
    const sent = drafts[draftKey];
    const text = draft;
    const target = snapshot?.agent;
    follow.current = true;
    void act({ action: 'send', text }, () => {
      if (target) replyRef.current?.(target);
      updateConversationDrafts(workspaceKey, (current) => withoutDraft(current, draftKey, sent));
    });
  }

  function askSuggestion(id: PullRequestSuggestion['id'], text: string) {
    if (pending || !snapshot || ended) return;
    if (!canSend && canQueue) {
      const queuedId = crypto.randomUUID();
      void act({ action: 'queue', queuedId, text }, () => {
        markChipAsked(id);
      });
      return;
    }
    if (!canSend) return;
    const target = snapshot.agent;
    follow.current = true;
    void act({ action: 'send', text }, () => {
      if (target) replyRef.current?.(target);
      markChipAsked(id);
    });
  }

  function recover(source: string, id: string, text: string) {
    if ((draft ? draft.length + 2 : 0) + text.length > MAX_DRAFT_LENGTH) {
      setError(DRAFT_LENGTH_MESSAGE);
      return;
    }
    const agent = { agentId: draftAgentId, recipient: draftRecipient };
    if (source === workspaceKey) {
      updateConversationDrafts(workspaceKey, (current) => moveConversationDraft(current, id, draftKey, agent));
      return;
    }
    const original = legacy.drafts[id];
    const persisted = updateConversationDrafts(workspaceKey, (current) => ({
      ...current,
      [draftKey]: { text: current[draftKey]?.text ? `${current[draftKey].text}\n\n${text}` : text, ...agent },
    }));
    if (persisted) updateConversationDrafts(source, (current) => withoutDraft(current, id, original));
  }
  const recoverableDrafts = [
    ...Object.entries(drafts).filter(([id]) => !isDraftRecovery(id) && (id !== draftKey || ended))
      .map(([id, value]) => ({ source: workspaceKey, id, ...value })),
    ...Object.entries(legacy.drafts).map(([id, value]) => ({ source: legacyKey, id, ...value })),
  ].map(({ source, id, text, recipient }) => (
    <details key={JSON.stringify([source, id])} className="rounded-card border border-border px-3 py-2 text-sm" open={ended}>
      <summary>{recipient ? `Unsent draft for ${recipient}` : 'Unsent question'}{source === legacyKey ? ' (earlier workspace)' : ''}</summary>
      <p className="mt-2 whitespace-pre-wrap break-words">{text}</p>
      {snapshot && !ended && !selecting && <Button type="button" size="sm" variant="outline" onClick={() => recover(source, id, text)}>Use in this conversation</Button>}
    </details>
  ));
  const earlierMessages = Object.entries(drafts).filter(([id]) => isDraftRecovery(id)).map(([id, earlier]) => (
    <DraftRecovery key={id} label="Your earlier unsent message" text={earlier.text}
      restoreBlocked={draft ? 'Clear the message box to restore the earlier draft' : undefined}
      restore={() => updateConversationDrafts(workspaceKey, (current) =>
        current[draftKey] || current[id] !== earlier ? current
          : moveConversationDraft(current, id, draftKey, { agentId: draftAgentId, recipient: draftRecipient }))}
      discard={() => updateConversationDrafts(workspaceKey, (current) => withoutDraft(current, id, earlier))}
      copyError="Could not copy the message." />
  ));

  return (
    <section ref={pane} aria-label="Conversation" tabIndex={-1}
      data-conversation-picker={selecting || !known ? '' : undefined}
      className="flex h-full min-h-0 min-w-0 flex-col bg-card">
      <header className="shrink-0 border-b border-border px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="min-w-0 truncate text-base font-semibold">
            {selecting ? 'New conversation' : title}
          </h2>
          <Menu>
            <MenuTrigger render={<IconButton label="Conversation options" icon={<Ellipsis />} />} />
            <MenuPopup align="end">
              {snapshot && !selecting && !ended && (
                <MenuItem disabled={pending || !canSend} onClick={chooseAgain}>
                  New conversation
                </MenuItem>
              )}
              <MenuItem onClick={onTerminal}><Terminal className="size-4" /> Open terminal</MenuItem>
            </MenuPopup>
          </Menu>
        </div>
        {snapshot && !selecting && (
          <p data-testid="conversation-agent" className="flex items-center gap-1.5 text-xs font-medium text-state-ai">
            <HarnessIcon harness={snapshot.agent} className="size-3.5 shrink-0" />{name}
          </p>
        )}
        <div data-testid="conversation-location" className="mt-1 break-words text-xs text-muted-foreground">
          {repos?.length ? repos.map((repo) => (
            <p key={repo.path} title={repo.path}>
              {repo.name} · {repo.branch?.replace(/^refs\/heads\//, '') ?? 'Detached'} · {repo.editable ? 'worktree' : 'read-only checkout'}
            </p>
          )) : workspace.repos.map((repo) => <p key={repo}>{repoName(repo)}</p>)}
          {!repos?.length && !workspace.repos.length && 'No repository'}
        </div>
      </header>
      <div className="shrink-0 border-b border-border px-2.5 py-1.5">
        <WhereAreWeSummary strip={strip} />
      </div>
      <div className="shrink-0">
        <WhereAreWeNotices strip={strip} />
      </div>

      {selecting ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
          <div className="mx-auto max-w-lg space-y-4">
            <h3 className="text-sm font-semibold">Choose an agent</h3>
            {showWaitingQuestion && (
              <div className="space-y-1.5">
                <label htmlFor={draftInputId} className="block text-xs font-medium text-muted-foreground">Your question</label>
                <Composer id={draftInputId} ref={composer} value={draft} onChange={editDraft}
                  data-conversation-composer="" aria-label="Draft for a new conversation" aria-describedby={draftHintId}
                  placeholder="Your unsent question" rows={3} className="min-h-24" />
                <p id={draftHintId} className="text-xs text-muted-foreground">
                  Pick an agent to start. Your question goes into the message box; nothing is sent yet.
                </p>
              </div>
            )}
            {agents.isError && !agents.isFetching && (
              <div className="space-y-2">
                <p role="alert" className="text-sm text-destructive">Could not load agents.</p>
                <Button type="button" size="sm" variant="outline" data-conversation-agent=""
                  onClick={() => {
                    pane.current?.focus({ preventScroll: true });
                    void agents.checkAgain();
                  }}>Retry</Button>
              </div>
            )}
            {agents.isFetching && !agents.data && <p role="status" className="text-sm text-muted-foreground">Checking installed agents…</p>}
            {!agents.isError && agents.data && <div className="grid gap-2" role="group" aria-label="Agent">
              {agents.data.map(({ id, name, installed, problem, recoveryCommand, permissionNote }) => (
                <div key={id}>
                  <Button type="button" variant="outline" data-conversation-agent="" aria-label={`Start ${name} conversation`}
                    aria-describedby={`${agentDetailsId}-${id}`}
                    className={`h-auto min-h-12 w-full justify-start gap-3 rounded-card px-3 py-2 text-left shadow-none ${installed ? '' : 'disabled:opacity-100'}`}
                    disabled={!installed || pending || connection !== 'open'}
                    onClick={() => void act({ action: 'start', agent: id, id: picker?.previous ?? null }, (result) => {
                      if (typeof result?.id === 'string') {
                        const conversationId = result.id;
                        const agent = { agentId: id, recipient: name };
                        updateConversationDrafts(workspaceKey, (current) => (!snapshot || ended)
                          ? restartConversationDraft(current, conversationId, agent, snapshot?.id)
                          : moveConversationDraft(current, 'unassigned', conversationId, agent));
                      }
                      setPicker(undefined);
                      follow.current = true;
                    })}>
                    <HarnessIcon harness={id} className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{name}</span>
                      <span id={`${agentDetailsId}-${id}`} className="block whitespace-normal text-xs font-normal text-muted-foreground">
                        {installed && <span className="block">Choose a model in chat</span>}
                        {!installed && problem && <span className="block">{problem}</span>}
                        {!installed && recoveryCommand && <code className="block whitespace-pre-wrap break-words">{recoveryCommand}</code>}
                        {installed && permissionNote && <span className="block">{permissionNote}</span>}
                      </span>
                    </span>
                    {installed && <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                  </Button>
                  {!installed && (
                    <Button type="button" size="sm" variant="ghost" disabled={agents.isFetching}
                      onClick={() => {
                        pane.current?.focus({ preventScroll: true });
                        void agents.checkAgain();
                      }}>Check again</Button>
                  )}
                </div>
              ))}
            </div>}
            {recoverableDrafts}
            {earlierMessages}
            {choosing && <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setPicker(undefined)}>Back</Button>}
          </div>
        </div>
      ) : (
        <>
          <div ref={messages} onScroll={(event) => {
            const box = event.currentTarget;
            follow.current = box.scrollHeight - box.clientHeight - box.scrollTop < 48;
          }} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
            <p className="sr-only" aria-live="polite" data-conversation-announcer="">{announcement}</p>
            <div className="mx-auto max-w-[72ch] space-y-4">
              {!snapshot && !known && <p role="status" className="text-sm text-muted-foreground">Opening conversation…</p>}
              {snapshot && groupWork(snapshot.entries).map((item) => {
                if (item.type === 'work') return (
                  <WorkRun key={item.key} steps={item.steps} arrive={isNew(item.index)} open={openRuns.has(`${snapshot.id}/${item.key}`)} onToggle={() => setOpenRuns((current) => {
                    const next = new Set(current);
                    const key = `${snapshot.id}/${item.key}`;
                    if (!next.delete(key)) next.add(key);
                    return next;
                  })} />
                );
                const { entry, index } = item;
                if (entry.kind === 'permission') return (
                  <ConversationPermissionCard key={entry.requestId} entry={entry} agent={snapshot.agent} name={name}
                    disabled={connection !== 'open' || snapshot.status !== 'working'}
                    onAnswer={(decision) => answerPermission(entry.requestId, decision)} />
                );
                if (entry.kind === 'question') return (
                  <ConversationQuestionCard key={entry.requestId} entry={entry} agent={snapshot.agent} name={name}
                    disabled={connection !== 'open' || snapshot.status !== 'working'}
                    onAnswer={(decision, content) => answerQuestion(entry.requestId, decision, content)} />
                );
                if (entry.kind === 'sign-in') return (
                  <ConversationSignInCard key={entry.requestId} entry={entry} agent={snapshot.agent} name={name}
                    disabled={connection !== 'open' || snapshot.status === 'ended'}
                    onAnswer={(decision) => answerSignIn(entry.requestId, decision)} />
                );
                if (entry.kind === 'notice') return <p key={index} className={`break-words text-sm text-muted-foreground ${isNew(index) ? 'motion-safe:animate-rise' : ''}`}>{entry.text}</p>;
                return (
                  <article key={index} aria-label={entry.kind === 'user' ? 'You' : name}
                    className={`${entry.kind === 'user' ? 'rounded-card rounded-br-sm bg-primary/[0.07] px-3 py-2 ring-1 ring-primary/10 dark:bg-primary/[0.14] dark:ring-primary/20' : 'px-1'} ${isNew(index) ? 'motion-safe:animate-rise' : ''}`}>
                    {entry.kind === 'user'
                      ? <p className="mb-1 text-xs font-semibold">You</p>
                      : <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold">{snapshot && <HarnessIcon harness={snapshot.agent} className="size-3.5 shrink-0" />}{name}</p>}
                    {entry.kind === 'agent'
                      ? <ChatMarkdown content={entry.text} onCard renderAfterParagraph={renderPrCards} />
                      : <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{entry.text}</p>}
                  </article>
                );
              })}
              {ended && (
                <div className="space-y-2">
                  <p role="status" className="text-sm text-muted-foreground">This conversation ended.</p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" disabled={connection !== 'open' || pending} onClick={chooseAgain}>New conversation</Button>
                    {snapshot?.resume && (
                      <Button type="button" size="icon-sm" variant="outline" aria-label="Resume in terminal" title="Resume in terminal"
                        onClick={() => launchTerminal.mutate({ workspaceId: workspace.branchName, assistant: snapshot.agent, sessionId: snapshot.resume!.sessionId })}>
                        <Terminal className="size-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {connection === 'open' && snapshot?.status === 'starting' && <p role="status" className="text-sm text-muted-foreground">Starting {name}…</p>}
              {connection === 'open' && snapshot?.status === 'working' && (waitingForAnswer
                ? <p id={workingStatusId} role="status" className="text-xs text-muted-foreground">{name} is waiting for your answer above.</p>
                : <AgentWorking id={workingStatusId} agent={snapshot.agent} name={name} since={workingSince ?? Date.now()}
                    detail=". Write your next message now: Queue sends it after this turn. Press Stop to interrupt." />)}
              {recoverableDrafts}
              {(!snapshot || ended) && earlierMessages}
              {snapshot && ended && (
                <QueuedMessages queue={queue} paused={false} hold={null} working={false} ended
                  disabled={pending || connection !== 'open'} act={(body, after) => void act(body, after)} keep={keepQueued} />
              )}
              {connection === 'open' && snapshot?.status === 'stopping' && <p role="status" className="text-xs text-muted-foreground">Stopping {name}…</p>}
            </div>
          </div>
          {snapshot && !ended && (
            <form className="shrink-0 px-4 pb-4" onSubmit={send} aria-label="Send a message">
              <div className="mx-auto max-w-[72ch]">
                {earlierMessages.length > 0 && <div className="mb-1 max-h-36 overflow-auto">{earlierMessages}</div>}
                <LimitNotice limits={snapshot.limits} agentName={name} />
                <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2">
                  <p className="text-xs text-muted-foreground">
                    <MemoryLine used={snapshot.memoryTokens} size={snapshot.memorySize ?? null}
                      limits={snapshot.limits} limitsReported={snapshot.limitsReported ?? false} agentName={name} />
                    {compactCommand && (
                      <IconButton type="button" className="ml-1 align-middle" icon={<Shrink className="size-3" aria-hidden />}
                        label={`Free up memory (${compactCommand.invocation})`}
                        disabled={!canSend || pending || snapshot.status !== 'ready' || queue.length > 0}
                        onClick={() => void act({ action: 'send', text: compactCommand.invocation })} />
                    )}
                    {snapshot.modeName && !snapshot.mode && (
                      <> · <span title="The agent decides which steps need your OK.">{snapshot.modeName}</span></>
                    )}
                  </p>
                  <McpServers name={name} commands={snapshot.commands} problems={snapshot.mcpProblems}
                    canRun={canSend && !pending && snapshot.status === 'ready' && queue.length === 0}
                    busyReason={snapshot.status === 'working' ? `Wait until ${name} finishes.` : undefined}
                    onRun={(text) => {
                      // Like Send: the answer shows at the bottom, even if the person had scrolled up.
                      follow.current = true;
                      void act({ action: 'send', text });
                    }} />
                  <CommandList commands={snapshot.commands} />
                </div>
                {!archived && !waitingForAnswer && openPr && (
                  <PullRequestSuggestions
                    workspaceId={workspace.branchName}
                    pr={openPr}
                    active={active}
                    disabled={!(canSend || canQueue) || pending}
                    askedIds={askedChipIds}
                    askedTexts={askedChipTexts}
                    onAsk={askSuggestion}
                  />
                )}
                <div className="rounded-card border border-border bg-background px-2 py-1">
                  <Composer ref={composer} value={draft} onChange={editDraft}
                    data-conversation-composer="" aria-label="Message" placeholder={`Write to ${name}`}
                    aria-describedby={connection === 'open' && snapshot?.status === 'working' ? workingStatusId : undefined}
                    rows={2} className="min-h-12 resize-none border-0 px-2 py-1.5 focus-visible:ring-2 focus-visible:ring-ring"
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                      event.preventDefault();
                      if (!(canSend || canQueue) || pending || !draft.trim()) return;
                      event.currentTarget.form?.requestSubmit();
                    }} />
                  <div className="flex flex-wrap items-center justify-end gap-2 pb-1">
                    <div className="mr-auto flex min-w-0 max-w-full flex-wrap items-center gap-0.5">
                      {snapshot.model && (
                        <Select value={snapshot.model.current} disabled={!canSend || pending} onValueChange={(value) => {
                          if (value !== null) void act({ action: 'model', value });
                        }}>
                          <SelectTrigger aria-label="Model" variant="ghost" size="sm" className="max-w-full min-w-0 text-xs sm:text-xs">
                            <SelectValue>{snapshot.model.options.find((item) => item.value === snapshot.model?.current)?.label ?? snapshot.model.current}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup side="top" alignItemWithTrigger={false}>
                            {snapshot.model.options.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                          </SelectPopup>
                        </Select>
                      )}
                      {snapshot.effort && (
                        <Select value={snapshot.effort.current} disabled={!canSend || pending} onValueChange={(value) => {
                          if (value !== null) void act({ action: 'effort', value });
                        }}>
                          <SelectTrigger aria-label={`Effort for ${name}`} title="Effort: more thinking is slower and uses more of your limit"
                            variant="ghost" size="sm" className="min-w-0 text-xs text-muted-foreground sm:text-xs">
                            <SelectValue>{snapshot.effort.options.find((item) => item.value === snapshot.effort?.current)?.label ?? snapshot.effort.current}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup side="top" alignItemWithTrigger={false}>
                            {snapshot.effort.options.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                          </SelectPopup>
                        </Select>
                      )}
                      {snapshot.mode && (
                        <Select value={snapshot.mode.current} disabled={!canSend || pending} onValueChange={(value) => {
                          if (value !== null) void act({ action: 'mode', value });
                        }}>
                          <SelectTrigger aria-label={`What ${name} may do without asking`} title="Mode: what the agent may do without asking you"
                            variant="ghost" size="sm"
                            className={`min-w-0 text-xs sm:text-xs ${FULL_ACCESS_MODES.has(snapshot.mode.current) ? 'text-destructive' : 'text-muted-foreground'}`}>
                            <SelectValue>{snapshot.mode.options.find((item) => item.value === snapshot.mode?.current)?.label ?? snapshot.mode.current}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup side="top" alignItemWithTrigger={false}>
                            {snapshot.mode.options.map(({ value, label }) => (
                              <SelectItem key={value} value={value}>
                                {FULL_ACCESS_MODES.has(value)
                                  ? <span className="flex flex-col"><span>{label}</span><span className="text-xs text-destructive">Runs commands and changes files without asking</span></span>
                                  : label}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      )}
                    </div>
                    {snapshot.status === 'working' || snapshot.status === 'stopping' ? (
                      <>
                        <Button type="button" size="sm" variant="outline" disabled={!canStop || pending} onClick={() => void act({ action: 'stop', turnId: snapshot.turnId })}>Stop</Button>
                        <Button type="submit" size="sm" title={`Sends after this turn${queue.length ? ' and the messages before it' : ''}`}
                          disabled={!canQueue || pending || !draft.trim()}>Queue</Button>
                      </>
                    ) : <Button type="submit" size="sm" disabled={!canSend || pending || !draft.trim()}>Send</Button>}
                  </div>
                </div>
                <QueuedMessages queue={queue} paused={snapshot.queuePaused ?? false} hold={snapshot.queueHold ?? null}
                  working={turnRunning} ended={false} disabled={pending || connection !== 'open'}
                  act={(body, after) => void act(body, after)} keep={keepQueued} />
              </div>
            </form>
          )}
        </>
      )}
      {connection === 'offline' && <p role="status" className="shrink-0 px-4 pb-2 text-xs text-muted-foreground">Conversation disconnected. Reconnecting…</p>}
      {(!saved || !legacy.saved) && <p role="alert" className="px-4 pb-2 text-xs text-destructive">The app could not save this draft for restart.</p>}
      {error && <p role="alert" className="shrink-0 break-words px-4 pb-2 text-xs text-destructive">{error}</p>}
    </section>
  );
}

/** How full this conversation's memory is: a share of the context window when the agent reports one, else tokens. */
/**
 * The conversation's memory, with the details on hover and keyboard focus: the token counts and,
 * on their own lines, the account's usage limits (or that the agent does not report them).
 */
/**
 * The account's limit, beside the message box only when it matters: close to it, or reached. It keeps its own minute
 * clock, so a reset time that has passed drops out on an idle screen without redrawing the conversation.
 */
function LimitNotice({ limits, agentName }: { limits: ConversationLimits | null | undefined; agentName: string }) {
  const now = useClockTick();
  const limit = limitNotice(limits, agentName, now);
  if (!limit) return null;
  return (
    <p role="status" data-limit-notice={limit.reached ? 'reached' : 'near'}
      className={`mb-1 flex items-center gap-1.5 text-xs ${limit.reached ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>
      <Gauge className="size-3.5 shrink-0" aria-hidden />{limit.text}
    </p>
  );
}

function MemoryLine({ used, size, limits: reportedLimits, limitsReported, agentName }: {
  used: number | null; size: number | null; limits: ConversationLimits | null | undefined; limitsReported: boolean; agentName: string;
}) {
  const now = useClockTick();
  const limits = limitDetails(reportedLimits, limitsReported, agentName, now);
  const counts = used !== null && size ? `${used.toLocaleString()} of ${size.toLocaleString()} tokens used` : null;
  const share = used !== null && size ? (used / size) * 100 : null;
  const label = used === null ? 'Memory · Unknown'
    : share === null ? `Memory · ${used.toLocaleString()} tokens`
      : `Memory · ${used > 0 && share < 1 ? '<1' : Math.min(100, Math.round(share))}%`;
  const details = [...(counts ? [counts] : []), ...limits];
  if (!details.length) return <span>{label}</span>;
  // Screen readers hear the details with the share.
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} data-memory-share="" className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />}>
        {label}<span className="sr-only"> ({details.join('; ')})</span>
      </TooltipTrigger>
      <TooltipPopup>{details.map((line) => <span key={line} className="block">{line}</span>)}</TooltipPopup>
    </Tooltip>
  );
}
