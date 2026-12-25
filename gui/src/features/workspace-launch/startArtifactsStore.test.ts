import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { watchWorkspaceCreationCompletion } from '../../lib/api/useCreationStream.js';
import { withLink } from './startArtifacts.js';
import { addArtifactsWhenCreated, startArtifactsStore } from './startArtifactsStore.js';

vi.mock('../../lib/api/useCreationStream.js', () => ({ watchWorkspaceCreationCompletion: vi.fn() }));
const watch = vi.mocked(watchWorkspaceCreationCompletion);
const end = (status: 'completed' | 'failed' | 'unknown') => watch.mock.lastCall![2]!(status);
const jobs = () => startArtifactsStore.snapshot();

let add: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  watch.mockClear();
  add = vi.spyOn(startArtifactsStore, 'add').mockResolvedValue();
  addArtifactsWhenCreated('invoices', withLink([], 'https://example.com/a'), new QueryClient());
});
afterEach(() => {
  startArtifactsStore.drop('invoices');
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('holds the artifacts while the workspace is created, so closing the page can warn', () => {
  expect(jobs()).toMatchObject([{ workspaceId: 'invoices', running: true, creating: true }]);
  end('completed');
  expect(add).toHaveBeenCalledWith('invoices', expect.any(Array));
});

it('sends nothing when the workspace was not created', () => {
  end('failed');
  expect(jobs()).toEqual([]);
  expect(add).not.toHaveBeenCalled();
});

it('looks again when the connection is lost, and tries to add them after the last look', () => {
  for (let look = 1; look < 5; look += 1) {
    end('unknown');
    expect(add).not.toHaveBeenCalled();
    expect(jobs()).toHaveLength(1);
    vi.advanceTimersByTime(3000);
    expect(watch).toHaveBeenCalledTimes(look + 1);
  }
  end('unknown');
  expect(add).toHaveBeenCalledTimes(1);
});
