import { useCallback, useRef, useState } from 'react';
import type { GoToFileChoice, GoToFileEntry } from '../../features/go-to-file/index.js';
import type { PullRequestJump, ShownPullRequest } from '../../features/pulls/PullRequestsView.js';
import { openCodeWindow, useCodeWindowFile } from '../../features/workspace-shell/openRequests.js';
import { repoName } from '../../lib/status.js';
import type { Feature } from '../../types.js';

/** The Pull requests view's PR, the last PR file it showed, and a Go to file jump for it: all for one work. */
interface PrTrack { ws: string; shown: ShownPullRequest | null; lastFile: GoToFileEntry | null; jump: PullRequestJump | null }

/** Go to file (Ctrl+P): the file it starts at, and where a chosen file opens: in the pull request on screen when it is part of it, else in Review. */
export function useGoToFile({ workspace, repositories, onPulls, reviewOpen }: {
  workspace: Feature;
  repositories: readonly { name: string; path: string }[] | undefined;
  /** The Pull requests view is open. */
  onPulls: boolean;
  reviewOpen: boolean;
}) {
  const ws = workspace.branchName;
  const reviewFile = useCodeWindowFile(ws);
  const [openSeq, setOpenSeq] = useState(0);
  // What the Pull requests view shows, kept with the work it belongs to: another work never reads it. (Not reset in an
  // effect: the new work's view tells its PR first, and a reset after that would wipe it.)
  const [track, setTrack] = useState<PrTrack | null>(null);
  const mine = track?.ws === ws ? track : null;
  const shown = mine?.shown ?? null;
  const jumps = useRef(0);

  const inReview: GoToFileEntry | null = reviewFile ? { repo: reviewFile.repoName, path: reviewFile.file } : null;
  const inPull: GoToFileEntry | null = onPulls && shown?.currentFile ? { repo: shown.repo, path: shown.currentFile } : null;
  return {
    openSeq,
    open: useCallback(() => setOpenSeq((seq) => seq + 1), []),
    /** The file on screen, or the last one that was. */
    startAt: (reviewOpen ? inReview ?? inPull : inPull ?? inReview) ?? mine?.lastFile ?? null,
    jump: mine?.jump ?? null,
    onShownPull: useCallback((next: ShownPullRequest | null) => setTrack((before) => {
      const same = before?.ws === ws ? before : null;
      return {
        ws,
        shown: next,
        lastFile: next?.currentFile ? { repo: next.repo, path: next.currentFile } : same?.lastFile ?? null,
        // A jump is for the PR on screen: once none is (the view left, or shows an error), it is done with.
        jump: next ? same?.jump ?? null : null,
      };
    }), [ws]),
    choose: useCallback(({ repo, path, line, opener }: GoToFileChoice) => {
      if (onPulls && !reviewOpen && shown?.repo === repo && shown.files.includes(path)) {
        jumps.current += 1;
        const jump: PullRequestJump = { repo, number: shown.number, path, line, seq: jumps.current };
        setTrack((before) => (before?.ws === ws ? { ...before, jump } : before));
        return;
      }
      const repoPath = repositories?.find(({ name }) => name === repo)?.path ?? workspace.repos.find((one) => repoName(one) === repo) ?? '';
      openCodeWindow(ws, { file: { repoName: repo, repoPath, file: path, line }, opener });
    }, [ws, workspace.repos, repositories, onPulls, reviewOpen, shown]),
  };
}

export type GoToFile = ReturnType<typeof useGoToFile>;
