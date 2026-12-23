import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ClipboardEvent, type FormEvent } from 'react';
import { ArrowDown, ArrowRight, ArrowUp, BookOpen, Clock, Columns2, Ellipsis, ListOrdered, MessagesSquare, Square, Terminal } from 'lucide-react';

import { parseMentionTargets } from '../../../../src/agent/conversation-mentions.js';
import {
  agentAccess,
  FULL_ACCESS_MODES,
  isWaitingForPerson,
  joinFiles,
  MAX_CHAT_FILES,
  type ConversationCommand,
  type ConversationFile,
  type ConversationModel,
  type ConversationQueued,
  type RoomAgentTalkMode,
  type RoomParticipantSnapshot,
  type RoomTurnMode,
} from '../../../../src/agent/conversation-types.js';
import { ChatMarkdown, type MarkdownDocumentLinks } from '../../components/ChatMarkdown.js';
import { DraftRecovery } from '../../components/DraftRecovery.js';
import {
  Button, Card, Composer, IconButton, Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuTrigger,
  Popover, PopoverPopup, PopoverTrigger, Select, SelectItem, SelectPopup, SelectTrigger, SelectValue,
  needsSurface,
} from '../../design/index.js';
import { useLaunchTerminal, useWorkspaceRepositories } from '../../lib/api/queries.js';
import { DRAFT_LENGTH_MESSAGE, isDraftRecovery, MAX_DRAFT_LENGTH, withoutDraft, workspaceDraftKeys } from '../../lib/draftStorage.js';
import { repoName } from '../../lib/status.js';
import type { Feature } from '../../types.js';
import { WhereAreWeNotices, WhereAreWeSummary } from '../progress/WhereAreWeStrip.js';
import { useWhereAreWe } from '../progress/useWhereAreWe.js';
import { ConversationActionError, postConversationAction } from './conversationAction.js';
import { toPromptText } from '../terminal/promptFill.js';
import { useOpenFileReference } from '../workspace-shell/useOpenFileReference.js';
import { AgentPills } from './AgentPills.js';
import { AgentSign } from './AgentSign.js';
import { agentLook, canChooseMode, chosenMode, modeLabel } from './agentLook.js';
import { MessageHandoffIcons, PendingHopsBar } from './AgentMessageHandoffs.js';
import { closeCodeWindow, invalidateReferenceIntent, isCodeWindowOpen, pullRequestRequests, reopenParkedCodeWindow, type PullRequestOpenRequest } from '../workspace-shell/openRequests.js';
import { isArchivedWorkspace } from '../../app/workspaceList.js';
import { browserPath, goToSteps, goToWorkspace, parseWorkspacePath, stepsReturnSection, stepsReturnToReview } from './chatRoute.js';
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
import { ModeOption } from './ModeOption.js';
import { ConversationQuestionCard, type QuestionAnswerContent, type QuestionAnswerResult } from './ConversationQuestionCard.js';
import { ConversationSignInCard } from './ConversationSignInCard.js';
import { AddAgentButton, EmptyRoomLauncher, HARNESS_DRAG_TYPE } from './AddAgent.js';
import type { JoinOptions } from './HarnessPopout.js';
import { McpServers } from './McpServers.js';
import { MemoryLimitsPopover } from './MemoryLimitsPopover.js';
import { SubagentHelpersBar, SubagentTraceDialog } from './SubagentHelpersBar.js';
import { documentFileUrl } from '../board/boardActions.js';
import { AttachButton, AttachedFiles, MadeFiles, MessageFiles } from './MessageFiles.js';
import { droppedFiles, FILE_COUNT_MESSAGE, madeFiles, pastedFiles, useFileUploads } from './chatFiles.js';
import { changeConversationDraft, conversationDraftState, hasDraft, moveConversationDraft, restartConversationDraft, subscribeToDrafts, updateConversationDrafts } from './conversationDrafts.js';
import { useLocation, useNavigate } from 'react-router-dom';
import { conversationPath, useConversationView } from './useConversationView.js';
import { conversationAvailability } from './conversationViewState.js';
import { conversationTitle, messageTopic } from '../../../../src/agent/conversation-summary.js';
import { useConversationAgents } from './useConversationAgents.js';
import { resumeCandidate } from './chatLimits.js';
import { LimitResume } from './LimitResume.js';
import { QueuedMessages } from './QueuedMessages.js';
import { currentStep, groupWork, stepLabel, turnWork, type TurnWork } from './chatWork.js';
import { StepsButton, StepsLine } from './StepsLine.js';
import { useNewestFirst } from './useNewestFirst.js';
import { AgentWorking } from './AgentWorking.js';

const NO_FILES: ConversationFile[] = [];
const sameFiles = (a: readonly ConversationFile[], b: readonly ConversationFile[]) =>
  a.length === b.length && a.every((file, index) => file.id === b[index]?.id);

function CommandList({ commands }: { commands: ConversationCommand[] | null }) {
  const groups = [
    { kind: 'workspace', label: 'Workspace skills' },
    { kind: 'command', label: 'Agent commands' },
    { kind: 'plugin', label: 'Plugins' },
  ] as const;
  return (
    <Popover>
      <PopoverTrigger render={<IconButton type="button" size="sm" label="Skills and commands" icon={<BookOpen className="size-4" aria-hidden="true" />} className="shrink-0" />} />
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
  const [stopPending, setStopPending] = useState(false);
  const [configPendingIds, setConfigPendingIds] = useState<Set<string>>(() => new Set());
  const configPendingRef = useRef<Set<string>>(new Set());
  const [switchPending, setSwitchPending] = useState(false);
  const switchPendingRef = useRef(false);
  const request = useRef(false);
  const [error, setError] = useState('');
  const messages = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLElement>(null);
  const follow = useRef(true);
  const lastTop = useRef(0);
  const showNewest = useCallback((box: HTMLElement) => {
    box.scrollTop = box.scrollHeight;
    lastTop.current = box.scrollTop;
  }, []);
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
  const queuedRequest = useRef<{
    conversationId: string | null;
    text: string;
    files: ConversationFile[];
    id: string;
    targetParticipantIds?: string[];
    turnMode?: RoomTurnMode;
  } | null>(null);
  // When each turn began here, for the working clock. A turn already running when the page opened counts from then.
  const turnStarts = useRef(new Map<string, number>());
  function turnStarted(turnId: string | undefined): number {
    if (!turnId) return Date.now();
    let start = turnStarts.current.get(turnId);
    if (start === undefined) turnStarts.current.set(turnId, start = Date.now());
    return start;
  }
  // What each agent had shown when its turn was first seen here: unchanged means it has shown nothing since.
  const shownAtStart = useRef(new Map<string, string>());
  function silentSinceStart(turnId: string | undefined, participantId?: string): boolean {
    if (!turnId || !snapshot) return false;
    const meta = snapshot.room?.entryMeta;
    const own = snapshot.entries.filter((entry, index) => entry.kind !== 'user' && (!participantId || !meta || meta[index]?.participantId === participantId));
    const shown = `${own.length}:${JSON.stringify(own.at(-1) ?? null).length}`;
    const start = shownAtStart.current.get(turnId);
    if (start === undefined) shownAtStart.current.set(turnId, shown);
    return start === undefined || start === shown;
  }
  // Entries that arrive while the conversation is open rise into place; the ones it opened with do not.
  const arrived = useRef<{ id: string; from: number } | null>(null);
  if (snapshot && arrived.current?.id !== snapshot.id) arrived.current = { id: snapshot.id, from: snapshot.entries.length };
  const isNew = (index: number) => arrived.current !== null && index >= arrived.current.from;
  const [openHelpers, setOpenHelpers] = useState<ReadonlySet<string>>(() => new Set());
  const snapshotId = snapshot?.id ?? null;
  const [openSubagentState, setOpenSubagentState] = useState<{ id: string | null; sessionId: string | null }>({ id: null, sessionId: null });
  const [launcherState, setLauncherState] = useState<{ id: string | null; agentId: string | null }>({ id: null, agentId: null });
  const [targetAllState, setTargetAllState] = useState<{ id: string | null; enabled: boolean }>({ id: null, enabled: false });
  const [intendedFocus, setIntendedFocus] = useState<{ id: string | null; participantId: string | null }>({ id: null, participantId: null });
  const [dropHover, setDropHover] = useState(false);
  const room = snapshot?.room;
  const participants: RoomParticipantSnapshot[] = room?.participants ?? (snapshot ? [{
    id: snapshot.id,
    alias: snapshot.agentName ?? snapshot.agent ?? '',
    agent: snapshot.agent,
    agentName: snapshot.agentName,
    status: snapshot.status,
    role: 'ordinary',
    contextScope: 'all',
    model: snapshot.model,
    effort: snapshot.effort,
    mode: snapshot.mode,
    modeName: snapshot.modeName,
    turnId: snapshot.turnId,
    memoryTokens: snapshot.memoryTokens,
    memorySize: snapshot.memorySize,
    limits: snapshot.limits,
    limitsReported: snapshot.limitsReported,
    commands: snapshot.commands,
    mcpProblems: snapshot.mcpProblems,
    resume: snapshot.resume,
  }] : []);
  const openLauncherAgentId = launcherState.id === snapshotId ? launcherState.agentId : null;
  const setOpenLauncherAgentId = (agentId: string | null) => setLauncherState({ id: snapshotId, agentId });
  const targetAll = targetAllState.id === snapshotId && participants.length > 1 && targetAllState.enabled;
  const setTargetAll = (next: boolean | ((current: boolean) => boolean)) => {
    setTargetAllState((current) => {
      const currentEnabled = current.id === snapshotId && participants.length > 1 && current.enabled;
      const enabled = typeof next === 'function' ? next(currentEnabled) : next;
      return { id: snapshotId, enabled };
    });
  };
  const leftParticipants = room?.leftParticipants ?? [];
  const leftIds = new Set(leftParticipants.map((left) => left.id));
  const pendingFocusId = intendedFocus.id === snapshotId
    && intendedFocus.participantId !== null
    && intendedFocus.participantId !== room?.focusedParticipantId
    && participants.some((p) => p.id === intendedFocus.participantId)
    ? intendedFocus.participantId
    : null;
  const focusedParticipantId = pendingFocusId ?? room?.focusedParticipantId ?? participants[0]?.id ?? null;
  const focusedParticipant = participants.find((p) => p.id === focusedParticipantId) ?? participants[0];
  const activeLiveParticipants = participants.filter((p) => p.status !== 'ended');
  const turnOrderIds = room?.turnOrder ?? [];
  const turnOrderRank = new Map(turnOrderIds.map((id, idx) => [id, idx]));
  const orderedParticipants = [...participants].sort((a, b) =>
    (turnOrderRank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (turnOrderRank.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  const orderedLiveParticipants = orderedParticipants.filter((p) => p.status !== 'ended');
  const turnSequence = room?.turnSequence ?? null;
  const activeSeqParticipant = turnSequence?.activeParticipantId
    ? participants.find((p) => p.id === turnSequence.activeParticipantId) ?? null
    : null;
  const remainingSeqParticipants = (turnSequence?.remainingParticipantIds ?? [])
    .map((id) => participants.find((p) => p.id === id))
    .filter((p): p is RoomParticipantSnapshot => Boolean(p && p.status !== 'ended'));
  const hasLiveParticipant = activeLiveParticipants.length > 0;
  const firstLiveParticipant = activeLiveParticipants[0];
  const roomEnded = room ? (participants.length > 0 && !hasLiveParticipant) : ended;
  const workingParticipants = participants.filter((p) =>
    p.status === 'working' || p.status === 'stopping' || p.status === 'changing-model');
  const sequenceShutdownTarget = turnSequence && activeSeqParticipant && turnSequence.activeTurnId
    && (
      activeSeqParticipant.status === 'stopping'
      || activeSeqParticipant.status === 'ended'
      || activeSeqParticipant.turnId !== turnSequence.activeTurnId
    )
    ? activeSeqParticipant
    : null;
  const fallbackWorkingTarget = workingParticipants.find((p) => p.status === 'working' || p.status === 'stopping') ?? null;
  const stopTarget: { participant: RoomParticipantSnapshot; turnId: string | undefined; canStop: boolean } | null =
    sequenceShutdownTarget
      ? {
        participant: sequenceShutdownTarget,
        turnId: turnSequence!.activeTurnId!,
        canStop: true,
      }
      : focusedParticipant && (focusedParticipant.status === 'working' || focusedParticipant.status === 'stopping')
        ? {
          participant: focusedParticipant,
          turnId: focusedParticipant.turnId ?? snapshot?.turnId,
          canStop: focusedParticipant.status === 'working' || Boolean(turnSequence),
        }
        : activeSeqParticipant && (activeSeqParticipant.status === 'working' || activeSeqParticipant.status === 'stopping')
          ? {
            participant: activeSeqParticipant,
            turnId: activeSeqParticipant.turnId ?? turnSequence?.activeTurnId ?? snapshot?.turnId,
            canStop: true,
          }
          : fallbackWorkingTarget
            ? {
              participant: fallbackWorkingTarget,
              turnId: fallbackWorkingTarget.turnId ?? snapshot?.turnId,
              canStop: fallbackWorkingTarget.status === 'working' || Boolean(turnSequence),
            }
            : null;
  const roomTurnRunning = workingParticipants.length > 0 || turnRunning;
  const roomCanStop = connection === 'open' && !stopPending && (stopTarget ? stopTarget.canStop : canStop);
  const participantCount = participants.length;
  const roomFocusedId = room?.focusedParticipantId ?? null;
  const hasIntendedParticipant = intendedFocus.participantId !== null
    && participants.some((p) => p.id === intendedFocus.participantId);
  useEffect(() => {
    if (queuedRequest.current && queuedRequest.current.conversationId !== snapshotId) {
      queuedRequest.current = null;
    }
  }, [snapshotId]);
  useEffect(() => {
    if (intendedFocus.participantId !== null && (
      intendedFocus.id !== snapshotId
      || roomFocusedId === intendedFocus.participantId
      || !hasIntendedParticipant
    )) {
      setIntendedFocus({ id: snapshotId, participantId: null });
    }
  }, [snapshotId, intendedFocus, roomFocusedId, hasIntendedParticipant]);
  useEffect(() => {
    if (targetAllState.enabled && (targetAllState.id !== snapshotId || participantCount < 2)) {
      setTargetAllState({ id: snapshotId, enabled: false });
    }
  }, [snapshotId, targetAllState, participantCount]);
  const agentTalkMode: RoomAgentTalkMode = room?.agentTalkMode ?? 'auto';
  const turnMode: RoomTurnMode = room?.turnMode ?? 'turns';
  const activeExchange = room?.activeExchange ?? null;
  const pendingHops = room?.pendingHops ?? [];
  const distinctAuthorHarnesses = new Set<string>();
  const distinctParticipantIds = new Set<string>();
  for (const m of room?.entryMeta ?? []) {
    if (m.authorHarness) distinctAuthorHarnesses.add(m.authorHarness);
    if (m.participantId) distinctParticipantIds.add(m.participantId);
  }
  const isMultiAgentChat = participants.length > 1 || distinctAuthorHarnesses.size > 1 || distinctParticipantIds.size > 1;
  const activelyWorkingParticipants = participants.filter((p) => p.status === 'working');
  const allSubagents = snapshot?.subagents ?? [];
  const helpersByAnchor = new Map<number, typeof allSubagents>();
  const lastEntryIndex = Math.max(0, (snapshot?.entries.length ?? 0) - 1);
  for (const helper of allSubagents) {
    const anchor = Math.min(Math.max(0, helper.anchorEntryIndex), lastEntryIndex);
    const list = helpersByAnchor.get(anchor) ?? [];
    list.push(helper);
    helpersByAnchor.set(anchor, list);
  }
  const openSubagent = openSubagentState.id === snapshotId && openSubagentState.sessionId
    ? allSubagents.find((sub) => sub.sessionId === openSubagentState.sessionId) ?? null
    : null;
  const isEmptyParticipants = Boolean(room && participants.length === 0);
  const choosing = picker?.previous === snapshot?.id && picker !== undefined;
  const selecting = (!snapshot && known) || choosing;
  const agents = useConversationAgents(path, active);
  const knownConfigByAgent: Record<string, { model?: ConversationModel | null; effort?: ConversationModel | null }> = {};
  for (const info of agents.data ?? []) {
    if (info.model || info.effort) {
      knownConfigByAgent[info.id] = { model: info.model ?? null, effort: info.effort ?? null };
    }
  }
  for (const participant of activeLiveParticipants) {
    if (participant.model !== null) {
      knownConfigByAgent[participant.agent] = {
        model: participant.model,
        effort: participant.effort,
      };
    } else if (participant.effort) {
      knownConfigByAgent[participant.agent] = {
        model: knownConfigByAgent[participant.agent]?.model ?? null,
        effort: participant.effort,
      };
    }
  }
  const repos = useWorkspaceRepositories(active ? workspace.branchName : null).data;
  const firstMessage = snapshot?.entries.find((entry) => entry.kind === 'user');
  const name = snapshot?.agentName ?? snapshot?.agent ?? '';
  const focusedLabel = focusedParticipant?.alias ?? name;
  const focusedReady = focusedParticipant ? focusedParticipant.status === 'ready' : snapshot?.status === 'ready';
  const focusedStatus = focusedParticipant?.status ?? snapshot?.status;
  // A past session that never loaded has nothing to continue from: a fresh agent would silently start over.
  const canContinue = Boolean(room && focusedParticipant
    && (!snapshot?.resume || snapshot.entries.some((entry) => entry.kind === 'user' || entry.kind === 'agent')));
  const focusedCommands = focusedParticipant ? (focusedParticipant.commands ?? null) : (snapshot?.commands ?? null);
  const focusedMcpProblems = focusedParticipant ? focusedParticipant.mcpProblems : snapshot?.mcpProblems;
  const title = snapshot ? conversationTitle(messageTopic(firstMessage), name, roomEnded) : 'Conversation';
  const draftInputId = useId();
  const draftHintId = useId();
  const agentDetailsId = useId();
  const workingStatusId = useId();
  // Seen working (even while it waits for an answer), the turn's clock starts now.
  const workingSince = snapshot?.status === 'working' ? turnStarted(snapshot.turnId) : undefined;
  const waitingForAnswer = snapshot?.entries.some(isWaitingForPerson);
  // An agent's steps in a turn are one line: while it works, the working line; after that, a line under its last words.
  const turns = useMemo(() => snapshot ? turnWork(snapshot.entries, snapshot.room?.entryMeta) : [], [snapshot]);
  const workingLinesFor = connection !== 'open' ? null
    : isMultiAgentChat && activelyWorkingParticipants.length > 0 ? new Set(activelyWorkingParticipants.map((p) => p.id))
      : snapshot?.status === 'working' ? 'everyone' : null;
  const isLive = (turn: TurnWork) => turn.latest && workingLinesFor !== null && (workingLinesFor === 'everyone' || workingLinesFor.has(turn.participantId ?? ''));
  const liveTurn = (participantId?: string) => turns.findLast((turn) => isLive(turn) && (participantId === undefined || turn.participantId === participantId));
  const runningStep = (turn: TurnWork | undefined) => turn && currentStep(turn.steps)?.step;
  const stepWords = (turn: TurnWork | undefined) => {
    const step = runningStep(turn);
    return step && stepLabel(step);
  };
  const here = parseWorkspacePath(location.pathname);
  const stepsOpen = here?.workspace === workspace.branchName && here.section === 'steps' && !isCodeWindowOpen(workspace.branchName);
  const openTurnKey = stepsOpen ? (turns.find((turn) => turn.key === new URLSearchParams(location.search).get('turn')) ?? turns.at(-1))?.key : undefined;
  function toggleSteps(turn: TurnWork): void {
    // A file still being located would open over the steps when it answers: this newer request wins.
    invalidateReferenceIntent();
    if (turn.key === openTurnKey) {
      goToWorkspace(navigate, workspace.branchName, stepsReturnSection(location.state));
      if (stepsReturnToReview(location.state)) reopenParkedCodeWindow(workspace.branchName);
      return;
    }
    // Review can lie over the steps: then what was there before them is still what to go back to.
    const onSteps = here?.workspace === workspace.branchName && here.section === 'steps';
    const reviewOpen = isCodeWindowOpen(workspace.branchName);
    if (reviewOpen) closeCodeWindow(workspace.branchName, null);
    goToSteps(navigate, workspace.branchName, turn.key,
      onSteps ? stepsReturnSection(location.state) : here?.workspace === workspace.branchName ? here.section : 'chat',
      onSteps ? stepsReturnToReview(location.state) : reviewOpen);
  }
  const stepsButton = (turn: TurnWork | undefined) => turn
    && <StepsButton count={turn.steps.length} open={turn.key === openTurnKey} onToggle={() => toggleSteps(turn)} />;
  const turnLines = (from: number, to = from) => turns
    .filter((turn) => turn.lastIndex >= from && turn.lastIndex <= to && !isLive(turn))
    .map((turn) => <StepsLine key={turn.key} turn={turn} name={isMultiAgentChat ? turn.agentLabel : undefined} open={turn.key === openTurnKey} onToggle={() => toggleSteps(turn)} />);
  const draftKey = !selecting && snapshot && !roomEnded ? snapshot.id : 'unassigned';
  const draftAgentId = draftKey === 'unassigned' ? undefined : snapshot?.agent;
  const draftRecipient = draftAgentId ? name : undefined;
  const draft = drafts[draftKey]?.text ?? '';
  const draftFiles = drafts[draftKey]?.files ?? NO_FILES;
  const draftAgent = { agentId: draftAgentId, recipient: draftRecipient };
  const { uploads, add: uploadFiles } = useFileUploads(workspace.branchName, (key, file) => {
    // The person may have moved on meanwhile: the file stays with the message it was added to.
    updateConversationDrafts(workspaceKey, (current) => changeConversationDraft(current, key,
      current[key] ? { agentId: current[key].agentId, recipient: current[key].recipient } : key === draftKey ? draftAgent : {},
      { files: joinFiles(current[key]?.files, [file]) }));
  }, setError);
  const draftUploads = uploads.filter((upload) => upload.draftKey === draftKey);
  const hasMessage = Boolean(draft.trim() || draftFiles.length) && draftUploads.length === 0;
  /** An agent can be started, but not at this moment. */
  const startsLater = pending || draftUploads.length > 0 || connection !== 'open';
  const canAttach = known && !archived && connection === 'open' && (selecting || (snapshot !== null && !roomEnded));
  const parsedDraftMentions = participants.length > 0
    ? parseMentionTargets(draft, orderedParticipants)
    : { explicitAll: false, participantIds: [] as string[] };
  const resolvedDraftTargets: RoomParticipantSnapshot[] = targetAll || parsedDraftMentions.explicitAll
    ? activeLiveParticipants
    : parsedDraftMentions.participantIds.length > 0
      ? parsedDraftMentions.participantIds
        .map((id) => participants.find((p) => p.id === id))
        .filter((p): p is RoomParticipantSnapshot => Boolean(p))
      : focusedParticipant && focusedParticipant.status !== 'ended'
        ? [focusedParticipant]
        : [];
  const focusedConfigPending = Boolean(focusedParticipant && configPendingIds.has(focusedParticipant.id));
  const reservedSeqIds = new Set(turnSequence?.remainingParticipantIds ?? []);
  const targetsAllReady = resolvedDraftTargets.length > 0
    && resolvedDraftTargets.every((p) => p.status === 'ready' && !configPendingIds.has(p.id) && !reservedSeqIds.has(p.id));
  const targetsAnyWorking = resolvedDraftTargets.some((p) =>
    p.status === 'working' || p.status === 'stopping' || p.status === 'changing-model' || configPendingIds.has(p.id) || reservedSeqIds.has(p.id));
  const targetsAnyEnded = resolvedDraftTargets.some((p) => p.status === 'ended');
  const roomCanSend = connection === 'open' && !roomEnded && (room ? targetsAllReady : canSend);
  // While a targeted agent works, a message waits in the queue and goes after the turn.
  const canQueue = connection === 'open' && !roomEnded && queue.length < 10 && (
    room ? (!targetsAllReady && !targetsAnyEnded && (targetsAnyWorking || (targetAll && roomTurnRunning))) : turnRunning
  );
  const pickerSession = selecting ? `${workspaceKey}:${snapshot?.id ?? 'none'}` : null;
  const [waitingQuestionSession, setWaitingQuestionSession] = useState<string | null>(null);
  const drafted = Boolean(draft || draftFiles.length || draftUploads.length);
  if (pickerSession && (drafted || incomingDraft) && waitingQuestionSession !== pickerSession) {
    setWaitingQuestionSession(pickerSession);
  } else if (waitingQuestionSession !== null && (!pickerSession || (!active && !drafted && !incomingDraft))) {
    setWaitingQuestionSession(null);
  }
  const showWaitingQuestion = Boolean(drafted || incomingDraft || (pickerSession && waitingQuestionSession === pickerSession));

  const fillPrompt = (text: string) => {
    const data = toPromptText(text);
    if (!data || connection !== 'open' || !snapshot || roomEnded || selecting) return false;
    let tooLong = false;
    updateConversationDrafts(workspaceKey, (current) => {
      const previous = current[draftKey]?.text;
      const nextText = previous ? `${previous}\n\n${data}` : data;
      if (nextText.length > MAX_DRAFT_LENGTH) {
        tooLong = true;
        return current;
      }
      return changeConversationDraft(current, draftKey, { agentId: draftAgentId, recipient: draftRecipient }, { text: nextText });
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
    fillUnavailableNotice: known && (!snapshot || roomEnded || selecting)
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

  // Files and pictures in a reply: the agent names them by path, from the workspace folder.
  const fileLinks = useMemo<MarkdownDocumentLinks>(() => ({
    workspaceRoot: workspace.workspacePath,
    resolveReferences: true,
    fileUrl: (file) => documentFileUrl(workspace.branchName, file),
    onOpenFile: (file, line) => { void openFile({ path: file, line }); },
  }), [workspace.workspacePath, workspace.branchName, openFile]);
  const chatItems = useMemo(() => groupWork(snapshot?.entries ?? []), [snapshot?.entries]);
  const drawFrom = useNewestFirst(messages, snapshot?.id ?? null, chatItems.length, active);
  const filesMade = useMemo(() => madeFiles(snapshot?.entries ?? [], workspace.workspacePath), [snapshot?.entries, workspace.workspacePath]);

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
  function keepQueued(item: ConversationQueued, again: boolean): 'saved' | 'unsaved' | 'refused' {
    if (again) return editDraft(draft) ? 'saved' : 'unsaved';
    const next = [draft, item.text].filter(Boolean).join('\n\n');
    if (next.length > MAX_DRAFT_LENGTH) {
      setError(DRAFT_LENGTH_MESSAGE);
      return 'refused';
    }
    const files = joinFiles(draftFiles, item.files);
    if (files.length + draftUploads.length > MAX_CHAT_FILES) {
      setError(FILE_COUNT_MESSAGE);
      return 'refused';
    }
    return editDraft(next, files) ? 'saved' : 'unsaved';
  }

  /** False when the text is too long or could not be saved. */
  function editDraft(text: string, files?: ConversationFile[]): boolean {
    if (text.length > MAX_DRAFT_LENGTH) {
      setError(DRAFT_LENGTH_MESSAGE);
      return false;
    }
    if (error === DRAFT_LENGTH_MESSAGE) setError('');
    return updateConversationDrafts(workspaceKey, (current) =>
      changeConversationDraft(current, draftKey, draftAgent, { text, ...(files ? { files } : {}) }));
  }

  function attach(files: File[]) {
    if (!files.length || !canAttach) return;
    if (selecting && pending) {
      // The question is moving to the new conversation; a file added now would stay behind.
      setError('Attach the file again when the agent has started.');
      return;
    }
    setError('');
    uploadFiles(files, draftKey, draftFiles.length);
    composer.current?.focus({ preventScroll: true });
  }

  function pasteFiles(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = pastedFiles(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    attach(files);
  }

  function detach(file: ConversationFile) {
    updateConversationDrafts(workspaceKey, (current) => changeConversationDraft(current, draftKey, draftAgent,
      { files: (current[draftKey]?.files ?? []).filter(({ id }) => id !== file.id) }));
    composer.current?.focus({ preventScroll: true });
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
      return changeConversationDraft(current, draftKey, { agentId: draftAgentId, recipient: draftRecipient }, { text });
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
    if (active && messages.current && follow.current) showNewest(messages.current);
  }, [active, snapshot, showNewest]);

  // The list shrinks when the message box grows (a queued message, its editor, Send now's question): keep the
  // newest line in view if it was. Content that grows inside the list, like an opened run of work, does not move it.
  useEffect(() => {
    const box = messages.current;
    if (!active || selecting || !box || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (follow.current) showNewest(box);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [active, selecting, showNewest]);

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

  function postAction(body: Record<string, unknown>) {
    return postConversationAction(path, snapshot?.id ?? null, body);
  }

  /** With `letEditId`, that agent also stops asking: a change of its permission like any other, so it takes its turn. */
  async function answerPermission(requestId: string, decision: 'allow' | 'deny', letEditId?: string): Promise<boolean> {
    if (letEditId && !startConfigChange(letEditId)) return false;
    setError('');
    try {
      await postAction({ action: 'permission', requestId, decision, ...(letEditId ? { letEdit: true } : {}) });
      composer.current?.focus({ preventScroll: true });
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The app could not reach the conversation.');
      return false;
    } finally {
      if (letEditId) endConfigChange(letEditId);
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

  async function act(body: Record<string, unknown>, after?: (result: Record<string, unknown> | null) => void): Promise<boolean> {
    if (request.current) return false;
    request.current = true;
    setPending(true);
    setError('');
    try {
      const result = await postAction(body);
      after?.(result);
      return true;
    } catch (reason) {
      // The stream keeps the latest state even if the request lost its connection.
      if (!(reason instanceof ConversationActionError && reason.reported)) {
        setError(reason instanceof Error ? reason.message : 'The app could not reach the conversation.');
      }
      return false;
    } finally {
      request.current = false;
      setPending(false);
    }
  }

  async function stopActiveTurn(participantId: string | undefined, turnId: string | undefined) {
    if (stopPending || connection !== 'open') return;
    setStopPending(true);
    setError('');
    try {
      await postAction({ action: 'stop', participantId, turnId });
    } catch (reason) {
      if (!(reason instanceof ConversationActionError && reason.reported)) {
        setError(reason instanceof Error ? reason.message : 'The app could not reach the conversation.');
      }
    } finally {
      setStopPending(false);
    }
  }

  /** One change of settings at a time per agent, so a later choice never arrives before an earlier one. */
  function startConfigChange(participantId: string): boolean {
    if (configPendingRef.current.has(participantId)) return false;
    configPendingRef.current.add(participantId);
    setConfigPendingIds(new Set(configPendingRef.current));
    return true;
  }

  function endConfigChange(participantId: string) {
    configPendingRef.current.delete(participantId);
    setConfigPendingIds(new Set(configPendingRef.current));
  }

  async function changeParticipantConfig(action: 'model' | 'effort' | 'mode', participantId: string, value: string): Promise<boolean> {
    if (connection !== 'open' || !startConfigChange(participantId)) return false;
    setError('');
    try {
      await postAction({ action, participantId, value });
      return true;
    } catch (reason) {
      if (!(reason instanceof ConversationActionError && reason.reported)) {
        setError(reason instanceof Error ? reason.message : 'The app could not reach the conversation.');
      }
      return false;
    } finally {
      endConfigChange(participantId);
    }
  }

  async function switchTurn(body: {
    participantId: string;
    expectedSequenceId: string;
    expectedActiveParticipantId: string | null;
    expectedActiveTurnId: string | null;
  }) {
    if (connection !== 'open' || switchPendingRef.current) return;
    switchPendingRef.current = true;
    setSwitchPending(true);
    setError('');
    try {
      await postAction({ action: 'switch-turn', ...body });
    } catch (reason) {
      if (!(reason instanceof ConversationActionError && reason.reported)) {
        setError(reason instanceof Error ? reason.message : 'The app could not reach the conversation.');
      }
    } finally {
      switchPendingRef.current = false;
      setSwitchPending(false);
    }
  }

  function focusParticipant(participantId: string) {
    if (connection !== 'open' || pending) return;
    setTargetAll(false);
    setIntendedFocus({ id: snapshotId, participantId });
    void act({ action: 'focus', participantId }).then((ok) => {
      if (!ok) {
        setIntendedFocus((current) =>
          current.id === snapshotId && current.participantId === participantId
            ? { id: snapshotId, participantId: null }
            : current);
      }
    });
  }

  function handleJoin(options: JoinOptions) {
    return act({ action: 'join', ...options }, (result) => {
      const joinedId = typeof result?.participantId === 'string' ? result.participantId : null;
      if (joinedId) {
        setTargetAll(false);
        setIntendedFocus({ id: snapshotId, participantId: joinedId });
      }
    });
  }

  function send(event: FormEvent) {
    event.preventDefault();
    const text = draft;
    const files = draftFiles;
    const parsed = participants.length > 0
      ? parseMentionTargets(text, orderedParticipants)
      : { explicitAll: false, participantIds: [] as string[] };
    const mentionTargetIds = parsed.explicitAll
      ? orderedLiveParticipants.map((p) => p.id)
      : parsed.participantIds;
    const computedTargets: { targetParticipantIds?: string[]; turnMode?: RoomTurnMode } = targetAll && orderedLiveParticipants.length > 0
      ? {
        targetParticipantIds: orderedLiveParticipants.map((p) => p.id),
        ...(orderedLiveParticipants.length > 1 ? { turnMode } : {}),
      }
      : mentionTargetIds.length > 0
        ? {
          targetParticipantIds: mentionTargetIds,
          ...(mentionTargetIds.length > 1 ? { turnMode } : {}),
        }
        : room && focusedParticipantId && activeLiveParticipants.some((p) => p.id === focusedParticipantId)
          ? { targetParticipantIds: [focusedParticipantId] }
          : {};
    // A queued request whose answer was lost is retried as itself in the same conversation, even once the
    // turn ended, so the server can tell it already has it and it is never sent a second time.
    const retryQueued = queuedRequest.current !== null
      && queuedRequest.current.conversationId === snapshotId
      && queuedRequest.current.text === text
      && sameFiles(queuedRequest.current.files, files)
      && connection === 'open'
      && !roomEnded;
    if (!pending && hasMessage && ((!roomCanSend && canQueue) || retryQueued)) {
      const sent = drafts[draftKey];
      // A retry of the same words in the same room keeps its ID and targets, so the queue never duplicates or drops routing.
      if (queuedRequest.current?.conversationId !== snapshotId || queuedRequest.current?.text !== text
        || !sameFiles(queuedRequest.current.files, files)) {
        queuedRequest.current = {
          conversationId: snapshotId,
          text,
          files,
          id: crypto.randomUUID(),
          ...(computedTargets.targetParticipantIds ? { targetParticipantIds: computedTargets.targetParticipantIds } : {}),
          ...(computedTargets.turnMode ? { turnMode: computedTargets.turnMode } : {}),
        };
      }
      const pendingQueue = queuedRequest.current;
      void act({
        action: 'queue',
        queuedId: pendingQueue.id,
        text,
        ...(files.length ? { files } : {}),
        ...(pendingQueue.targetParticipantIds ? { targetParticipantIds: pendingQueue.targetParticipantIds } : {}),
        ...(pendingQueue.turnMode ? { turnMode: pendingQueue.turnMode } : {}),
      }, () => {
        if (queuedRequest.current?.id === pendingQueue.id) queuedRequest.current = null;
        updateConversationDrafts(workspaceKey, (current) => withoutDraft(current, draftKey, sent));
      });
      return;
    }
    if (!roomCanSend || pending || !hasMessage || isEmptyParticipants) return;
    const sent = drafts[draftKey];
    const target = focusedParticipant?.agent ?? snapshot?.agent;
    follow.current = true;
    void act({
      action: 'send',
      text,
      ...(files.length ? { files } : {}),
      ...computedTargets,
    }, () => {
      if (target) replyRef.current?.(target);
      updateConversationDrafts(workspaceKey, (current) => withoutDraft(current, draftKey, sent));
    });
  }

  function askSuggestion(id: PullRequestSuggestion['id'], text: string) {
    if (pending || !snapshot || roomEnded || isEmptyParticipants) return;
    const explicitTargetIds = targetAll && participants.length > 1
      ? orderedLiveParticipants.map((p) => p.id)
      : resolvedDraftTargets.length > 0
        ? resolvedDraftTargets.map((p) => p.id)
        : undefined;
    if (!roomCanSend && canQueue) {
      const queuedId = crypto.randomUUID();
      void act({
        action: 'queue',
        queuedId,
        text,
        ...(explicitTargetIds ? { targetParticipantIds: explicitTargetIds } : {}),
        ...(targetAll && participants.length > 1 ? { turnMode } : {}),
      }, () => {
        markChipAsked(id);
      });
      return;
    }
    if (!roomCanSend) return;
    const target = focusedParticipant?.agent ?? snapshot.agent;
    follow.current = true;
    void act({
      action: 'send',
      text,
      ...(explicitTargetIds ? { targetParticipantIds: explicitTargetIds } : {}),
      ...(targetAll && participants.length > 1 ? { turnMode } : {}),
    }, () => {
      if (target) replyRef.current?.(target);
      markChipAsked(id);
    });
  }

  function recover(source: string, id: string, text: string, files?: ConversationFile[]) {
    if ((draft ? draft.length + 2 : 0) + text.length > MAX_DRAFT_LENGTH) {
      setError(DRAFT_LENGTH_MESSAGE);
      return;
    }
    if (uploads.some((upload) => upload.draftKey === id)) {
      setError('A file is still being attached to that draft. Try again in a moment.');
      return;
    }
    if (joinFiles(draftFiles, files).length + draftUploads.length > MAX_CHAT_FILES) {
      setError(FILE_COUNT_MESSAGE);
      return;
    }
    if (source === workspaceKey) {
      updateConversationDrafts(workspaceKey, (current) => moveConversationDraft(current, id, draftKey, draftAgent));
      return;
    }
    const original = legacy.drafts[id];
    const persisted = updateConversationDrafts(workspaceKey, (current) => changeConversationDraft(current, draftKey, draftAgent,
      { text: current[draftKey]?.text ? `${current[draftKey].text}\n\n${text}` : text }));
    if (persisted) updateConversationDrafts(source, (current) => withoutDraft(current, id, original));
  }
  const recoverableDrafts = [
    ...Object.entries(drafts).filter(([id]) => !isDraftRecovery(id) && (id !== draftKey || roomEnded))
      .map(([id, value]) => ({ source: workspaceKey, id, ...value })),
    ...Object.entries(legacy.drafts).map(([id, value]) => ({ source: legacyKey, id, ...value })),
  ].map(({ source, id, text, files, recipient }) => (
    <details key={JSON.stringify([source, id])} className="rounded-card border border-border px-3 py-2 text-sm" open={roomEnded}>
      <summary>{recipient ? `Unsent draft for ${recipient}` : 'Unsent question'}{source === legacyKey ? ' (earlier workspace)' : ''}</summary>
      <p className="mt-2 whitespace-pre-wrap break-words">{text}</p>
      {files && <p className="mt-1 break-words text-xs text-muted-foreground">Attached: {files.map((file) => file.name).join(', ')}</p>}
      {snapshot && !roomEnded && !selecting && <Button type="button" size="sm" variant="outline" onClick={() => recover(source, id, text, files)}>Use in this conversation</Button>}
    </details>
  ));
  const earlierMessages = Object.entries(drafts).filter(([id]) => isDraftRecovery(id)).map(([id, earlier]) => (
    <DraftRecovery key={id} label="Your earlier unsent message" text={[earlier.text, earlier.files && `Attached: ${earlier.files.map((file) => file.name).join(', ')}`].filter(Boolean).join('\n')}
      restoreBlocked={hasDraft(drafts[draftKey]) || draftUploads.length ? 'Clear the message box to restore the earlier draft' : undefined}
      restore={() => updateConversationDrafts(workspaceKey, (current) =>
        current[draftKey] || current[id] !== earlier ? current
          : moveConversationDraft(current, id, draftKey, { agentId: draftAgentId, recipient: draftRecipient }))}
      discard={() => updateConversationDrafts(workspaceKey, (current) => withoutDraft(current, id, earlier))}
      copyError="Could not copy the message." />
  ));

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
          attach(files);
          if (folder && canAttach) setError('Folders cannot be attached. Drop the files in it instead.');
          return;
        }
        const dropped = event.dataTransfer.getData(HARNESS_DRAG_TYPE);
        if (!dropped || !agents.data?.some((agent) => agent.id === dropped && agent.installed)) return;
        event.preventDefault();
        setOpenLauncherAgentId(dropped);
      }}
      className={`flex h-full min-h-0 min-w-0 flex-col bg-card ${dropHover ? 'ring-2 ring-inset ring-primary' : ''}`}>
      {/* Two slim lines, so the messages keep the room: whose chat this is, and where the work stands. */}
      <header className="@container shrink-0 border-b border-border px-4 py-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" title={selecting ? undefined : title}>
            {selecting ? 'New conversation' : title}
          </h2>
          {snapshot && !selecting && participants.length > 0 && (
            <AgentPills
              className={participants.length > 1
                ? 'order-last w-full @min-[600px]:order-none @min-[600px]:w-auto @min-[600px]:max-w-2/3 @min-[600px]:justify-end'
                : 'max-w-2/3 justify-end'}
              participants={participants}
              focusedParticipantId={focusedParticipantId}
              reservedParticipantIds={reservedSeqIds}
              changingIds={configPendingIds}
              disabled={connection !== 'open' || pending}
              onFocus={(participantId) => focusParticipant(participantId)}
              onAct={(body) => {
                if (
                  (body.action === 'model' || body.action === 'effort' || body.action === 'mode')
                  && typeof body.participantId === 'string'
                  && typeof body.value === 'string'
                ) {
                  void changeParticipantConfig(body.action, body.participantId, body.value);
                  return;
                }
                void act(body);
              }}
              onCompact={(participantId, invocation) => {
                if (reservedSeqIds.has(participantId)) return;
                follow.current = true;
                void act({ action: 'send', text: invocation, targetParticipantIds: [participantId] });
              }}
              onReconnect={(participant) => void act({ action: 'join', agent: participant.agent, reconnectParticipantId: participant.id })}
              onRemove={(participantId) => void act({ action: 'remove', participantId })}
            />
          )}
          <div className="flex shrink-0 items-center gap-1.5">
            <Menu>
              <MenuTrigger render={<IconButton label="Conversation options" icon={<Ellipsis />} />} />
              <MenuPopup align="end">
                {snapshot && !selecting && !roomEnded && (
                  <MenuItem disabled={pending || (room ? !hasLiveParticipant || roomTurnRunning : !canSend)} onClick={chooseAgain}>
                    New conversation
                  </MenuItem>
                )}
                <MenuItem onClick={onTerminal}><Terminal className="size-4" /> Open terminal</MenuItem>
                <MenuSeparator />
                <MenuGroup>
                  <MenuGroupLabel>Works in</MenuGroupLabel>
                  <div data-testid="conversation-location" className="max-w-72 space-y-0.5 px-2 pb-1.5 text-xs break-words text-muted-foreground">
                    {repos?.length ? repos.map((repo) => (
                      <p key={repo.path} title={repo.path}>
                        {repo.name} · {repo.branch?.replace(/^refs\/heads\//, '') ?? 'Detached'} · {repo.editable ? 'worktree' : 'read-only checkout'}
                      </p>
                    )) : workspace.repos.map((repo) => <p key={repo}>{repoName(repo)}</p>)}
                    {!repos?.length && !workspace.repos.length && 'No repository'}
                  </div>
                </MenuGroup>
              </MenuPopup>
            </Menu>
          </div>
        </div>
        <div className="-mx-1.5">
          <WhereAreWeSummary strip={strip} />
        </div>
      </header>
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
                  placeholder="Your unsent question" rows={3} className="min-h-24" onPaste={pasteFiles} />
                <AttachedFiles workspaceId={workspace.branchName} files={draftFiles} uploads={draftUploads} onRemove={detach} />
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
                    className={`h-auto min-h-12 w-full justify-start gap-3 rounded-card px-3 py-2 text-left shadow-none ${installed ? 'aria-disabled:cursor-default aria-disabled:opacity-40' : 'disabled:opacity-100'}`}
                    disabled={!installed}
                    // Only for a moment, as when the connection drops: `disabled` would take the keyboard off the button for good.
                    aria-disabled={startsLater || undefined}
                    onClick={() => !startsLater && void act({ action: 'start', agent: id, id: picker?.previous ?? null }, (result) => {
                      if (typeof result?.id === 'string') {
                        const conversationId = result.id;
                        const agent = { agentId: id, recipient: name };
                        updateConversationDrafts(workspaceKey, (current) => (!snapshot || roomEnded)
                          ? restartConversationDraft(current, conversationId, agent, snapshot?.id)
                          : moveConversationDraft(current, 'unassigned', conversationId, agent));
                      }
                      setPicker(undefined);
                      follow.current = true;
                    })}>
                    <AgentSign agent={id} size="lg" />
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
            // Only scrolling up stops following: a picture that grew before this event ran also leaves the end further away.
            if (box.scrollHeight - box.clientHeight - box.scrollTop < 48) follow.current = true;
            else if (box.scrollTop < lastTop.current) follow.current = false;
            lastTop.current = box.scrollTop;
          }} onLoadCapture={(event) => {
            // A picture gets its height only once it has loaded, after the newest line was scrolled to.
            if (follow.current) showNewest(event.currentTarget);
          }} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
            <p className="sr-only" aria-live="polite" data-conversation-announcer="">{announcement}</p>
            <div className="mx-auto max-w-[72ch] space-y-4">
              {!snapshot && !known && <p role="status" className="text-sm text-muted-foreground">Opening conversation…</p>}
              {snapshot && snapshot.entries.length === 0 && (helpersByAnchor.get(0)?.length ?? 0) > 0 && (
                <SubagentHelpersBar
                  helpers={helpersByAnchor.get(0)!}
                  open={openHelpers.has(`${snapshot.id}/empty`)}
                  onToggle={() => setOpenHelpers((current) => {
                    const next = new Set(current);
                    const key = `${snapshot.id}/empty`;
                    if (!next.delete(key)) next.add(key);
                    return next;
                  })}
                  onOpenTrace={(sessionId) => setOpenSubagentState({ id: snapshotId, sessionId })}
                />
              )}
              {snapshot && chatItems.slice(drawFrom).map((item) => {
                const startIndex = item.index;
                const endIndex = item.type === 'work' ? item.index + item.steps.length - 1 : item.index;
                const anchoredHelpers = [];
                for (let idx = startIndex; idx <= endIndex; idx += 1) {
                  const group = helpersByAnchor.get(idx);
                  if (group) anchoredHelpers.push(...group);
                }
                const helperKey = item.type === 'work' ? `${snapshot.id}/helpers/${item.key}` : `${snapshot.id}/helpers/${item.index}`;
                const helperNode = anchoredHelpers.length > 0 ? (
                  <SubagentHelpersBar
                    helpers={anchoredHelpers}
                    open={openHelpers.has(helperKey)}
                    onToggle={() => setOpenHelpers((current) => {
                      const next = new Set(current);
                      if (!next.delete(helperKey)) next.add(helperKey);
                      return next;
                    })}
                    onOpenTrace={(sessionId) => setOpenSubagentState({ id: snapshotId, sessionId })}
                  />
                ) : null;
                const made = item.type === 'work' ? item.steps.flatMap((_, offset) => filesMade.get(item.index + offset) ?? []) : [];
                const pictures = item.type === 'work' ? item.steps.reduce<ConversationFile[]>((all, step) => joinFiles(all, step.files), []) : [];
                if (item.type === 'work') return (
                  <Fragment key={item.key}>
                    {/* The steps themselves are in the turn's one line; what they made stays where it was made. */}
                    {pictures.length > 0 && <MessageFiles workspaceId={workspace.branchName} files={pictures} />}
                    {made.length > 0 && <MadeFiles workspaceId={workspace.branchName} files={made} onOpen={(file) => void openFile({ path: file })} />}
                    {helperNode}
                    {turnLines(startIndex, endIndex)}
                  </Fragment>
                );
                const { entry, index } = item;
                const meta = room?.entryMeta[index];
                const entryOwner = meta?.participantId ? participants.find((p) => p.id === meta.participantId) : undefined;
                const ownerAgent = meta?.authorHarness ?? entryOwner?.agent ?? snapshot.agent;
                const ownerLabel = meta?.authorLabel || entryOwner?.alias || name;
                const ownerLeft = Boolean(meta?.participantId && leftIds.has(meta.participantId));
                const ownerStatus = entryOwner ? entryOwner.status : snapshot.status;
                const canAnswerEntry = (entry.kind === 'permission' || entry.kind === 'question') && entry.childSessionId
                  ? (ownerStatus === 'working' || ownerStatus === 'ready')
                  : ownerStatus === 'working';
                if (entry.kind === 'permission') return (
                  <Fragment key={entry.requestId}>
                    <ConversationPermissionCard entry={entry} agent={ownerAgent} name={ownerLabel}
                      disabled={connection !== 'open' || !canAnswerEntry}
                      canLetEdit={Boolean(entryOwner?.accessModes?.edits && !entryOwner.nextMode && agentAccess(entryOwner.mode) === 'asks')}
                      changing={Boolean(entryOwner && configPendingIds.has(entryOwner.id))}
                      onAnswer={(decision, letEdit) => answerPermission(entry.requestId, decision, letEdit ? entryOwner?.id : undefined)} />
                    {helperNode}
                  </Fragment>
                );
                if (entry.kind === 'question') return (
                  <Fragment key={entry.requestId}>
                    <ConversationQuestionCard entry={entry} agent={ownerAgent} name={ownerLabel}
                      disabled={connection !== 'open' || !canAnswerEntry}
                      onAnswer={(decision, content) => answerQuestion(entry.requestId, decision, content)} />
                    {helperNode}
                  </Fragment>
                );
                if (entry.kind === 'sign-in') return (
                  <Fragment key={entry.requestId}>
                    <ConversationSignInCard entry={entry} agent={ownerAgent} name={ownerLabel}
                      disabled={connection !== 'open' || (entryOwner ? entryOwner.status === 'ended' : snapshot.status === 'ended')}
                      onAnswer={(decision) => answerSignIn(entry.requestId, decision)} />
                    {helperNode}
                  </Fragment>
                );
                if (entry.kind === 'notice') {
                  if (isMultiAgentChat && meta?.authorHarness) {
                    return (
                      <Fragment key={index}>
                        <div className={`${needsSurface()} px-3 py-2 text-xs text-muted-foreground ${isNew(index) ? 'motion-safe:animate-rise' : ''}`}>
                          <div className="flex items-start gap-2">
                            <AgentSign agent={ownerAgent} />
                            <p className="min-w-0 break-words">{entry.text}</p>
                          </div>
                        </div>
                        {helperNode}
                      </Fragment>
                    );
                  }
                  return (
                    <Fragment key={index}>
                      <p className={`break-words text-sm text-muted-foreground ${isNew(index) ? 'motion-safe:animate-rise' : ''}`}>{entry.text}</p>
                      {helperNode}
                    </Fragment>
                  );
                }
                const isMultiAgentReply = entry.kind === 'agent' && isMultiAgentChat;
                const stripe = isMultiAgentReply ? agentLook(ownerAgent).stripe : null;
                const ownerModelLabel = meta?.authorModelLabel ?? null;
                const articleContent = (
                  <>
                    {entry.kind === 'user' ? (
                      <p className="mb-1 flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                        <span>You</span>
                        {meta?.targetLabel && (
                          <span className="font-normal text-muted-foreground">
                            → {meta.targetLabel}{meta.turnModeLabel && meta.turnModeLabel !== 'single' ? ` · ${meta.turnModeLabel}` : ''}
                          </span>
                        )}
                      </p>
                    ) : (
                      <div className={isMultiAgentReply ? 'mb-2 flex items-center gap-2 border-b border-border/60 pb-1.5 text-xs' : 'mb-1 flex items-center gap-1.5 text-xs'}>
                        <p className={isMultiAgentReply ? 'flex min-w-0 items-center gap-2 font-semibold text-foreground' : 'flex min-w-0 items-center gap-1.5 font-semibold'}>
                          <AgentSign agent={ownerAgent} size={isMultiAgentReply ? 'md' : 'sm'} />
                          <span className="truncate">{ownerLabel}</span>
                        </p>
                        {isMultiAgentReply && ownerModelLabel && !ownerLeft && (
                          <span className="truncate font-normal text-muted-foreground">{ownerModelLabel}</span>
                        )}
                        {meta?.turnModeLabel === 'agent-to-agent' && meta.targetLabel && (
                          <span className="text-muted-foreground">→ {meta.targetLabel}</span>
                        )}
                        {ownerLeft && <span className="text-muted-foreground">· Left chat</span>}
                        {!ownerLeft && (
                          <MessageHandoffIcons
                            authorParticipantId={meta?.participantId}
                            authorLabel={ownerLabel}
                            participants={participants}
                            primaryParticipantId={participants[0]?.id ?? null}
                            disabled={connection !== 'open' || pending}
                            onPrefillReview={(peerId, peerAlias, author) => {
                              setTargetAll(false);
                              if (peerId !== focusedParticipantId) focusParticipant(peerId);
                              fillPrompt(`@${peerAlias} Review ${author}'s response above.`);
                            }}
                            onDismiss={(participantId) => void act({ action: 'remove', participantId })}
                          />
                        )}
                      </div>
                    )}
                    {entry.kind === 'agent'
                      ? <ChatMarkdown content={entry.text} links={fileLinks} onCard localPictures renderAfterParagraph={renderPrCards} />
                      : entry.text.trim() && <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{entry.text}</p>}
                    {entry.files && <MessageFiles workspaceId={workspace.branchName} files={entry.files} />}
                  </>
                );
                return (
                  <Fragment key={index}>
                    {stripe ? (
                      <Card
                        render={<article aria-label={ownerLabel} />}
                        className={`group rounded-card border-l-3 ${stripe} px-3.5 py-2.5 shadow-none ${isNew(index) ? 'motion-safe:animate-rise' : ''}`}
                      >
                        {articleContent}
                      </Card>
                    ) : (
                      <article aria-label={entry.kind === 'user' ? 'You' : ownerLabel}
                        className={`group ${entry.kind === 'user'
                          ? 'rounded-card rounded-br-sm bg-primary/[0.07] px-3 py-2 ring-1 ring-primary/10 dark:bg-primary/[0.14] dark:ring-primary/20'
                          : 'px-1'} ${isNew(index) ? 'motion-safe:animate-rise' : ''}`}>
                        {articleContent}
                      </article>
                    )}
                    {helperNode}
                    {turnLines(index)}
                  </Fragment>
                );
              })}
              {isEmptyParticipants && (
                <div className="space-y-2 py-6 text-center">
                  <p role="status" className="text-sm text-muted-foreground">No agents in this room. Bring one in to keep going.</p>
                  <EmptyRoomLauncher
                    agents={agents.data ?? []}
                    entryCount={snapshot?.entries.length ?? 0}
                    openAgentId={openLauncherAgentId}
                    knownConfigByAgent={knownConfigByAgent}
                    disabled={connection !== 'open' || pending}
                    onOpenChange={setOpenLauncherAgentId}
                    onJoin={handleJoin}
                  />
                </div>
              )}
              {roomEnded && !isEmptyParticipants && (
                <div className="space-y-2">
                  <p role="status" className="text-sm text-muted-foreground">This conversation ended.</p>
                  <div className="flex flex-wrap gap-2">
                    {canContinue && focusedParticipant && (
                      <Button type="button" size="sm" disabled={connection !== 'open' || pending}
                        onClick={() => void act({ action: 'join', agent: focusedParticipant.agent, reconnectParticipantId: focusedParticipant.id })}>
                        Continue with {focusedLabel}
                      </Button>
                    )}
                    <Button type="button" size="sm" variant={canContinue ? 'outline' : undefined} disabled={connection !== 'open' || pending} onClick={chooseAgain}>New conversation</Button>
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
              {connection === 'open' && isMultiAgentChat && activelyWorkingParticipants.length > 0 && (
                activelyWorkingParticipants.map((worker, idx) => {
                  const workerWaiting = (snapshot?.entries ?? []).some((entry, entryIdx) =>
                    isWaitingForPerson(entry)
                    && (room?.entryMeta[entryIdx]?.participantId === worker.id || (!room && participants.length === 1)));
                  const workerStatusId = idx === 0 ? workingStatusId : `${workingStatusId}-${worker.id}`;
                  return workerWaiting ? (
                    <div key={worker.id} className="relative flex items-center gap-3 text-xs text-muted-foreground">
                      <p id={workerStatusId} role="status" className="min-w-0 flex-1">{worker.alias} is waiting for your answer above.</p>
                      {stepsButton(liveTurn(worker.id))}
                    </div>
                  ) : (
                    <AgentWorking
                      key={worker.id}
                      id={workerStatusId}
                      agent={worker.agent}
                      name={worker.alias}
                      since={runningStep(liveTurn(worker.id))?.startedAt ?? turnStarted(worker.turnId)}
                      step={stepWords(liveTurn(worker.id))}
                      showName
                      silent={silentSinceStart(worker.turnId, worker.id)}
                      detail=". Write your next message now: Queue sends it after this turn. Press Stop to interrupt."
                    >
                      {stepsButton(liveTurn(worker.id))}
                    </AgentWorking>
                  );
                })
              )}
              {connection === 'open' && (!isMultiAgentChat || activelyWorkingParticipants.length === 0) && snapshot?.status === 'working' && (waitingForAnswer
                ? <div className="relative flex items-center gap-3 text-xs text-muted-foreground">
                    <p id={workingStatusId} role="status" className="min-w-0 flex-1">{name} is waiting for your answer above.</p>
                    {stepsButton(liveTurn())}
                  </div>
                : <AgentWorking id={workingStatusId} agent={snapshot.agent} name={name}
                    since={runningStep(liveTurn())?.startedAt ?? workingSince ?? Date.now()} step={stepWords(liveTurn())}
                    silent={silentSinceStart(snapshot.turnId)}
                    detail=". Write your next message now: Queue sends it after this turn. Press Stop to interrupt.">
                    {stepsButton(liveTurn())}
                  </AgentWorking>)}
              {recoverableDrafts}
              {(!snapshot || roomEnded) && earlierMessages}
              {snapshot && roomEnded && !isEmptyParticipants && (
                <QueuedMessages queue={queue} paused={false} hold={null} working={false} ended
                  disabled={pending || connection !== 'open'} act={(body, after) => void act(body, after)} keep={keepQueued} />
              )}
              {connection === 'open' && snapshot?.status === 'stopping' && <p role="status" className="text-xs text-muted-foreground">Stopping {name}…</p>}
            </div>
          </div>
          {snapshot && (!roomEnded || isEmptyParticipants) && (
            <form className="shrink-0 px-4 pb-4" onSubmit={send} aria-label="Send a message">
              <div className="mx-auto max-w-[72ch]">
                {earlierMessages.length > 0 && <div className="mb-1 max-h-36 overflow-auto">{earlierMessages}</div>}
                <PendingHopsBar
                  pendingHops={pendingHops}
                  participants={participants}
                  activeExchange={activeExchange}
                  disabled={connection !== 'open' || pending}
                  onHopDecision={(hopId, decision) => void act({ action: 'hop-decision', hopId, decision })}
                  onContinue={() => void act({ action: 'continue-agent-talk', extraHops: 3 })}
                />
                <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <MemoryLimitsPopover
                    participants={participants}
                    focusedParticipantId={focusedParticipantId}
                    reservedParticipantIds={reservedSeqIds}
                    disabled={connection !== 'open' || pending}
                    onCompact={(participantId, invocation) => {
                      if (reservedSeqIds.has(participantId)) return;
                      follow.current = true;
                      void act({ action: 'send', text: invocation, targetParticipantIds: [participantId] });
                    }}
                    planned={snapshot.limitResume !== undefined}
                    onAlwaysContinue={() => {
                      const stopped = snapshot.limitResume || roomTurnRunning ? null : resumeCandidate(participants, focusedParticipantId);
                      if (stopped) void act({ action: 'limit-resume', participantId: stopped.id, then: 'continue' });
                    }}
                    onRemove={(participantId) => void act({ action: 'remove', participantId })}
                  />
                  <LimitResume participants={participants} focusedId={focusedParticipantId} plan={snapshot.limitResume}
                    queued={queue.length} busy={roomTurnRunning} disabled={connection !== 'open' || pending}
                    act={(body) => void act(body)} />
                  <div className="flex shrink-0 items-center gap-1">
                    {snapshot.modeName && !snapshot.mode && (
                      <span className="text-xs text-muted-foreground" title="The agent decides which steps need your OK.">{snapshot.modeName}</span>
                    )}
                    <McpServers name={focusedLabel} commands={focusedCommands} problems={focusedMcpProblems}
                      canRun={roomCanSend && !pending && focusedReady && !(focusedParticipantId && reservedSeqIds.has(focusedParticipantId)) && queue.length === 0}
                      busyReason={focusedStatus === 'working' ? `Wait until ${focusedLabel} finishes.` : undefined}
                      onRun={(text) => {
                        follow.current = true;
                        void act({
                          action: 'send',
                          text,
                          ...(participants.length > 1 && focusedParticipantId ? { targetParticipantIds: [focusedParticipantId] } : {}),
                        });
                      }} />
                    <CommandList commands={focusedCommands} />
                  </div>
                </div>
                {!roomEnded && !targetAll && focusedParticipant?.status === 'ended' && firstLiveParticipant && (
                  <div role="status" className="mb-1.5 flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-card px-2.5 py-1.5 text-xs text-muted-foreground">
                    <span>{focusedLabel} ended. Switch to an active agent to keep chatting.</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={connection !== 'open' || pending}
                      onClick={() => focusParticipant(firstLiveParticipant.id)}
                    >
                      Focus {firstLiveParticipant.alias}
                    </Button>
                  </div>
                )}
                {turnSequence && remainingSeqParticipants.length > 0 && (
                  <div
                    role="region"
                    aria-label="Active turn sequence"
                    className="mb-1.5 flex flex-wrap items-center gap-1.5 rounded-card border border-border bg-card px-2.5 py-1.5 text-xs"
                  >
                    {activeSeqParticipant && (
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        <span>Turn:</span>
                        <AgentSign agent={activeSeqParticipant.agent} />
                        <span className="font-semibold text-foreground">{activeSeqParticipant.alias}</span>
                      </span>
                    )}
                    <span className="text-muted-foreground">Switch to:</span>
                    {remainingSeqParticipants.map((peer) => (
                      <Button
                        key={peer.id}
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-xs font-medium shadow-none"
                        disabled={connection !== 'open' || switchPending}
                        title={`Switch turn to ${peer.alias} now`}
                        onClick={() => void switchTurn({
                          participantId: peer.id,
                          expectedSequenceId: turnSequence.sequenceId,
                          expectedActiveParticipantId: turnSequence.activeParticipantId,
                          expectedActiveTurnId: turnSequence.activeTurnId,
                        })}
                      >
                        <AgentSign agent={peer.agent} />
                        <span>{peer.alias}</span>
                      </Button>
                    ))}
                  </div>
                )}
                {!archived && !waitingForAnswer && !isEmptyParticipants && openPr && (
                  <PullRequestSuggestions
                    workspaceId={workspace.branchName}
                    pr={openPr}
                    active={active}
                    disabled={!(roomCanSend || canQueue) || pending}
                    askedIds={askedChipIds}
                    askedTexts={askedChipTexts}
                    onAsk={askSuggestion}
                  />
                )}
                {participants.length > 1 && (
                  <div className="mb-1.5 flex flex-wrap items-center gap-1" role="group" aria-label="Message target">
                    {participants.map((participant) => {
                      const selected = !targetAll && participant.id === focusedParticipantId;
                      return (
                        <button
                          key={participant.id}
                          type="button"
                          aria-pressed={selected}
                          disabled={connection !== 'open' || pending}
                          onClick={() => {
                            setTargetAll(false);
                            if (participant.id !== focusedParticipantId) focusParticipant(participant.id);
                          }}
                          className={`flex h-6 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${
                            selected
                              ? 'border-primary bg-primary/10 text-foreground'
                              : 'border-border bg-card text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          <AgentSign agent={participant.agent} />
                          <span>@{participant.alias}</span>
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      aria-pressed={targetAll}
                      disabled={connection !== 'open' || pending}
                      onClick={() => setTargetAll((current) => !current)}
                      className={`h-6 rounded-md border px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${
                        targetAll
                          ? 'border-primary bg-primary/10 text-foreground'
                          : 'border-border bg-card text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      @all
                    </button>
                    {targetAll && (
                      <>
                        <IconButton
                          type="button"
                          size="xs"
                          label={turnMode === 'turns' ? 'Turn order: Take turns (switch to Parallel)' : 'Turn order: Parallel (switch to Take turns)'}
                          icon={turnMode === 'turns'
                            ? <ListOrdered className="size-3.5" aria-hidden="true" />
                            : <Columns2 className="size-3.5" aria-hidden="true" />}
                          disabled={connection !== 'open' || pending}
                          onClick={() => void act({ action: 'room-settings', turnMode: turnMode === 'turns' ? 'parallel' : 'turns' })}
                        />
                        {turnMode === 'turns' && orderedLiveParticipants.length > 1 && (
                          <Popover>
                            <PopoverTrigger
                              render={
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  aria-label="Change turn order"
                                  disabled={connection !== 'open' || pending}
                                  className="h-6 px-2 text-xs font-medium text-muted-foreground shadow-none hover:text-foreground"
                                >
                                  <span>1st:</span>
                                  <AgentSign agent={orderedLiveParticipants[0]!.agent} />
                                  <span>{orderedLiveParticipants[0]!.alias}</span>
                                </Button>
                              }
                            />
                            <PopoverPopup side="top" className="w-64 p-3">
                              <p className="text-xs font-semibold text-foreground">Turn order</p>
                              <p className="mb-2 text-xs text-muted-foreground">Who answers first in Take turns mode.</p>
                              <ul className="space-y-1.5">
                                {orderedLiveParticipants.map((participant, idx) => {
                                  const moveTo = (nextIdx: number) => {
                                    const nextIds = orderedLiveParticipants.map((p) => p.id);
                                    const [moved] = nextIds.splice(idx, 1);
                                    if (!moved) return;
                                    nextIds.splice(nextIdx, 0, moved);
                                    void act({ action: 'turn-order', participantIds: nextIds });
                                  };
                                  return (
                                    <li key={participant.id} className="flex items-center gap-1.5 text-xs">
                                      <span className="w-4 shrink-0 text-right tabular-nums text-muted-foreground">{idx + 1}</span>
                                      <AgentSign agent={participant.agent} />
                                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">{participant.alias}</span>
                                      {idx > 0 && (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="ghost"
                                          className="h-6 px-1.5 text-xs"
                                          disabled={connection !== 'open' || pending}
                                          onClick={() => moveTo(0)}
                                        >
                                          1st
                                        </Button>
                                      )}
                                      <IconButton
                                        type="button"
                                        size="xs"
                                        label={`Move ${participant.alias} earlier`}
                                        icon={<ArrowUp className="size-3" aria-hidden="true" />}
                                        disabled={idx === 0 || connection !== 'open' || pending}
                                        onClick={() => moveTo(idx - 1)}
                                      />
                                      <IconButton
                                        type="button"
                                        size="xs"
                                        label={`Move ${participant.alias} later`}
                                        icon={<ArrowDown className="size-3" aria-hidden="true" />}
                                        disabled={idx === orderedLiveParticipants.length - 1 || connection !== 'open' || pending}
                                        onClick={() => moveTo(idx + 1)}
                                      />
                                    </li>
                                  );
                                })}
                              </ul>
                            </PopoverPopup>
                          </Popover>
                        )}
                      </>
                    )}
                  </div>
                )}
                <div className="rounded-card border border-border bg-background px-2 py-1">
                  <AttachedFiles workspaceId={workspace.branchName} files={draftFiles} uploads={draftUploads} onRemove={detach} />
                  <Composer ref={composer} value={draft} onChange={editDraft} onPaste={pasteFiles}
                    data-conversation-composer="" aria-label="Message"
                    placeholder={isEmptyParticipants ? 'Bring in an agent to send a message' : targetAll && participants.length > 1 ? 'Write to all agents' : `Write to ${focusedLabel}`}
                    aria-describedby={connection === 'open' && snapshot?.status === 'working' ? workingStatusId : undefined}
                    rows={2} className="min-h-12 resize-none border-0 px-2 py-1.5 focus-visible:ring-2 focus-visible:ring-ring"
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                      event.preventDefault();
                      if (!(roomCanSend || canQueue) || pending || !hasMessage || isEmptyParticipants) return;
                      event.currentTarget.form?.requestSubmit();
                    }} />
                  <div className="flex flex-wrap items-center justify-end gap-1.5 pb-1">
                    <div className="mr-auto flex min-w-0 max-w-full flex-wrap items-center gap-1">
                      <AttachButton disabled={!canAttach || isEmptyParticipants} onFiles={attach} />
                      {!isEmptyParticipants && (
                        <AddAgentButton
                          agents={agents.data ?? []}
                          participants={participants}
                          entryCount={snapshot.entries.length}
                          openAgentId={openLauncherAgentId}
                          knownConfigByAgent={knownConfigByAgent}
                          disabled={connection !== 'open' || pending}
                          onOpenChange={setOpenLauncherAgentId}
                          onJoin={handleJoin}
                        />
                      )}
                      {focusedParticipant && participants.length > 1 && (
                        <span title={`Settings of ${focusedLabel}`} className="ml-0.5 inline-flex border-l border-border pl-2">
                          <AgentSign agent={focusedParticipant.agent} />
                        </span>
                      )}
                      {focusedParticipant?.status === 'starting' && !focusedParticipant.model && (
                        <span className="px-2 text-xs text-muted-foreground">Starting {focusedLabel}…</span>
                      )}
                      {focusedParticipant?.model && (
                        <Select value={focusedParticipant.model.current} disabled={!focusedReady || focusedConfigPending || connection !== 'open' || pending} onValueChange={(value) => {
                          if (value !== null) void changeParticipantConfig('model', focusedParticipant.id, value);
                        }}>
                          <SelectTrigger aria-label="Model" variant="ghost" size="sm" className="max-w-full min-w-0 text-xs sm:text-xs">
                            <SelectValue>{focusedParticipant.model.options.find((item) => item.value === focusedParticipant.model?.current)?.label ?? focusedParticipant.model.current}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup side="top" alignItemWithTrigger={false}>
                            {focusedParticipant.model.options.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                          </SelectPopup>
                        </Select>
                      )}
                      {focusedParticipant?.effort && (
                        <Select value={focusedParticipant.effort.current} disabled={!focusedReady || focusedConfigPending || connection !== 'open' || pending} onValueChange={(value) => {
                          if (value !== null) void changeParticipantConfig('effort', focusedParticipant.id, value);
                        }}>
                          <SelectTrigger aria-label={`Effort for ${focusedLabel}`} title="Effort: more thinking is slower and uses more of your limit"
                            variant="ghost" size="sm" className="min-w-0 text-xs text-muted-foreground sm:text-xs">
                            <SelectValue>{focusedParticipant.effort.options.find((item) => item.value === focusedParticipant.effort?.current)?.label ?? focusedParticipant.effort.current}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup side="top" alignItemWithTrigger={false}>
                            {focusedParticipant.effort.options.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                          </SelectPopup>
                        </Select>
                      )}
                      {focusedParticipant?.mode && (
                        <Select
                          value={chosenMode(focusedParticipant)}
                          disabled={!canChooseMode(focusedParticipant.status) || focusedConfigPending || connection !== 'open' || pending}
                          onValueChange={(value) => {
                            if (value !== null) void changeParticipantConfig('mode', focusedParticipant.id, value);
                          }}
                        >
                          <SelectTrigger aria-label={`What ${focusedLabel} may do without asking`} title="Mode: what the agent may do without asking you"
                            variant="ghost" size="sm"
                            className={`min-w-0 text-xs sm:text-xs ${FULL_ACCESS_MODES.has(chosenMode(focusedParticipant) ?? '') ? 'text-destructive' : 'text-muted-foreground'}`}>
                            <SelectValue>{modeLabel(focusedParticipant.mode, chosenMode(focusedParticipant))}{focusedParticipant.nextMode ? ' (next answer)' : ''}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup side="top" alignItemWithTrigger={false}>
                            {focusedParticipant.mode.options.map(({ value, label }) => (
                              <SelectItem key={value} value={value}>
                                <ModeOption value={value} label={label} />
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      )}
                      {participants.length > 1 && (
                        <Menu>
                          <MenuTrigger
                            render={
                              <IconButton
                                type="button"
                                size="sm"
                                label={`Agent talk: ${agentTalkMode === 'auto' ? 'Auto (3)' : agentTalkMode === 'ask' ? 'Ask' : 'Off'}`}
                                icon={<MessagesSquare className="size-3.5" aria-hidden="true" />}
                                disabled={connection !== 'open' || pending}
                              />
                            }
                          />
                          <MenuPopup side="top" align="start">
                            <MenuItem onClick={() => void act({ action: 'room-settings', agentTalkMode: 'auto' })}>
                              Auto (3 hops){agentTalkMode === 'auto' ? ' · on' : ''}
                            </MenuItem>
                            <MenuItem onClick={() => void act({ action: 'room-settings', agentTalkMode: 'ask' })}>
                              Ask first{agentTalkMode === 'ask' ? ' · on' : ''}
                            </MenuItem>
                            <MenuItem onClick={() => void act({ action: 'room-settings', agentTalkMode: 'off' })}>
                              Off{agentTalkMode === 'off' ? ' · on' : ''}
                            </MenuItem>
                          </MenuPopup>
                        </Menu>
                      )}
                    </div>
                    {!isEmptyParticipants && stopTarget && (
                      <IconButton
                        type="button"
                        size="sm"
                        variant="outline"
                        label={isMultiAgentChat ? `Stop ${stopTarget.participant.alias}` : 'Stop'}
                        icon={<Square className="size-3.5" aria-hidden="true" />}
                        disabled={!roomCanStop}
                        onClick={() => void stopActiveTurn(stopTarget.participant.id, stopTarget.turnId)}
                      />
                    )}
                    {!isEmptyParticipants && !roomCanSend && (canQueue || targetsAnyWorking || (!room && (snapshot.status === 'working' || snapshot.status === 'stopping'))) ? (
                      <IconButton
                        type="submit"
                        size="sm"
                        variant="outline"
                        label="Queue"
                        icon={<Clock className="size-3.5" aria-hidden="true" />}
                        disabled={!canQueue || pending || !hasMessage}
                      />
                    ) : (
                      <IconButton
                        type="submit"
                        size="sm"
                        variant="outline"
                        label="Send"
                        icon={<ArrowUp className="size-4" aria-hidden="true" />}
                        disabled={!roomCanSend || pending || !hasMessage || isEmptyParticipants}
                        className="border-primary bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
                      />
                    )}
                  </div>
                </div>
                <QueuedMessages queue={queue} paused={snapshot.queuePaused ?? false} hold={snapshot.queueHold ?? null}
                  working={roomTurnRunning}
                  workingNames={participants.length > 1 ? workingParticipants.map((p) => p.alias) : undefined}
                  ended={isEmptyParticipants} disabled={pending || connection !== 'open'}
                  act={(body, after) => void act(body, after)} keep={keepQueued} />
              </div>
            </form>
          )}
        </>
      )}
      {connection === 'offline' && <p role="status" className="shrink-0 px-4 pb-2 text-xs text-muted-foreground">Conversation disconnected. Reconnecting…</p>}
      {(!saved || !legacy.saved) && <p role="alert" className="px-4 pb-2 text-xs text-destructive">The app could not save this draft for restart.</p>}
      {error && <p role="alert" className="shrink-0 break-words px-4 pb-2 text-xs text-destructive">{error}</p>}
      <SubagentTraceDialog
        helper={openSubagent}
        onOpenChange={(open) => {
          if (!open) setOpenSubagentState({ id: snapshotId, sessionId: null });
        }}
      />
    </section>
  );
}
