/**
 * @module core/plan/work-guidance-schemas
 * Pure Zod schemas and constants for work guidance and source documents.
 * Kept free of I/O imports so MCP tool registration does not pull in workspace,
 * Git, or storage modules before a tool is invoked.
 */

import { z } from 'zod';
import type { WorkDocument, WorkGuidance } from '../../shared/documents.js';

export const workTypes = ['bug', 'feature', 'performance', 'refactor', 'rewrite'] as const;
export const workSizes = ['small', 'standard', 'epic'] as const;
export const workStages = ['investigate', 'design', 'implement', 'verify', 'review', 'release'] as const;
export const documentRoles = ['requirements', 'design', 'evidence', 'reference'] as const;
export const documentStatuses = ['draft', 'approved', 'superseded'] as const;

const scopeSchema = z.object({ milestoneId: z.string().min(1).optional(), project: z.boolean().optional() })
  .refine((scope) => !scope.project || !scope.milestoneId, 'Choose project or milestone scope, not both.');

export const documentMetadataSchema = z.object({
  title: z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/),
  role: z.enum(documentRoles),
  status: z.enum(documentStatuses).default('draft'),
  scope: scopeSchema.default({}),
  summary: z.string().trim().max(4000).default(''),
});

const documentSchema = documentMetadataSchema.extend({
  id: z.string().uuid(),
  filename: z.string().regex(/^contextspace-document-[a-f0-9-]+\.md$/).optional(),
  url: z.string().url().refine((url) => ['http:', 'https:'].includes(new URL(url).protocol)).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
}).refine((doc) => Boolean(doc.filename) !== Boolean(doc.url), 'A source must have exactly one stored document or link.') satisfies z.ZodType<WorkDocument>;

const assignmentSchema = z.object({
  stage: z.enum(workStages).default('investigate'),
  objective: z.string().trim().max(4000).default(''),
  expectedOutput: z.string().trim().max(2000).default(''),
  stopCondition: z.string().trim().max(2000).default(''),
  milestoneId: z.string().min(1).optional(),
});

export const guidanceSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  workType: z.enum(workTypes),
  size: z.enum(workSizes),
  assignment: assignmentSchema,
  documents: z.array(documentSchema).max(100),
}) satisfies z.ZodType<WorkGuidance>;

export const guidanceUpdateSchema = guidanceSchema.pick({ revision: true, workType: true, size: true, assignment: true });

export const documentInputSchema = documentMetadataSchema.extend({
  // Text is saved intact. Links are references, never automatically fetched.
  content: z.string().max(500_000).optional(),
  filename: z.string().max(200).optional(),
  url: z.string().url().optional(),
}).refine((input) => (input.content !== undefined) !== (input.url !== undefined), 'Provide a text document or a link.');
