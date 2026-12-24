# Adding a harness

A harness is an AI coding tool the app can start, resume, offer for a workspace, and read skills from
(Claude Code, Codex, Antigravity, Copilot, Cursor, Pi). Everything the app needs to know about one is a
single entry in `HARNESSES` in `src/harnesses/registry.ts`, under an id listed in `src/shared/harness-ids.ts`. The terminal targets, detection,
skill folders, instruction files, the config enum and `GET /api/harnesses` all derive from it.

## 1. The registry entry (required)

Add a new id to `HARNESS_IDS` in `src/shared/harness-ids.ts` (lowercase, it is also the value stored in `defaultAssistant` and in
workspaces), and one entry under it. An id without an entry, or the reverse, is a compile error.
The object must satisfy `HarnessDefinition`, so a missing field is a compile error.

| Field | Meaning |
| --- | --- |
| `name` | How the tool is named in the app: "Built into Claude Code", terminal messages. |
| `setupName` | The label offered when choosing a workspace's assistants. |
| `binary` | The program that starts an interactive session. Also probed on PATH by detection. |
| `detectBinary` | Only when the tool is offered because a different program is installed (Cursor: `cursor`, launched through `cursor-agent`). |
| `terminalBinaries` | Only when the embedded terminal should try several names, in order. |
| `resumeArgs(id)` | Arguments that resume a saved session. Embedded-terminal resume accepts UUID session ids only. |
| `continueArgs` | Arguments that continue the latest session (`[]` if the tool cannot). |
| `promptArgs(text)` | Arguments that start a session with a first message. Leave out if the tool cannot. |
| `history` | `true` when saved sessions can be listed. Needs a reader, see step 2. |
| `skills.workspaceFolder` | The folder inside a workspace the tool reads skills from: `.agents/skills` or `.claude/skills`. |
| `skills.globalRoots` | Folders the tool loads skills from in every workspace (`~/` is the home directory). Skills there are shown as "Built into <name>" and never copied. `[]` if none is known. |
| `skills.maxDepth` | Optional. Levels below a root searched for `SKILL.md` (default 3). |
| `instructions` | `{ outputFile }` if the tool needs its own instruction file (step 4), `null` if it reads `AGENTS.md`. |
| `mcp` | `true` if `core/app/agent-mcp.ts` registers the ContextSpace MCP server with the tool (step 3). |
| `defaultForNewWorkspaces` | `true` to include the tool in workspaces the MCP create tool makes without an explicit choice. |
| `aliases` | Other names people and tools write for it, in lower case. Who wrote a document is read with these. `[]` if none. |
| `homeFolders` | Folders in the home directory the tool keeps its files in, for the app's own measurements. `[]` if none. |
| `workspaceMcp` | Optional. JSON files inside a workspace the tool reads MCP servers from, and the key they are under. |
| `callerVariable` | Optional. The variable the tool sets for commands it runs, so `ctxspace plan`, `ask` and `note` know who called. |
| `answerOnce(prompt)` | Optional. Arguments that answer one prompt and end. Without it the prompt is the only argument. |
| `mcpListArgs` | Optional. Arguments that list the tool's MCP servers, named in a hint after connecting on Windows. |
| `update` | Optional. The command that updates the tool. Settings shows its version and offers the update. |
| `desktopApp` | Optional. The tool's own desktop app, and whether it can open a saved session by itself. |

The order of `HARNESS_IDS` (keep the registry entries in the same order) is the order tools are listed, and the order that decides which "Built into" copy is shown
when two tools ship a skill with the same id.

What this alone gives you:

- the tool appears in `ai-detect`, in the embedded terminal, in resume commands and in `ctxspace doctor`;
- it is a valid `defaultAssistant`, a valid assistant in `generateContextFiles`, and its workspace skill folder is written
  by the materializer, checked by the generation lock and listed by `listInstalledSkillIds`;
- its global skill folders are listed as built-in skills, and the skills tab's "Who sees what" names it;
- `GET /api/harnesses` returns it, and the GUI names it from that response when it has no short name of its own.

A skill folder other than the two above needs its own entry in `SKILL_FOLDER_ADAPTERS` (the lock adapter id is
written to workspaces, so it must never change) and a matching adapter in `src/resources/contracts.ts`.

## 2. Saved sessions (only if `history: true`)

Implement `SessionReader` (`src/core/sessions/session-reader.ts`: list sessions, check for any, read a transcript) in
`src/core/sessions/readers/<id>.ts` and list it in `src/core/sessions/session-readers.ts`. The type of that list comes from
the registry, so a history harness without a reader fails the build. `session-records.ts` has what readers share. Return
`AISession` records with the tool's real session id and `recordedCwd`; the terminal API checks that cwd against the
workspace before it resumes. When the tool's records allow a strict proof that a session belongs to a workspace, give it as
`ownsSession`. The GUI asks `/api/session-sources` and loads each source on its own.

## 3. MCP registration (only if `mcp: true`)

Add one target to `TARGETS` in `src/core/app/agent-mcp.ts`: the config file, how to read the servers in it, and how to
add ours. `name` and `binary` come from the registry. `agent-mcp.test.ts` fails if the targets and the registry's
`mcp` flags disagree.

## 4. Instruction file (only if `instructions` is not `null`)

Write the generator in `src/generators/<id>.ts` and add it to `GENERATORS` in `src/generators/index.ts`. That map is
typed from the registry, so an instruction file without a generator, or the reverse, does not compile. The file it
writes is the `outputFile` you declared. Tools that read `AGENTS.md` need nothing.

## 5. How it looks in the app (required)

Add one entry to `HARNESS_LOOK` in `gui/src/harnesses/catalogue.ts`: names, search words, icon, colours, resume command and
its own app, if any. An id without an entry does not compile, and `catalogue.test.ts` fails when an entry disagrees with
the registry. Screens ask the catalogue; they never compare against an agent's id.

In the chat the logo stands on a tile, plain with `...PLAIN_SIGN`. Give a tool with a one-colour logo its own `sign` and
`stripe`, so that two tools never look alike, and add the `--agent-<id>` and `--agent-<id>-mark` colours they use to
`gui/src/design/tokens.css` (light, dark, and as `--color-agent-*`).

## 6. Tests

```
npx vitest run src/harnesses \
  src/core/app/agent-mcp.test.ts src/generators src/resources
npm run build:backend
cd gui && npx tsc -b
```

`src/harnesses/registry.test.ts` checks that every entry is complete. Add a case there only if the new tool needs
something the existing checks do not cover, and a reader test (workspace matching, malformed history, launch args)
if it has history.

## Names in shared code

`npm run check:boundaries` fails when code outside the places above writes an agent's id. Give the agent a field and ask
for that instead: "does it have a desktop app", not "is it Codex". What is left is in `agentNames` in
`scripts/boundaries-known.json`, a list that may only get shorter. Check these when the new tool should appear there:

- `src/core/app/workspace-tools.ts`: Codex's `.codex/config.toml` and Claude Code's permission rules.
- `src/resources/materializer.ts` and `gui/src/pages/AgentsPage.tsx`: custom agents (`.codex/agents`) are Codex-only.
- `src/analyzers/detect-existing.ts`: existing instruction files found in a repo.
- `src/core/documents/artifact-authors.ts`: who wrote a file, read from Claude Code's and Codex's session records.
- `src/http/session-routes.ts`: when Claude's own move to its desktop app works.
- `src/harnesses/workspace-launch.ts`: how each desktop app is opened.

The others on the list are editors that share a harness's name, sample data, or the word "cursor" in another sense.
