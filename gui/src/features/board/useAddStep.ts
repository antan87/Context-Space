/** Adding a step to the Area that is open: the line that was typed, and what went wrong with it. */

import { useCallback, useRef, useState } from 'react';
import { useChangePlanFile } from '../plan/planFile.js';
import type { BoardArea } from './areas/types.js';

export type AddStep = ReturnType<typeof useAddStep>;

export function useAddStep(workspaceId: string) {
  const changePlan = useChangePlanFile(workspaceId);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);

  const begin = () => {
    changePlan.beginAdd();
    setOpen(true);
    setError(null);
  };
  const close = useCallback(() => {
    setOpen(false);
    setText('');
    setError(null);
  }, []);
  const submit = async (area: BoardArea) => {
    const step = text.trim();
    if (!step || changePlan.isPending || submitting.current) return;
    submitting.current = true;
    setError(null);
    try {
      const checkpoint = area.checkpointKey ?? (area.data.kind === 'checkpoint' ? area.id.replace(/^area:checkpoint:|^checkpoint:/, '') : undefined);
      await changePlan.mutateAsync({ type: 'add', step, ...(checkpoint ? { checkpoint } : {}) });
      setText('');
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add step.');
    } finally {
      submitting.current = false;
    }
  };

  return { open, text, setText, error, pending: changePlan.isPending, begin, close, submit };
}
