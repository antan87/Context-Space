/** Query key for the workspace file listing, shared by documents, the Board and the live feed. */
export const workspaceFilesKey = (workspace: string | null) => ['workspace-files', workspace] as const;
