/**
 * @module shared/events
 * Typed events carried over the server's multiplexed EventBus SSE stream (`GET /api/events`).
 * Shared by the backend and the screens so both agree on event names and payload shapes.
 */

export const APP_EVENT_KINDS = [
  'conversations',
  'terminals',
  'workspaces',
  'attention',
  'services',
  'workrooms',
  'line-notes',
  'test-turn',
  'board',
  'plan',
  'files',
  'commits',
] as const;

export type AppEventKind = (typeof APP_EVENT_KINDS)[number];

export interface AppEvent {
  type: AppEventKind;
  /** Workspace id (folder/branch name) when scoped to one workspace; omitted for global changes. */
  workspace?: string;
  /** Monotonic server sequence number, also sent as the SSE event id. */
  seq: number;
  timestamp: string;
}

export type WorkspaceWakeKind =
  | 'screen'
  | 'board'
  | 'plan'
  | 'commits'
  | 'files'
  | 'question'
  | 'answered'
  | 'db'
  | 'line-notes'
  | 'test-turn'
  | 'services';
