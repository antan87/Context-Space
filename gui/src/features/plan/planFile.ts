/**
 * The plan as GET /api/workspace/:id/plan sends it (core/plan/plan-file-app): PLAN.md's free text as written, and its
 * checkpoints, steps and decisions to tick and answer. Pure apart from the queries, so the words are tested alone.
 */

import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { useEventBusConnected } from '../../lib/api/useAppEventBus.js';
import { whoName } from './planView.js';
import type { PlanFileChange, PlanFileCheckpoint, PlanFileDecision, PlanFileStep, PlanFileView } from '../../../../src/shared/plan.js';
import { agoText } from '../../lib/time.js';
export type { PlanEvidence as PlanProof } from '../../../../src/types.js';
export type {
  PlanFileChange, PlanFileCheckpoint, PlanFileDecision, PlanFileStep, PlanFileView, PlanNow,
} from '../../../../src/shared/plan.js';

export interface PlanObservation { rev?: number; dbId?: string }
export type AnswerOptions = PlanObservation & { optimistic?: boolean };

export type PlanFileChangeInput =
  | ({ type: 'tick'; key: string; done: boolean; expected: string } & PlanObservation)
  | ({ type: 'answer'; key: string; answer: string; expected: string } & PlanObservation)
  | { type: 'add'; step: string; checkpoint?: string }
  | { type: 'check'; key: string }
  | ({ type: 'reopen'; key: string; reason: string; expected: string } & PlanObservation);

export const planFileKey = (workspace: string | null) => ['plan-file', workspace] as const;

/** Keep a failed read visible across retries, including the optimistic result on remount. */
export function usePlanReadFailed(
  workspace: string | null,
  query: Pick<UseQueryResult, 'isError' | 'failureCount' | 'errorUpdatedAt' | 'dataUpdatedAt'>,
): boolean {
  const state = useQueryClient().getQueryState(planFileKey(workspace));
  // An optimistic fetch can reset the observer's failure count even while the cached query is retrying.
  const failureCount = Math.max(query.failureCount, state?.fetchFailureCount ?? 0);
  return query.isError || failureCount > 0 || query.errorUpdatedAt > query.dataUpdatedAt;
}

export type PlanFileMode = 'live' | 'first-show' | 'cache-only';

/** Passive cards observe the shared cache and only fetch a missing plan on their first show. */
export function planFileEnabled(workspace: string | null, mode: PlanFileMode, status: string): boolean {
  return Boolean(workspace) && (mode === 'live' || (mode === 'first-show' && status === 'pending'));
}

/** The plan, pushed via the live feed and EventBus while connected, with a 30 s fallback poll otherwise. */
export function usePlanFile(workspace: string | null, mode: PlanFileMode = 'live') {
  const busConnected = useEventBusConnected();
  return useQuery({
    queryKey: planFileKey(workspace),
    queryFn: async ({ signal }) => {
      const plan = await apiFetch<PlanFileView>(`/api/workspace/${encodeURIComponent(workspace!)}/plan`, { signal });
      // An older backend answers this address with something else; say so rather than draw nothing.
      if (!Array.isArray(plan?.checkpoints)) throw new Error('the plan came back in a form this version of the app does not read');
      return plan;
    },
    enabled: query => planFileEnabled(workspace, mode, query.state.status),
    staleTime: 5000,
    refetchInterval: mode === 'live' ? (busConnected ? 60_000 : 30_000) : false,
    refetchOnWindowFocus: mode === 'live',
    refetchOnReconnect: mode === 'live',
  });
}

/** One change as the user. Ticking a checkpoint with a check runs the check first, so that can take a while. */
export function useChangePlanFile(workspace: string) {
  const queryClient = useQueryClient();
  const planSeen = useRef<{ workspace: string; plan: PlanFileView | undefined } | null>(null);
  const pendingAdd = useRef<{ workspace: string; body: string; requestId: string; store: 'file' | 'database'; dbId?: string } | null>(null);
  const readPlan = () => queryClient.getQueryData<PlanFileView>(planFileKey(workspace));
  const mutation = useMutation({
    mutationFn: async (change: PlanFileChangeInput) => {
      let submission: typeof pendingAdd.current = null;
      if (change.type === 'add') {
        const body = JSON.stringify(change);
        if (pendingAdd.current?.body !== body || pendingAdd.current.workspace !== workspace) {
          const seen = planSeen.current;
          const plan = seen?.workspace === workspace ? seen.plan : readPlan();
          if (!plan || (plan.store === 'database' && !plan.dbId)) throw new Error('Read the plan before adding a step. Close this form and open Add step again.');
          pendingAdd.current = { workspace, body, requestId: crypto.randomUUID(), store: plan.store ?? 'file', dbId: plan.dbId };
        }
        submission = pendingAdd.current;
      }
      const result = await apiFetch<{ message: string; plan: PlanFileView }>(
        `/api/workspace/${encodeURIComponent(workspace)}/plan`,
        { method: 'POST', body: JSON.stringify({ change, requestId: submission?.requestId, store: submission?.store, dbId: submission?.dbId }) },
      );
      if (submission && submission === pendingAdd.current) {
        pendingAdd.current = null;
        planSeen.current = null;
      }
      return result;
    },
    onSuccess: (result) => {
      queryClient.setQueryData<PlanFileView>(planFileKey(workspace), (cached) => {
        if (result.plan.dbId && cached?.dbId === result.plan.dbId && (cached.revision ?? 0) > (result.plan.revision ?? 0)) return undefined;
        return result.plan;
      });
      void queryClient.invalidateQueries({ queryKey: ['needs-you'] });
      void queryClient.invalidateQueries({ queryKey: ['workspace-work', workspace] });
    },
    // A line that changed meanwhile is refused; reading the plan again shows what is there now.
    onError: () => { void queryClient.invalidateQueries({ queryKey: planFileKey(workspace) }); },
  });
  const reset = () => { pendingAdd.current = null; planSeen.current = null; mutation.reset(); };
  return { ...mutation, reset, beginAdd: () => { reset(); planSeen.current = { workspace, plan: readPlan() }; } };
}

/** Answer a decision directly, with optimistic removal from waiting so it immediately clears from lanes and boards. */
export function useAnswerDecision(workspace: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ key, answer, expected, rev, dbId }: { key: string; answer: string; expected?: string } & AnswerOptions) =>
      apiFetch<{ message: string; plan: PlanFileView }>(
        `/api/workspace/${encodeURIComponent(workspace)}/plan/decisions/${encodeURIComponent(key)}/answer`,
        { method: 'POST', body: JSON.stringify({ answer, expected, rev, dbId }) },
      ),
    onMutate: async ({ key, answer, optimistic }) => {
      if (optimistic === false) return { previous: undefined };
      await queryClient.cancelQueries({ queryKey: planFileKey(workspace) });
      const previous = queryClient.getQueryData<PlanFileView>(planFileKey(workspace));
      if (previous) {
        const updateDecision = (d: PlanFileDecision) => (d.key === key ? { ...d, done: true, answer } : d);
        const updatedCheckpoints = previous.checkpoints.map((cp) => ({
          ...cp,
          decisions: cp.decisions.map(updateDecision),
        }));
        const updatedDecisions = previous.decisions.map(updateDecision);
        const updatedWaiting = previous.waiting.filter((k) => k !== key);
        queryClient.setQueryData<PlanFileView>(planFileKey(workspace), {
          ...previous,
          checkpoints: updatedCheckpoints,
          decisions: updatedDecisions,
          waiting: updatedWaiting,
        });
      }
      return { previous };
    },
    onSuccess: async (result) => {
      // A plan read that started before the answer was saved and lands after it would bring the answered decision back: drop it (the
      // dialog's answer is not optimistic, so nothing else has cancelled it).
      await queryClient.cancelQueries({ queryKey: planFileKey(workspace) });
      queryClient.setQueryData(planFileKey(workspace), result.plan);
      void queryClient.invalidateQueries({ queryKey: ['needs-you'] });
      void queryClient.invalidateQueries({ queryKey: ['workspace-work', workspace] });
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(planFileKey(workspace), context.previous);
      }
      void queryClient.invalidateQueries({ queryKey: planFileKey(workspace) });
    },
  });
}

/** Tick or untick a plan step directly, with optimistic update so the step status flips immediately on the board. */
export function useTickPlanStep(workspace: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ key, done, expected, rev, dbId }: { key: string; done: boolean; expected?: string } & PlanObservation) =>
      apiFetch<{ message: string; plan: PlanFileView }>(
        `/api/workspace/${encodeURIComponent(workspace)}/plan/steps/${encodeURIComponent(key)}/tick`,
        { method: 'POST', body: JSON.stringify({ done, expected, rev, dbId }) },
      ),
    onMutate: async ({ key, done }) => {
      await queryClient.cancelQueries({ queryKey: planFileKey(workspace) });
      const previous = queryClient.getQueryData<PlanFileView>(planFileKey(workspace));
      if (previous) {
        const updateStep = (s: PlanFileStep) => (s.key === key ? { ...s, done } : s);
        const updatedCheckpoints = previous.checkpoints.map((cp) => ({
          ...cp,
          done: cp.key === key ? done : cp.done,
          steps: cp.steps.map(updateStep),
        }));
        const updatedSteps = previous.steps.map(updateStep);
        queryClient.setQueryData<PlanFileView>(planFileKey(workspace), {
          ...previous,
          checkpoints: updatedCheckpoints,
          steps: updatedSteps,
        });
      }
      return { previous };
    },
    onSuccess: (result) => {
      queryClient.setQueryData(planFileKey(workspace), result.plan);
      void queryClient.invalidateQueries({ queryKey: ['needs-you'] });
      void queryClient.invalidateQueries({ queryKey: ['workspace-work', workspace] });
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(planFileKey(workspace), context.previous);
      }
      void queryClient.invalidateQueries({ queryKey: planFileKey(workspace) });
    },
  });
}

/** Say which step is being worked on now (`key`), or that none is (`null`). Local state: the plan file is not changed. */
export function useSetPlanNow(workspace: string) {
  const queryClient = useQueryClient();
  return useMutation({
    scope: { id: `plan-now:${workspace}` },
    mutationFn: (key: string | null) => apiFetch<{ message: string; plan: PlanFileView }>(
      `/api/workspace/${encodeURIComponent(workspace)}/plan/now`,
      { method: 'POST', body: JSON.stringify(key === null ? { clear: true } : { key }) },
    ),
    onSuccess: (result) => { queryClient.setQueryData(planFileKey(workspace), result.plan); },
    onError: () => { void queryClient.invalidateQueries({ queryKey: planFileKey(workspace) }); },
  });
}

/** Run a verification check for a checkpoint. */
export function useRunCheckpointCheck(workspace: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ key }: { key: string }) =>
      apiFetch<{ message: string; plan: PlanFileView }>(
        `/api/workspace/${encodeURIComponent(workspace)}/plan/checkpoints/${encodeURIComponent(key)}/check`,
        { method: 'POST' },
      ),
    onSuccess: (result) => {
      queryClient.setQueryData(planFileKey(workspace), result.plan);
      void queryClient.invalidateQueries({ queryKey: ['needs-you'] });
      void queryClient.invalidateQueries({ queryKey: ['workspace-work', workspace] });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: planFileKey(workspace) });
    },
  });
}

/** What a checkpoint's last check proved, and how it should look. Empty for a checkpoint without a check. */
export function proofLook(checkpoint: Pick<PlanFileCheckpoint, 'check' | 'proof'>, now: Date = new Date()): { text: string; tone: 'done' | 'failed' | 'quiet' } | null {
  if (checkpoint.check === undefined && !checkpoint.proof) return null;
  const proof = checkpoint.proof;
  if (!proof) return { text: 'Not checked yet', tone: 'quiet' };
  const commit = proof.lastVerificationSha ? ` on ${proof.lastVerificationSha.slice(0, 7)}` : '';
  const when = agoText(proof.at, now);
  const result = proof.canProgress ? `Check passed${commit}` : proof.lastVerificationStatus === 'timeout' ? 'Check took too long' : `Check failed${commit}`;
  return { text: when ? `${result} · ${when}` : result, tone: proof.canProgress ? 'done' : 'failed' };
}

/** Who changed something in the plan, as people say it. */
export function changedBy(by: string): string {
  if (by === 'file') return 'An edit to PLAN.md';
  if (by === 'ai') return 'An AI';
  return whoName(by);
}

const ACTION: Record<PlanFileChange['action'], string> = { added: 'added', removed: 'removed', ticked: 'ticked', unticked: 'unticked', answered: 'answered' };

/** One line of What changed: "Claude ticked “Write the CSV writer”". */
export function changeLine(change: PlanFileChange): string {
  return `${changedBy(change.by)} ${ACTION[change.action]} “${change.text}”${change.note ? `: ${change.note}` : ''}`;
}

/** How far a checkpoint is: its steps ticked, out of all of them. */
export function stepsDone(checkpoint: Pick<PlanFileCheckpoint, 'steps'>): { done: number; total: number } {
  return { done: checkpoint.steps.filter((step) => step.done).length, total: checkpoint.steps.length };
}
