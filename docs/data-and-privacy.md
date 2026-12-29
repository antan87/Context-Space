# Data, privacy and local support reports

Open **Settings → Data and privacy** for the maintained inventory of storage,
sharing triggers, retention, deletion controls and recovery limits. Expand a data
class to see who owns it. **Local profile locations** shows resolved primary,
legacy or custom paths privately; those paths are never diagnostic fields.

The same inventory is available offline in the CLI:

```bash
ctxspace data
ctxspace data --json
```

`data --json` contains private profile paths. It is a local guide, not a support
report. Plugin adapters and assistant tools control their own storage/network
behavior. Loading an installed plugin may itself execute plugin code.

## Review before sharing

In Settings, select a report scope and choose **Preview diagnostics**. You can
remove sections. **Download reviewed report** downloads exactly the preview;
it does not upload it. Cancel discards the preview. Browser downloads use the
browser's destination and overwrite controls.

Reports contain only version/platform fields, anonymous workspace/repository
aliases, counts and a small set of file/directory status codes. Checks inspect
workspace manifest metadata and local file existence, not file contents. Plugin
document stores are reported as not checked to avoid implicit remote access.
This is a limited support report, not the full `doctor` analysis.

Code, diffs, authored documents, workspace databases (`workspace.db`) and backups,
`contextspace-data.json` exports, local document drafts (`<brand-home>/document-drafts/`),
dashboard widgets (`dashboard/widgets/`), dashboard connections, saved keys
(stored unencrypted in `<brand-home>/dashboard/connections.json` with `0700`/`0600`
OS file permissions; choose an environment-variable reference to keep keys off
disk), approvals, and custom vendor descriptions (`<brand-home>/dashboard/`),
cached vendor answers,
knowledge, transcripts, attachments, raw logs, arbitrary error text, full
configuration/environment, credentials and Workroom databases are excluded. There is
no raw-log option. This avoids relying on a pattern scanner to recognize every
possible secret.

When you let the agents in a workspace read with a dashboard connection, they can
query that vendor without asking each time. They never get the key and can only
read, but what they read goes to the AI company behind them. Switch it off under
Insights, Data connections. The dashboards of the whole app share one such switch
for the agents of all workspaces, under Dashboards, Sources.

While the app runs, it reads each allowed number on those dashboards once a day,
also when no dashboard is open, and keeps that one number in
`<brand-home>/dashboard/boards/`. To suggest sources it looks at file names in the
main folder of your projects and at their Git addresses. It does this on this computer.
An agent that helps you connect a source can ask for this about the repositories of its own workspace,
and for the names and states of your connections. What it gets goes to the AI company behind it.

When you export a dashboard as a file (`dashboard: 1`), the file holds widget
definitions, layout, and stripped descriptions of non-built-in vendors (never keys,
connections, approvals, or saved readings). Export refuses if a known saved or
environment-variable key appears in a widget, and warns if a value from a
connection field appears. Previewing or importing a dashboard file makes no
network requests and runs no query until you connect the source and allow each
widget.

For the CLI, capture a sanitized candidate, read the entire `content` in the JSON
preview, and use its `digest` to confirm that exact captured report:

```bash
ctxspace diagnostics preview /path/to/workspace --candidate candidate.json
ctxspace diagnostics export candidate.json --digest <digest-from-preview> --output report.json
```

Use `--omit runtime workspace` on `preview` to exclude those sections. Omitting a
workspace argument uses the current workspace when present, otherwise runtime
fields only. Candidate/output names must be new files in existing writable
folders without linked path components. Existing files are never replaced.
Malformed candidates and mismatched digests fail with nonzero exit status and
fixed error messages. Export reads the candidate, not live workspace state.
Cancel by not running `export`; remove the local candidate when no longer needed.
Interrupted publication cannot expose a partial final report, but a forced
process termination can leave a sanitized `.contextspace-diagnostics-*.tmp` file
in the chosen folder. Delete that temporary file when the process is stopped.

The guide and diagnostics CLI commands skip ContextSpace's post-command update
check. Opening Settings does not check npm for toolchain updates; **Check Now**
does. Dashboard release checks, packaged desktop updates, assistant execution,
Git operations and plugin behavior are separate outbound paths described in the
inventory. On Windows and Linux the packaged desktop app keeps Chromium's spell
checker off, so it never downloads dictionaries from Google; macOS uses the
system spell checker, which downloads nothing. This feature is not a global
offline mode.

## Deletion and recovery are separate

Workspace deletion removes its folder (including `.contextspace/workspace.db`, `.contextspace/backups/`, `.contextspace/archive/`, and `dashboard/widgets/`) and associated worktrees. It does not erase source repositories outside the workspace, Git remotes, global chat and approval storage, vendor histories, `<brand-home>/document-drafts/`, `<brand-home>/dashboard/`, or every copy of Workroom data. Removing a local dashboard connection deletes its saved key from this computer, but does not revoke the key at the vendor. Clearing a ContextSpace chat does not delete the original assistant's history. There is no secure-erasure promise for recovery copies, OS backups or deleted filesystem blocks.

Database-backed workspaces attempt a first verified daily SQLite backup in `.contextspace/backups/workspace-YYYY-MM-DD.db` on migration and schedule one asynchronously after committed plan/board batches, imports, or Undo—not standalone `ctxspace plan check` verification writes (keeping up to 7 backups, at most one per local calendar day—so a day with only standalone check runs may have no daily backup, and once that day's copy exists, later edits on the same day do not overwrite or refresh it). They also retain replaced databases in `.contextspace/archive/replaced/` (or `.replaced-*`), keep pre-migration archives in `.contextspace/archive/pre-db-*` so `ctxspace plan restore <archive>` restores legacy files byte-for-byte, and write portable Git snapshots to `contextspace-data.json` plus `PLAN.md` exports. Normal `contextspace-data.json` exports capture the plan (blocks, decisions, and checks), board cards, and links, and omit canvas positions, the active Now step, per-row `rev`, change history, `seen` state, drafts, and check runs. If `.contextspace/workspace.db` is missing, `ctxspace plan migrate --from-backup <name>` restores a backup from `.contextspace/backups/` (while core `restoreBackup` / `restoreBackupForApp` restore a chosen daily backup over an existing database). Settings shows the maintained Data guide and local diagnostics preview/export. Workrooms also provide encrypted room export/import. Neither is a full profile backup, and diagnostic reports cannot restore your work; keep repository code, source documents, `.contextspace/workspace.db` (or legacy authored files), and tool-owned history backed up separately.

The inventory is maintained in `src/core/health/data-inventory.ts` and served to both
CLI and GUI. Update it with persistence, networking or deletion changes and
verify claims using disposable profiles before publishing broader promises.
