/**
 * @module core/plan/plan-batch-schema
 * Pure Zod schema for atomic plan/board batch operations, kept separate from
 * I/O handlers so MCP tool registration avoids loading workspace/Git modules.
 */

import { z } from 'zod';
import { OP_FIELDS } from '../workspace-db/index.js';

export const planBatchSchema = z.object({
  ops: z.array(z.unknown()).describe(`All or none. Ops: ${Object.keys(OP_FIELDS).join(', ')}. Use ids from read_plan or ctxspace plan.`),
  ifRevision: z.number().int().nonnegative().optional().describe('Refuse if the workspace revision has changed since you read it.'),
  dbId: z.string().min(1).optional().describe('The dbId from your read. Required with ifRevision or any row rev.'),
  requestId: z.string().optional().describe('Use the same id and batch when retrying a request whose result you did not receive.'),
}).strict();
