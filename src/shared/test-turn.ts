/** @module shared/test-turn What the server tells the screens about full test runs that take turns. */

/** The run that has the turn. Other workspaces see this, so it holds no command and no path. */
export interface TestTurnHolder {
  /** Folder name of its workspace. */
  workspace: string;
  /** ISO time it began. */
  since: string;
}

export interface WaitingTestRun {
  id: string;
  /** The repositories it will test. */
  repos: string[];
  /** ISO time it began to wait. */
  since: string;
}
