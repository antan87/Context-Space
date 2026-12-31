import { useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { ConversationSnapshot } from '../../../../../src/agent/conversation-types.js';
import { closeCodeWindow, invalidateReferenceIntent, isCodeWindowOpen, reopenCodeWindow } from '../../workspace-shell/openRequests.js';
import { useSteadyCallback } from '../../../lib/useSteadyCallback.js';
import { goToSteps, goToWorkspace, parseWorkspacePath, stepsReturnSection, stepsReturnToReview } from '../../../lib/places/chatRoute.js';
import { stepWait, type StepWait } from '../../../../../src/shared/step-wait.js';
import { currentStep, isAtWork, stepLabel, turnWork, type TurnWork } from '../chatWork.js';
import type { RoomView } from './roomView.js';

/**
 * An agent's steps in a turn are one line: while it works, the working line; after that, a line under its last words. The
 * steps themselves open beside the chat, at an address of their own.
 */
export function useTurnSteps(workspaceId: string, snapshot: ConversationSnapshot | null, room: RoomView, open: boolean) {
  const location = useLocation();
  const navigate = useNavigate();
  const turns = useMemo(() => snapshot ? turnWork(snapshot.entries, snapshot.room?.entryMeta, snapshot.subagents) : [], [snapshot]);
  const { live, finished } = useMemo(() => {
    const workers = room.several && room.working.length > 0 ? new Set(room.working.map(({ id }) => id)) : null;
    const isLive = (turn: TurnWork) => open && turn.latest
      && (workers ? workers.has(turn.participantId ?? '') : snapshot?.status === 'working');
    return { live: turns.filter(isLive), finished: turns.filter((turn) => !isLive(turn)) };
  }, [turns, room, open, snapshot?.status]);

  const here = parseWorkspacePath(location.pathname);
  const isHere = here?.workspace === workspaceId;
  const onSteps = isHere && here.section === 'steps';
  const shown = onSteps && !isCodeWindowOpen(workspaceId);
  const openKey = shown ? (turns.find(({ key }) => key === new URLSearchParams(location.search).get('turn')) ?? turns.at(-1))?.key : undefined;

  const toggle = useSteadyCallback((turn: TurnWork) => {
    // A file still being located would open over the steps when it answers: this newer request wins.
    invalidateReferenceIntent();
    if (turn.key === openKey) {
      goToWorkspace(navigate, workspaceId, stepsReturnSection(location.state));
      if (stepsReturnToReview(location.state)) reopenCodeWindow(workspaceId);
      return;
    }
    // Review can lie over the steps: then what was there before them is still what to go back to.
    const reviewOpen = isCodeWindowOpen(workspaceId);
    if (reviewOpen) closeCodeWindow(workspaceId, null);
    goToSteps(navigate, workspaceId, turn.key,
      onSteps ? stepsReturnSection(location.state) : isHere ? here.section : 'chat',
      onSteps ? stepsReturnToReview(location.state) : reviewOpen);
  });

  return {
    /** Turns that are over, or that nobody works on: they get a line in the chat. */
    finished,
    /** The turn an agent is in now, or the newest of all agents. */
    liveOf: (participantId?: string) => live.findLast((turn) => participantId === undefined || turn.participantId === participantId),
    openKey,
    toggle,
  };
}

export type TurnSteps = ReturnType<typeof useTurnSteps>;

/** What the working line says about a turn: the step it is at and when that step began, else the helpers it waits for. */
export function runningStep(turn: TurnWork | undefined): { startedAt?: number; words?: string; waits?: boolean; wait?: StepWait } {
  const step = turn && currentStep(turn.steps)?.step;
  const wait = step?.status === 'in_progress' ? stepWait(step) : undefined;
  if (step && wait) return { startedAt: step.startedAt, words: wait.words, waits: true, wait };
  if (step) return { startedAt: step.startedAt, words: stepLabel(step) };
  const helpers = turn?.helpers.filter(isAtWork) ?? [];
  if (!helpers.length) return {};
  const [startedAt] = helpers.flatMap((helper) => helper.startedAt ?? []).sort((a, b) => a - b);
  return { startedAt, words: `Waiting for ${helpers.length} ${helpers.length === 1 ? 'helper' : 'helpers'}`, waits: true };
}
