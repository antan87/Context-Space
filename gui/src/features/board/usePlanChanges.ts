/**
 * Changing the plan from the Board: ticking a step, answering a decision, running a check and saying which step is worked
 * on. Each keeps what went wrong next to the step or decision it was about.
 */

import { useCallback, useMemo, useState } from 'react';
import { workableKeys, type Focus } from '../plan/focus.js';
import { useAnswerDecision, useRunCheckpointCheck, useSetPlanNow, useTickPlanStep, type AnswerOptions, type PlanFileView } from '../plan/planFile.js';
import { checkpointErrorText } from '../plan/planLabels.js';

export function usePlanChanges(workspaceId: string, planView: PlanFileView | undefined, focus: Focus | null) {
  const [decisionErrors, setDecisionErrors] = useState<Record<string, string>>({});
  const [busyStepKeys, setBusyStepKeys] = useState<Set<string>>(new Set());
  const [stepErrors, setStepErrors] = useState<Record<string, string>>({});

  const answerMutation = useAnswerDecision(workspaceId);
  const tickStepMutation = useTickPlanStep(workspaceId);
  const runCheckMutation = useRunCheckpointCheck(workspaceId);
  const setNowMutation = useSetPlanNow(workspaceId);
  const setNow = useCallback(async (key: string | null) => {
    try {
      await setNowMutation.mutateAsync(key);
      return true;
    } catch {
      return false;
    }
  }, [setNowMutation]);
  const nowKeys = useMemo(() => workableKeys(planView), [planView]);
  const nowKey = focus?.source === 'set' ? focus.step?.key ?? null : null;

  const answerDecision = useCallback(async (key: string, answer: string, expected?: string, options?: AnswerOptions) => {
    setDecisionErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      await answerMutation.mutateAsync({ key, answer, expected, ...options });
      return true;
    } catch (err) {
      setDecisionErrors((prev) => ({
        ...prev,
        [key]: err instanceof Error ? err.message : 'Could not save answer.',
      }));
      throw err;
    }
  }, [answerMutation]);

  const toggleStep = useCallback(async (key: string, done: boolean, expected?: string, rev?: number) => {
    setBusyStepKeys((prev) => new Set(prev).add(key));
    setStepErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      await tickStepMutation.mutateAsync({ key, done, expected, rev, dbId: planView?.dbId });
      return true;
    } catch (err) {
      setStepErrors((prev) => ({
        ...prev,
        [key]: err instanceof Error ? checkpointErrorText(err.message) : 'Could not update step.',
      }));
      return false;
    } finally {
      setBusyStepKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }, [tickStepMutation, planView?.dbId]);

  const runCheck = useCallback(async (checkpointKey: string) => {
    setBusyStepKeys((prev) => new Set(prev).add(checkpointKey));
    setStepErrors((prev) => {
      if (!prev[checkpointKey]) return prev;
      const next = { ...prev };
      delete next[checkpointKey];
      return next;
    });
    try {
      await runCheckMutation.mutateAsync({ key: checkpointKey });
      return true;
    } catch (err) {
      setStepErrors((prev) => ({
        ...prev,
        [checkpointKey]: err instanceof Error ? err.message : 'Check failed.',
      }));
      return false;
    } finally {
      setBusyStepKeys((prev) => {
        const next = new Set(prev);
        next.delete(checkpointKey);
        return next;
      });
    }
  }, [runCheckMutation]);

  return useMemo(
    () => ({ planDbId: planView?.dbId, answerDecision, decisionErrors, toggleStep, setNow, nowKeys, nowKey, runCheck, busyStepKeys, stepErrors }),
    [planView?.dbId, answerDecision, decisionErrors, toggleStep, setNow, nowKeys, nowKey, runCheck, busyStepKeys, stepErrors],
  );
}
