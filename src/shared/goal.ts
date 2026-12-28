/**
 * @module shared/goal
 * Shared API contracts for the desktop Goal page: per-step actor attribution
 * (`GET /api/workspace/:id/plan/actors`) and workspace agent-to-agent messages
 * + limit handovers (`GET /api/workspace/:id/conversation/agent-messages`).
 */

/** Who finished a ticked step, and which agents currently claim an open step. */
export interface StepActorInfo {
  /** Normalized actor who ticked the step (e.g. `claude`, `codex`, `user`, `ai`). */
  doneBy?: string;
  /** ISO timestamp when the step was ticked. */
  doneAt?: string;
  /** Non-user agents whose most recent `now` claim within 24 hours points at this open step. */
  agents?: string[];
}

/** Response for `GET /api/workspace/:id/plan/actors`. */
export interface PlanStepActorsResponse {
  /** Keyed by step id (`s...`). Empty for legacy file-based plans without a workspace DB. */
  steps: Record<string, StepActorInfo>;
}

/** One agent-to-agent message, waiting/paused hop, or limit handover shown on the Goal page. */
export interface WorkspaceAgentMessage {
  /** Stable id (`entryId` for delivered messages/handovers, `hopId` for pending/denied hops). */
  id: string;
  roomId: string;
  roomTitle: string;
  shownRoom: boolean;
  kind: 'message' | 'waiting' | 'handover';
  from: string;
  fromHarness?: string;
  to: string;
  toHarness?: string;
  text: string;
  /** Epoch ms (`createdAt`); null only for legacy persisted hops saved before timestamps existed. */
  at: number | null;
  exchangeId?: string;
  reason?: 'ask' | 'hop-limit';
  status?: 'delivered' | 'waiting' | 'denied' | 'cancelled';
  /** For `kind === 'handover'`, e.g. `"five-hour limit"`. */
  limitLabel?: string;
}

/** Response for `GET /api/workspace/:id/conversation/agent-messages`. */
export interface WorkspaceAgentMessagesResponse {
  /** Chronological (oldest first; items without `at` sorted stably at the end of their room). */
  items: WorkspaceAgentMessage[];
  /** Number of currently waiting (`status === 'waiting'`) hops across workspace rooms. */
  waitingCount: number;
  /** Active exchange hop state for the workspace's currently shown room, if any. */
  activeExchange: {
    roomId: string;
    exchangeId: string;
    hopsUsed: number;
    hopLimit: number;
    paused: boolean;
  } | null;
}
