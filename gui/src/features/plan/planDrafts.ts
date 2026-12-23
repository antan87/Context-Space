export type { DraftPreview as PlanDraftPreview } from '../../../../src/shared/plan.js';

export const planDraftsKey = (workspace: string) => ['plan-drafts', workspace] as const;

export interface PlanDraft {
  digest: string;
  file: 'PLAN.md' | 'contextspace-data.json';
  at: string;
}
export interface PlanDraftList { drafts: PlanDraft[] }

