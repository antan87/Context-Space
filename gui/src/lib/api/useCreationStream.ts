import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

import { API_BASE } from '../apiBase.js';
import type { CreationStep } from '../../../../src/shared/setup.js';
export type { CreationStep } from '../../../../src/shared/setup.js';

/**
 * Watches a workspace-creation SSE stream after the user leaves the New workspace
 * page so Home refreshes as soon as the job reaches a terminal state (reusing the
 * same transient-error tolerance as `useCreationStream`). `onEnd` hears how it ended: 'unknown' when the
 * stream was lost, which says nothing about the workspace.
 */
export function watchWorkspaceCreationCompletion(
  jobId: string,
  queryClient: QueryClient,
  onEnd?: (status: 'completed' | 'failed' | 'unknown', workspaceId?: string) => void,
): () => void {
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['workspaces'] });
    void queryClient.invalidateQueries({ queryKey: ['workspaces-status'] });
  };
  if (typeof EventSource === 'undefined') {
    invalidate();
    onEnd?.('unknown');
    return () => {};
  }

  const source = new EventSource(
    `${API_BASE}/api/workspace/create-stream/${encodeURIComponent(jobId)}`,
  );
  let closed = false;
  let errorCount = 0;

  const finish = (status: 'completed' | 'failed' | 'unknown', workspaceId?: string) => {
    if (closed) return;
    closed = true;
    source.close();
    invalidate();
    onEnd?.(status, workspaceId);
  };

  source.addEventListener('progress', (event) => {
    if (closed) return;
    errorCount = 0;
    try {
      const data = JSON.parse(String((event as MessageEvent).data)) as { status?: string; feature?: { id?: string } };
      if (data.status === 'completed' || data.status === 'failed') {
        finish(data.status, data.feature?.id);
      }
    } catch {
      // Malformed frame — keep listening.
    }
  });

  source.onerror = () => {
    if (closed) return;
    errorCount += 1;
    if (source.readyState !== EventSource.CLOSED && errorCount < 5) return;
    finish('unknown');
  };

  return () => {
    if (closed) return;
    closed = true;
    source.close();
  };
}

export interface CreationProgress {
  status: 'idle' | 'running' | 'completed' | 'failed' | 'unavailable';
  steps: CreationStep[];
  error?: string;
  workspacePath?: string;
  workspaceId?: string;
}

const IDLE: CreationProgress = { status: 'idle', steps: [] };

/**
 * Subscribes to the workspace-creation SSE stream for a job and exposes its
 * live step progress. Invalidates the workspace queries when the job ends.
 */
export function useCreationStream() {
  const [progress, setProgress] = useState<CreationProgress>(IDLE);
  const sourceRef = useRef<EventSource | null>(null);
  const activeJobIdRef = useRef<string | null>(null);
  const queryClient = useQueryClient();

  const close = useCallback(() => {
    sourceRef.current?.close();
    sourceRef.current = null;
    activeJobIdRef.current = null;
  }, []);

  useEffect(() => close, [close]);

  const start = useCallback(
    (jobId: string) => {
      if (sourceRef.current && activeJobIdRef.current === jobId) return;

      close();
      activeJobIdRef.current = jobId;
      setProgress({ status: 'running', steps: [] });

      const source = new EventSource(
        `${API_BASE}/api/workspace/create-stream/${encodeURIComponent(jobId)}`,
      );
      sourceRef.current = source;

      let errorCount = 0;
      source.addEventListener('progress', (event) => {
        if (sourceRef.current !== source) return;

        // Any successful frame proves the connection healed — reset the
        // failure budget so long jobs survive repeated idle-timeout drops.
        errorCount = 0;
        try {
          const data = JSON.parse((event as MessageEvent).data);
          setProgress({
            status: data.status === 'completed' || data.status === 'failed' ? data.status : 'running',
            steps: data.steps ?? [],
            error: data.error,
            workspacePath: data.workspacePath,
            workspaceId: data.feature?.id ?? jobId,
          });
          if (data.status === 'completed' || data.status === 'failed') {
            close();
            queryClient.invalidateQueries({ queryKey: ['workspaces'] });
            queryClient.invalidateQueries({ queryKey: ['workspaces-status'] });
          }
        } catch {
          // Malformed frame — keep listening.
        }
      });

      source.onerror = () => {
        if (sourceRef.current !== source) return;

        // EventSource reconnects automatically, and on reconnect the server
        // replays the job's CURRENT state as the initial frame — so transient
        // drops self-heal (errorCount resets on every received frame). Give up
        // when the browser has permanently closed the connection (e.g. the
        // finished job was evicted server-side and the endpoint now 404s), or
        // after repeated failures with no successful frame in between.
        errorCount += 1;
        if (source.readyState !== EventSource.CLOSED && errorCount < 5) return;
        setProgress((prev) =>
          prev.status === 'running'
            ? {
                ...prev,
                status: 'unavailable',
                error: prev.error ?? 'Unable to reconnect to the creation stream. The workspace may still have been created.',
              }
            : prev,
        );
        close();
        queryClient.invalidateQueries({ queryKey: ['workspaces'] });
        queryClient.invalidateQueries({ queryKey: ['workspaces-status'] });
      };
    },
    [close, queryClient],
  );

  const reset = useCallback(() => {
    close();
    setProgress(IDLE);
  }, [close]);

  return { progress, start, reset };
}
