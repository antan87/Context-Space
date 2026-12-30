/**
 * @module core/workspace-db
 * The workspace database: the Board's plan, cards, links and history in one SQLite file, in a shape AIs can read.
 * This index is the only import other code uses; the files beside it are private to the module.
 *
 * New workspaces start on the database, and `ctxspace plan migrate` (core/migration/plan-migrate) moves file-backed workspaces
 * into it. The app (`core/database/workspace-db-app`, `core/plan/plan-db-app`, `core/board/board-db-app`), CLI (`ctxspace plan`,
 * `ctxspace news`, `ctxspace note`), and MCP (`read_plan`, `change_plan`, `board_*`) all read and write it.
 */

export { openWorkspaceDb, openWorkspaceDbAsync, createWorkspaceDb, dbFilePath, getMeta, setMeta, readRevision, readDbId, beginImmediate, commitTransaction, withSnapshot, readWithRetry, validateWorkspaceSchema, WORKSPACE_MARKER, SCHEMA_VERSION, SERVER_BUSY_MS, CLI_BUSY_MS } from './connection.js';
export type { WorkspaceDb, OpenOptions, BusyMode } from './connection.js';
export { WorkspaceDbError, isBusyError } from './errors.js';
export type { WorkspaceDbErrorCode } from './errors.js';
export { TABLES, schemaText, createStatements } from './definitions.js';
export type { TableDef, ColumnDef } from './definitions.js';
export { newId, KIND_LETTER, ID_PATTERN } from './ids.js';
export { answerHeld, applyBatch, actorName, pruneHistory, readRequestReplay } from './batch.js';
export type { BatchInput, BatchResult, Issue } from './batch.js';
export type { Op, IssueCode } from './ops.js';
export { OP_FIELDS, MARKS_HELP, LIMITS } from './ops.js';
export { ASK_FIRST, SAID_ON_BOARD, SITTING_MS, askFirstNote, needsAsking, readAskFirst, readAsksSeq, readHeld, saysTheSame, writeAskFirst } from './ask-first.js';
export type { AskFirst, HeldChange, ToAsk } from './ask-first.js';
export { undo } from './undo.js';
export type { UndoResult } from './undo.js';
export { startCheckRun, finishCheckRun, listCheckRuns } from './check-runs.js';
export type { CheckRun } from './check-runs.js';
export {
  getRevision, listBlocks, getBlock, getItem, listCards, getCard, cardFromRow, listLinks, listPositions, getNow, listChanges,
} from './reads.js';
export type { PlanBlock, ItemView, Card, Link, ChangeEntry, Position } from './reads.js';
export { planView } from './view.js';
export type { PlanViewOptions } from './view.js';
export { exportPlanMarkdown, exportPlan, exportDigest, importPlanText } from './plan-io.js';
export { HEADER_LINE } from './plan-text.js';
export type { PlanExport, ImportResult } from './plan-io.js';
export { stripExport, bodyOf, parsePlanText, parseDetail, stepMarks, MARK_FIELDS } from './plan-text.js';
export type { StepMarks } from './plan-text.js';
export type { ChangedRow } from './store.js';
export { runQuery, checkQueryText, QUERY_MAX_ROWS, QUERY_TIMEOUT_MS } from './query.js';
export type { QueryResult, QueryOptions } from './query.js';
export { maybeBackup, restoreBackup, restoreBackupAsync, listBackups, backupsDir, localDay, BACKUPS_KEPT } from './backup.js';
export type { BackupResult, RestoreResult } from './backup.js';
export { exportPortableSnapshot } from './snapshot.js';
export type { SnapshotOptions } from './snapshot.js';
export { importLegacyData } from './legacy-import.js';
export type { LegacyData, LegacyCard, LegacyLink, LegacyCheck, LegacyImportResult, Unmapped, UnmappedWhat, Resolved } from './legacy-import.js';
export { readImportRecord, writeImportRecord } from './import-record.js';
export type { DbImportRecord } from './import-record.js';
