import { conversationTitle, messageTopic } from '../../../../../src/agent/conversation-summary.js';
import type {
  ChatAgentInfo, ConversationModel, ConversationSnapshot, RoomParticipantSnapshot,
} from '../../../../../src/agent/conversation-types.js';

type Status = ConversationSnapshot['status'];

/** Busy with a turn, or with a change that has to finish first. */
export const isBusy = (status: Status | undefined) => status === 'working' || status === 'stopping' || status === 'changing-model';

/** What Stop stops now, and whether pressing it does anything. */
export interface StopTarget {
  participant: RoomParticipantSnapshot;
  turnId: string | undefined;
  canStop: boolean;
}

/** A chat from before rooms has one agent, described by the chat itself. */
function onlyAgent(snapshot: ConversationSnapshot): RoomParticipantSnapshot {
  return {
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
  };
}

/**
 * The agents of a chat as its screen needs them: who is in focus, whose turn it is, who is busy. Everything here follows
 * from the last snapshot, and from the agent the person just chose while the server has not confirmed it yet.
 */
export function roomView(snapshot: ConversationSnapshot | null, chosenId: string | null) {
  const room = snapshot?.room;
  const participants = room?.participants ?? (snapshot ? [onlyAgent(snapshot)] : []);
  const find = (id: string | null | undefined) => participants.find((participant) => participant.id === id);
  const live = participants.filter(({ status }) => status !== 'ended');

  const chosen = chosenId !== null && find(chosenId) ? chosenId : null;
  const focusedId = chosen ?? room?.focusedParticipantId ?? participants[0]?.id ?? null;
  const focused = find(focusedId) ?? participants[0];

  const place = new Map((room?.turnOrder ?? []).map((id, index) => [id, index]));
  const ordered = [...participants].sort((a, b) =>
    (place.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (place.get(b.id) ?? Number.MAX_SAFE_INTEGER));

  const sequence = room?.turnSequence ?? null;
  const sequenceAgent = sequence?.activeParticipantId ? find(sequence.activeParticipantId) ?? null : null;
  const sequenceNext = (sequence?.remainingParticipantIds ?? []).map(find)
    .filter((participant): participant is RoomParticipantSnapshot => Boolean(participant && participant.status !== 'ended'));

  const busy = participants.filter(({ status }) => isBusy(status));
  const working = participants.filter(({ status }) => status === 'working');

  const authors = new Set<string>();
  const writers = new Set<string>();
  for (const meta of room?.entryMeta ?? []) {
    if (meta.authorHarness) authors.add(meta.authorHarness);
    if (meta.participantId) writers.add(meta.participantId);
  }

  const name = snapshot?.agentName ?? snapshot?.agent ?? '';
  const ended = room ? participants.length > 0 && live.length === 0 : snapshot?.status === 'ended';
  return {
    /** The chat has the agents as a room, also when there is only one. */
    shared: Boolean(room),
    participants,
    live,
    /** In the order they answer when they take turns. */
    ordered,
    orderedLive: ordered.filter(({ status }) => status !== 'ended'),
    leftIds: new Set((room?.leftParticipants ?? []).map(({ id }) => id)),
    focusedId,
    focused,
    /** The agent the chat began with. */
    name,
    label: focused?.alias ?? name,
    status: focused?.status ?? snapshot?.status,
    commands: (focused ? focused.commands : snapshot?.commands) ?? null,
    mcpProblems: focused ? focused.mcpProblems : snapshot?.mcpProblems,
    title: snapshot ? conversationTitle(messageTopic(snapshot.entries.find((entry) => entry.kind === 'user')), name, ended) : 'Conversation',
    sequence,
    sequenceAgent,
    sequenceNext,
    /** They still have to answer the message that is going round. */
    reservedIds: new Set(sequence?.remainingParticipantIds ?? []),
    busy,
    working,
    running: busy.length > 0 || isBusy(snapshot?.status),
    stopTarget: stopTarget(snapshot, focused, sequenceAgent, busy),
    /** More than one agent writes here, or did: each message then shows whose it is. */
    several: participants.length > 1 || authors.size > 1 || writers.size > 1,
    /** A room everyone has left. */
    empty: Boolean(room && participants.length === 0),
    ended,
    // A past session that never loaded has nothing to continue from: a fresh agent would silently start over.
    canContinue: Boolean(room && focused
      && (!snapshot?.resume || snapshot.entries.some(({ kind }) => kind === 'user' || kind === 'agent'))),
    turnMode: room?.turnMode ?? 'turns',
    agentTalkMode: room?.agentTalkMode ?? 'auto',
    activeExchange: room?.activeExchange ?? null,
    pendingHops: room?.pendingHops ?? [],
  };
}

export type RoomView = ReturnType<typeof roomView>;

/** The agent in focus first, then the one whose turn it is, then any other that works. */
function stopTarget(
  snapshot: ConversationSnapshot | null, focused: RoomParticipantSnapshot | undefined,
  sequenceAgent: RoomParticipantSnapshot | null, busy: readonly RoomParticipantSnapshot[],
): StopTarget | null {
  const sequence = snapshot?.room?.turnSequence;
  const canBeStopped = ({ status }: RoomParticipantSnapshot) => status === 'working' || status === 'stopping';
  // The agent whose turn it was is on its way out, but the turn is not over: that turn is what has to stop.
  if (sequence?.activeTurnId && sequenceAgent
      && (sequenceAgent.status === 'stopping' || sequenceAgent.status === 'ended' || sequenceAgent.turnId !== sequence.activeTurnId)) {
    return { participant: sequenceAgent, turnId: sequence.activeTurnId, canStop: true };
  }
  if (focused && canBeStopped(focused)) {
    return { participant: focused, turnId: focused.turnId ?? snapshot?.turnId, canStop: focused.status === 'working' || Boolean(sequence) };
  }
  if (sequenceAgent && canBeStopped(sequenceAgent)) {
    return { participant: sequenceAgent, turnId: sequenceAgent.turnId ?? sequence?.activeTurnId ?? snapshot?.turnId, canStop: true };
  }
  const other = busy.find(canBeStopped);
  return other ? { participant: other, turnId: other.turnId ?? snapshot?.turnId, canStop: other.status === 'working' || Boolean(sequence) } : null;
}

export type KnownConfig = Record<string, { model?: ConversationModel | null; effort?: ConversationModel | null }>;

/** The model and effort each kind of agent can be started with: from an agent that runs here, else as last reported. */
export function knownConfig(agents: readonly ChatAgentInfo[], live: readonly RoomParticipantSnapshot[]): KnownConfig {
  const known: KnownConfig = {};
  for (const { id, model, effort } of agents) {
    if (model || effort) known[id] = { model: model ?? null, effort: effort ?? null };
  }
  for (const { agent, model, effort } of live) {
    if (model !== null) known[agent] = { model, effort };
    else if (effort) known[agent] = { model: known[agent]?.model ?? null, effort };
  }
  return known;
}
