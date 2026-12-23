import type { StorageAdapterMeta } from '../../shared/setup.js';
export type { AdapterConfigField, StorageAdapterMeta } from '../../shared/setup.js';

/**
 * @module core/ports/storage
 * Storage Port defining the interface for workspace document persistence.
 *
 * Adapters implement this interface to provide different storage backends.
 * Each adapter is self-describing via the `meta` property, which enables
 * automatic discovery in CLI, GUI, and plugin systems.
 */

export interface StoragePort {
  /** Adapter metadata — who am I, what do I need? */
  readonly meta: StorageAdapterMeta;

  /** Called once after registration with the user's per-adapter settings. */
  configure?(settings: Record<string, unknown>): void;

  /** Writes a workspace context/metadata document. */
  writeWorkspaceFile(workspacePath: string, featureId: string, filename: string, content: string): Promise<void>;

  /** Reads a workspace context/metadata document. */
  readWorkspaceFile(workspacePath: string, featureId: string, filename: string): Promise<string>;

  /** Checks if a workspace context/metadata document exists. */
  workspaceFileExists(workspacePath: string, featureId: string, filename: string): Promise<boolean>;

  /**
   * Removes one workspace document; a document that does not exist is not an error. Optional: an
   * adapter without it keeps retired documents, and callers must cope with that.
   */
  deleteWorkspaceFile?(workspacePath: string, featureId: string, filename: string): Promise<void>;

  /** Resolves the human-readable path or link to the workspace document for the AI assistant. */
  resolveWorkspaceFileUrl(workspacePath: string, featureId: string, filename: string): string;

  /** Writes a per-repo base document that outlives any one feature workspace. */
  writeBaseFile(workspacePath: string, repoName: string, filename: string, content: string): Promise<void>;

  /** Reads a per-repo base document. */
  readBaseFile(workspacePath: string, repoName: string, filename: string): Promise<string>;

  /** Checks if a per-repo base document exists. */
  baseFileExists(workspacePath: string, repoName: string, filename: string): Promise<boolean>;

  /** Resolves the human-readable path or link to the base document. */
  resolveBaseFileUrl(workspacePath: string, repoName: string, filename: string): string;

  /** Cleanly deletes all workspace-specific documents from the storage backend. */
  deleteWorkspace(workspacePath: string, featureId: string): Promise<void>;
}
