/** Shared factual inventory for the local guide and support-report exclusions. */
export interface DataClass {
  id: string;
  title: string;
  owner: string;
  storage: string;
  network: string;
  retention: string;
  controls: string;
  recovery: string;
}

export const DATA_INVENTORY: readonly DataClass[] = [
  {
    id: 'repositories', title: 'Repositories and worktrees', owner: 'You and Git',
    storage: 'Your source repositories and the workspace’s isolated Git worktrees.',
    network: 'Git fetch, pull and push contact the configured remote. Tools you run can send repository content to their providers.',
    retention: 'Git and filesystem lifetime. Removing a workspace force-removes its worktrees and workspace folder, including uncommitted work there. Archiving removes clean worktrees whose work is merged (or pushed when --park is passed, which keeps the branch), and can delete eligible merged local branches created by the workspace unless --keep-branches is passed (or matching remote branches with --delete-remote-branches).',
    controls: 'Source repositories outside the workspace remain. Deletion does not erase Git remotes or other clones.',
    recovery: 'Back up repository code and uncommitted work separately. A support report is not a code backup.',
  },
  {
    id: 'authored-context', title: 'Briefs, assignments, plan and board', owner: 'ContextSpace, authored by you and collaborating assistants',
    storage: 'Database-backed workspaces (new local workspaces and workspaces moved with ctxspace plan migrate) store the plan, board cards (including commit notes), links, canvas positions, the active Now step, verification check runs, change history (newest 5,000 rows plus all rows from the last 30 days), request idempotency keys (7 days), and ctxspace news seen/pending records in .contextspace/workspace.db (plus .contextspace/workspace.db-journal and .contextspace/workspace-db-switch.json, ignored via .contextspace/.gitignore). They publish read-only PLAN.md exports and portable contextspace-data.json snapshots holding the plan (blocks, decisions, and checks), cards, and links—omitting canvas positions, the active Now step, per-row rev, change history, seen state, drafts, and check runs (last 5 exports per file tracked in exports). Unaccepted PLAN.md hand-edits and incoming contextspace-data.json snapshots are saved under .contextspace/drafts/ first: when an incoming snapshot’s base is proven and automatic merge succeeds, its draft record is marked imported while the saved copy remains on disk, whereas pending drafts (unaccepted PLAN.md hand-edits, managed pulls when local plan files also changed, or snapshots with an unconfirmed base or merge conflict) wait for ctxspace plan import / discard. ContextSpace filters .contextspace/drafts/ out of its own managed artifact commits, while manual git add depends on ignore rules (.contextspace/.gitignore written by migration, though older migrations may lack it, and best-effort .git/info/exclude written only when .git is a directory, skipping .git files and write failures). Workspaces also keep up to 7 verified daily SQLite backups in .contextspace/backups/workspace-YYYY-MM-DD.db (first attempted on migration and scheduled asynchronously after committed plan/board batches, imports, or Undo—not standalone ctxspace plan check verification writes; at most one backup is written per local day, so later edits on the same day do not overwrite or refresh that day’s copy), and store reversible pre-migration archives in .contextspace/archive/pre-db-*. Legacy file-backed workspaces and plugin adapters keep PLAN.md (with .contextspace/plan-seen.json, the last 300 changes in .contextspace/plan-changes.jsonl, and .contextspace/plan-now.json), contextspace-board.json (with the last 300 changes in .contextspace/board-changes.jsonl), and .contextspace/seen.json (up to 20 readers, 500 knowledge IDs, 1,000 document records, and 500 commit notes). Across both modes, the workspace keeps manifest, contextspace-work.json, contextspace-document-*.md, explain/*.md, .contextspace/line-notes.json, .contextspace/artifact-authors.json, .contextspace/board-events.jsonl (rotates past 512 KiB keeping one .1 file; screens ignore lines older than 24 hours), .contextspace/screen-events.jsonl (rotates past 2 MiB keeping one .1 file; 24-hour replay window), and any archived legacy planning files in .contextspace/archive/.',
    network: 'Local storage by default. Reading context with an assistant can send it through that assistant. Link attachments store the URL; viewing external links contacts their destination. Plugin adapters may use a remote store.',
    retention: 'No automatic expiry for authored briefs, source documents, or current plan and board items. Database workspaces keep the newest 5,000 history rows plus 30 days of changes, 7 days of request idempotency records, the last 5 exports per file, and up to 7 daily SQLite backups (at most one per local calendar day, so edits after that day’s backup is written are not added to that day’s copy); file-backed workspaces keep the last 300 entries in plan-changes.jsonl and board-changes.jsonl. Deleting a workspace removes its local folder, .contextspace/workspace.db, and backups; archiving keeps them readable. Active project-source owners cannot be deleted until sources are migrated or superseded.',
    controls: 'Manage sources, plan, and board through Plan/Board in the app, ctxspace plan, or MCP (read_plan, change_plan, board_*). In database-backed workspaces, manage drafts via ctxspace plan drafts/import/discard, recover a missing database from backup via ctxspace plan migrate --from-backup <name> (while core restoreBackup / restoreBackupForApp restore over an existing database), and undo migration via ctxspace plan restore <archive>. Shared project sources remain owned by their originating workspace; superseding a source does not erase its content.',
    recovery: 'Database-backed workspaces attempt a first daily SQLite backup on migration and schedule one asynchronously after committed plan/board batches, imports, or Undo—not standalone ctxspace plan check verification writes—keeping up to 7 verified backups in .contextspace/backups/workspace-YYYY-MM-DD.db (at most one copy per local day, so a day with only standalone check runs may have no daily backup, and later same-day edits do not refresh an existing day’s backup). They also keep replaced databases in .contextspace/archive/replaced/ (or .replaced-*), keep pre-migration archives in .contextspace/archive/pre-db-* for byte-identical ctxspace plan restore <archive>, and write portable Git snapshots to contextspace-data.json plus PLAN.md exports. Normal contextspace-data.json snapshots capture the plan (blocks, decisions, and checks), cards, and links, and omit canvas positions, the active Now step, per-row rev, change history, seen state, drafts, and check runs. Legacy file-backed workspaces and plugin adapters rely on your repository/external backups alongside PLAN.md, contextspace-board.json, contextspace-work.json, and original documents.',
  },
  {
    id: 'chat-alerts', title: 'Chat alerts', owner: 'ContextSpace, partly in the app’s browser storage',
    storage: 'When an agent asks for your attention, its question is added to the workspace chat ledger (.contextspace/chat.jsonl). The app keeps, per workspace, the id of the newest request you have already seen in local browser storage.',
    network: 'Not sent anywhere by ContextSpace. The seen record lives in the browser profile of the app or browser that you use, not in the workspace folder.',
    retention: 'The ledger has no automatic expiry. A request older than 24 hours raises no alert. The seen record remembers the 200 most recent workspaces.',
    controls: 'Open the chat or dismiss the alert to mark a request seen. Clearing the site data of the app or browser forgets what you have seen, so a request from the last 24 hours can alert again. If storage is blocked, alerts still work for the open session.',
    recovery: 'The seen record is not a backup and is not in exports or support reports. The ledger is part of the workspace.',
  },
  {
    id: 'unsaved-drafts', title: 'Unsaved brief and document drafts', owner: 'ContextSpace, in browser storage and local profile storage',
    storage: 'While you edit a work brief, the app keeps unsaved assignment, milestone and delivery-notes edits in local browser storage, per workspace, and a half-filled Add source document form, which can hold pasted text, in session storage. Separately, the document editor keeps unsaved edits to workspace documents locally under <brand-home>/document-drafts/<workspaceHash>/<documentHash>.json (0700 folders, 0600 files, 2 MiB limit per draft), outside workspace folders, Git, document catalogs, and support reports.',
    network: 'Not sent anywhere by ContextSpace. Browser drafts stay in the app or browser profile; local document drafts stay under <brand-home>/document-drafts/ on this machine.',
    retention: 'Browser brief drafts are removed when you save or discard, and unread ones expire after 30 days; an Add source document draft ends when its window closes. Saving or discarding a document editor draft clears its text and writes a deletion tombstone without draft content (retaining metadata such as document path, timestamp, and draftRevision) so stale windows cannot resurrect discarded edits. Deleting a workspace does not automatically remove its files in <brand-home>/document-drafts/.',
    controls: 'Save or discard unsaved changes in Plan or the document viewer. Clearing browser site data removes browser drafts; remove files under <brand-home>/document-drafts/ directly to delete local document drafts. If browser storage is blocked or full, brief drafts stay in the open page only and the page says they were not kept.',
    recovery: 'Drafts are working state, not a backup and not in exports or support reports. Save the brief or document to persist your work.',
  },
  {
    id: 'knowledge', title: 'Workspace and repository knowledge', owner: 'ContextSpace, authored by you',
    storage: 'Workspace knowledge in the workspace. With the local adapter, repository base knowledge is in the brand home under base/<repository>/, keyed by origin URL (or checkout path without a remote) and shared by every workspace with that repository. Older .contextspace/base/<repo>/ and legacy .nexusflow copies are merged in once and kept.',
    network: 'The local adapter does not upload knowledge. Assistants reading it and optional Workroom publication have separate sharing boundaries.',
    retention: 'No automatic expiry. Deleting or archiving a workspace keeps repository base knowledge; deleting it removes that workspace’s own knowledge.',
    controls: 'Knowledge commands and the Knowledge view manage entries. Base knowledge belongs to the repository, not to one workspace.',
    recovery: 'Preserve workspace knowledge and the brand-home base/ folder, including adapter-managed copies.',
  },
  {
    id: 'lifecycle', title: 'Milestones and verification history', owner: 'ContextSpace',
    storage: 'Database-backed workspaces store checkpoint check runs (check_runs) in .contextspace/workspace.db. Workspace lifecycle state, legacy file-backed checkpoint proof (planChecks / planEvidence), and workspaceDb migration metadata live in .contextspace/state.json (with pre-migration archive manifests in .contextspace/archive/pre-db-*).',
    network: 'Stored locally. Verification executes your configured commands, which can access the network.',
    retention: 'No automatic expiry of stored state. New verification can replace prior evidence; workspace deletion removes the local database and state file, archiving keeps them.',
    controls: 'Edit milestones through Plan or the lifecycle commands (ctxspace plan check / done and ctxspace verify). Passing checks describe the tested code and must be rerun after changes.',
    recovery: 'Retain authored milestone state alongside .contextspace/workspace.db (or .contextspace/state.json in legacy file-backed workspaces). Imported legacy verification stays historical evidence until checks are rerun in the database.',
  },
  {
    id: 'configuration', title: 'Preferences, projects and schedules', owner: 'ContextSpace',
    storage: 'Brand home: config.json, projects.json, schedules.json and categories.json. Adapter settings can contain private values.',
    network: 'Saving local preferences is local. Enabled schedules run configured tools; plugins/adapters can have their own network behavior.',
    retention: 'No automatic expiry. These global stores remain when an individual workspace is deleted.',
    controls: 'Settings, Projects and schedule commands manage this data. Disable a schedule before moving or recovering its workspace.',
    recovery: 'Do not share a raw configuration directory. Reconfigure credentials separately.',
  },
  {
    id: 'resources', title: 'Skills, agents and workflows', owner: 'You and resource authors',
    storage: 'Global resource catalogs, workspace materializations and Workroom review caches.',
    network: 'Importing or downloading from a remote source contacts that source. Publishing a Workroom resource shares its selected package; applying it is a separate review action.',
    retention: 'Catalog and cache copies persist until removed. Host purge cannot recall packages already downloaded by collaborators.',
    controls: 'Manage catalogs and workspace selections through Resources. Review definitions and files before applying a shared version.',
    recovery: 'Keep user-authored definitions and required payloads with their version/digest references.',
  },
  {
    id: 'chat', title: 'ContextSpace chat and approvals', owner: 'ContextSpace',
    storage: 'Brand home nexusflow.db; JSON and .bak fallback without SQLite. Workspace chat ledger: .contextspace/chat.jsonl (legacy supported).',
    network: 'Sending a prompt starts or resumes the selected assistant, which uses its provider configuration. Local history display is separate from execution.',
    retention: 'No automatic expiry. Clearing a chat deletes its stored thread/turns, not approval records or external-tool history. Workspace deletion does not clear the global chat store.',
    controls: 'Clear-chat controls affect the ContextSpace conversation. The workspace ledger and global database are different stores; no unified purge control is provided.',
    recovery: 'Not included in support reports. General conversation recovery is not provided by Workroom export.',
  },
  {
    id: 'external-history', title: 'Assistant-owned history', owner: 'Your assistant tools',
    storage: 'Tool-specific homes, such as Claude projects, Codex sessions, Copilot’s session store and other supported session sources; tool environment overrides apply.',
    network: 'Discovery reads local history. Resume/launch delegates to the selected assistant and its configured provider. Tool retention and sharing settings apply.',
    retention: 'Controlled by each tool. ContextSpace workspace removal and clear-chat do not delete the source histories.',
    controls: 'Use the original tool to manage its history, credentials and retention.',
    recovery: 'Back up or export through the original tool. ContextSpace diagnostics never include transcripts.',
  },
  {
    id: 'credentials', title: 'Credentials and active access', owner: 'Your tools and ContextSpace Workrooms',
    storage: 'Tool auth stores/environment; Workroom credential and TLS key files. The scoped host agent token is persisted with restricted file permissions; host human authority is password-encrypted.',
    network: 'Credentials authenticate explicit assistant or Workroom operations to the selected provider/host. They are not diagnostic fields.',
    retention: 'Tool-specific. Workroom credentials can be revoked/rotated; removing local data is not the same as revoking remote access.',
    controls: 'Use tool sign-out and Workroom access controls. OS account access remains a security boundary.',
    recovery: 'Re-authenticate separately. Never include auth files, tokens or private keys in a support report.',
  },
  {
    id: 'workrooms', title: 'Workroom shared data', owner: 'Room host and participants',
    storage: 'Brand home workrooms/<roomId>/workroom.sqlite and resource packages; participants may retain downloaded copies.',
    network: 'Explicit start/join/publish uses a separate HTTPS endpoint on a selected LAN/VPN address. Shared documents, activity and resource packages go to the host and authorized participants.',
    retention: 'Stopping/leaving is not erasure of every copy. Room history/package limits bound some retained data. Peer downloads cannot be recalled by host purge.',
    controls: 'Review the sharing preview, manage members, rotate/revoke access and use the host’s encrypted room export. Pattern warnings do not guarantee secret removal.',
    recovery: 'Encrypted Workroom export/import recovers room data with new credentials. It is not a full ContextSpace profile backup.',
  },
  {
    id: 'logs', title: 'Logs and support reports', owner: 'ContextSpace and invoked services',
    storage: '.contextspace-logs (legacy supported), process/desktop logs and debug stderr. The support report is saved only where you choose.',
    network: 'Logs are shown locally; commands/services may have their own logging destinations. Saving diagnostics does not upload them.',
    retention: 'No ContextSpace-wide log expiry or rotation policy. A service/process manager may have its own policy. Saved reports remain until you delete them.',
    controls: 'Review the exact diagnostic payload and remove sections before saving. Reports exclude raw logs, arbitrary errors, full config/environment, content and credentials.',
    recovery: 'A support report contains status fields only and cannot restore your work.',
  },
  {
    id: 'generated', title: 'Generated context and caches', owner: 'ContextSpace',
    storage: 'Workspace assistant instructions, generated views, analysis caches, runtime/lock files, and—on database-backed workspaces—generated PLAN.md and contextspace-data.json exports plus parked .contextspace/drafts/ copies.',
    network: 'Generation is local; assistants may read the resulting context and transmit it under their own settings.',
    retention: 'Regenerated or replaced by workspace operations; local copies are removed with the workspace. Database exports retain the last 5 generated snapshots per file.',
    controls: 'Refresh from authored sources (ctxspace refresh). On database-backed workspaces, import or discard parked drafts (ctxspace plan import/discard). Do not treat generated views or old runtime state as the sole backup.',
    recovery: 'Regenerate owned views. Preserve separately authored files, .contextspace/workspace.db (and its backups), and source documents.',
  },
  {
    id: 'updates', title: 'Update checks and downloads', owner: 'ContextSpace and upstream registries',
    storage: 'Release metadata cached in config for 24 hours; tool-version cache is in memory for 60 seconds.',
    network: 'Interactive CLI commands can check api.github.com for release metadata. The dashboard checks releases, and Check Now queries registry.npmjs.org for installed tools. Packaged desktop checks GitHub releases separately; on Windows and Linux it does not download spell-check dictionaries. Requests reveal IP/network metadata and product/package identity, not workspace content; installing downloads software.',
    retention: 'Local caches are replaced on later checks. Upstream services control their own request-log retention.',
    controls: 'Data guide and diagnostics CLI commands skip the CLI update hook. Toolchain checks in Settings require Check Now. Dashboard/desktop release checks have separate behavior; this is not a global offline switch.',
    recovery: 'Update caches are not authored data and do not need restoration.',
  },
];

export const DIAGNOSTIC_EXCLUSIONS = [
  'repositories', 'authored-context', 'knowledge', 'lifecycle', 'configuration',
  'resources', 'chat', 'external-history', 'credentials', 'workrooms', 'logs', 'generated',
] as const;
