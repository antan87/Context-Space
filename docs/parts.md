# The parts of the app, and which may use which

The table is the rule: `npm run check:boundaries` reads it, and a pull request that makes one part use another in a way
that is not listed fails. A part is the folders and files under "Where"; the longest match wins, so one file can belong to
another part than the rest of its folder.

The table starts with the parts that everything rests on. A part may only use parts that come **before** it. When you need
something from a later part, move the piece you need to an earlier one, or let the later part pass it in.

| Part | Where | What it does | May use |
|---|---|---|---|
| shared | `src/types.ts` `src/shared` `src/agent/conversation-types.ts` `src/agent/conversation-summary.ts` `src/agent/asked-in-words.ts` `src/agent/asks-to-ship.ts` `src/agent/conversation-changes.ts` `src/agent/conversation-mentions.ts` `src/agent/usage-limits.ts` | Describes the data that the server and the screens exchange. Runs in both | nothing |
| utils | `src/utils` | Small helpers that know nothing about a workspace: processes, paths, Git, files | shared |
| harnesses | `src/harnesses` | What the app knows about each AI assistant, such as Claude Code and Codex | shared utils |
| backup | `src/backup` | The file format of a workspace backup | shared utils |
| analyzers | `src/analyzers` | Reads what a project is made of | shared utils |
| resources | `src/resources` | The skills and agents that come with the app, and putting them in a workspace | shared utils harnesses |
| services | `src/services` | Reads one file for the screens: what may be shown, and the symbols in it | shared utils resources |
| core | `src/core/workspace` `src/core/workspace-db` `src/core/workspace-db-switch.ts` `src/core/database` `src/core/migration` `src/core/plan` `src/core/questions` `src/core/board` `src/core/commits` `src/core/documents` `src/core/knowledge` `src/core/sessions` `src/core/skills` `src/core/app` `src/core/health` `src/core/dashboard` `src/core/forges` `src/core/ports` `src/core/adapters` `src/core/plugins` | What is in a workspace: the plan, the Board, knowledge, and Git across repositories | shared utils harnesses backup analyzers resources services |
| generators | `src/generators` | Writes the instruction files each assistant reads | shared utils harnesses analyzers resources core |
| orchestration | `src/orchestration` | Finds, starts and stops a project's own services | shared utils core |
| workspaces | `src/workspaces` | Makes, refreshes, updates, archives and removes workspaces | shared utils harnesses analyzers resources core generators orchestration |
| diagnostics | `src/diagnostics` | The data guide and the problem report | shared utils core |
| workrooms | `src/workrooms` | Rooms that people on different computers share | shared utils resources core |
| agent | `src/agent` | The chat: starts assistants, and carries messages, questions and permissions | shared utils harnesses resources core |
| mobile | `src/mobile` | Lets a phone in, and keeps the connection to it locked | shared utils |
| terminal | `src/terminal` | Terminals in the app | shared utils harnesses core workspaces agent |
| mcp | `src/mcp` | The tools an assistant can use while it works in a workspace | shared utils harnesses resources core generators workspaces agent workrooms |
| http | `src/http` | Turns a request from the screens into a call to one of the parts | shared utils harnesses analyzers resources services core generators orchestration workspaces diagnostics workrooms agent mobile terminal |
| server | `src/server.ts` | Starts and stops the server, and connects the routes | shared utils core workspaces diagnostics workrooms agent mobile terminal http |
| commands | `src/commands` | The `ctxspace` commands | shared utils harnesses analyzers resources services core generators orchestration workspaces diagnostics workrooms agent mcp server |
| start | `src/index.ts` `src/desktop-server.ts` | Where the command line and the desktop app start | shared utils core server commands |
| screens | `gui/src` | Everything you see. It asks the server for the rest | shared |

## Inside the core

This table is a rule too, and starts with the folders that the others rest on. A folder may only use folders that come
**before** it, types and `import()` included.

| Folder in `src/core` | What it holds |
|---|---|
| `workspace-db-switch.ts` | One file: whether a workspace was moved to its database |
| `ports` | What a place that keeps files and the shared knowledge must be able to do |
| `sessions` | Earlier AI sessions on this computer |
| `skills` | Counting the skills each assistant loads in every workspace |
| `forges` | Azure DevOps, and the form every host's pull requests are read into |
| `workspace-db` | The workspace database. Other code imports only its `index.ts` |
| `adapters` `plugins` | Where files and the shared knowledge are kept, and plugins that change that |
| `workspace` | The workspace itself: its settings, state, repositories and copies of them, what may be edited, and running its tests |
| `app` | The installed app: updates, the desktop app, the tools it puts in a workspace, and its measurements |
| `documents` | Files a person can read: finding, listing and following links to them, drafts, and who wrote them |
| `database` | How the app uses that database: reading, writing, and the files it exports |
| `plan` | The plan and `PLAN.md`: reading, changing and importing it, its steps, and what comes next |
| `commits` | Commits, pull requests, what others pushed, merging and finishing |
| `questions` | What waits for the person: questions, permissions, and which chat wants attention |
| `knowledge` | Lessons and decisions that are kept for the next session |
| `board` | The Board: cards, what is new, progress, and notes on commits |
| `dashboard` | Connections to vendors, the widgets of a workspace and of the app's own dashboards, and running their queries. Vendors are files in `resources/vendors` |
| `health` | `ctxspace doctor`, the problem report, the list of what is stored where, and backups |
| `migration` | Moving an older workspace into the database, and back. It rests on most of the other folders, the Board among them |

A new file belongs in one of these folders; `npm run check:boundaries` fails for one beside them. Only
`workspace-db-switch.ts` lies there, because versions that are already installed look for it at that path.

## Inside the chat

The rest of the app uses only `src/agent/conversations.ts`. It opens, joins, connects, stops and closes chats, and hands
the rest to these files. They reach back only through `chat-host.ts`, so none of them needs to know the class.

| File in `src/agent` | What it does |
|---|---|
| `conversation-room.ts` | One chat in memory: its messages, its agents, and what can be answered from them alone |
| `open-rooms.ts` | The chats that are open in each workspace, and which one of them is shown |
| `conversation-record.ts` | Reads and writes the saved chats: the shown one, and the others beside it |
| `conversation-turns.ts` | Sends a message to one agent, to several at once, or to several in turn |
| `conversation-queue.ts` | Messages that wait until an agent is free |
| `conversation-limits.ts` | Going on after a usage limit |
| `conversation-handover.ts` `limit-handover.ts` | Another agent takes over after a usage limit, and what it is told |
| `conversation-answers.ts` | What the person answers to a permission, a question or a sign-in |
| `agent-events.ts` | Turns what an agent reports into messages and state |
| `step-clock.ts` `step-output.ts` | When a step began and ended, and what it wrote |
| `agent-messages.ts` | Messages agents send each other |
| `agent-settings.ts` | An agent's model, effort and mode |
| `room-tokens.ts` | The secret by which the chat's tools know which agent is calling |

`AcpCliAdapter.ts` is one running agent: it opens the session and sends each prompt. These files do the rest of that work:

| File in `src/agent/acp` | What it does |
|---|---|
| `connection.ts` | Starts the agent's process and exchanges messages with it |
| `session-updates.ts` | Turns what the agent reports into the adapter's events |
| `subagents.ts` | The helpers an agent starts |
| `pending-requests.ts` | Permissions, questions and sign-ins that wait for the person |
| `processes.ts` | What the process printed, and ending it |
| `content.ts` | Reads words, pictures, steps and token counts |
| `harnesses/` | What is different for each assistant |

The chat's screen is `gui/src/features/chat/ConversationPane.tsx`. It only brings these files together:

| File in `gui/src/features/chat/pane` | What it does |
|---|---|
| `roomView.ts` | Who is in the chat, who is in focus, whose turn it is and what Stop stops, all read from the last snapshot |
| `messageTargets.ts` | Who a message is for, and whether it can be sent now or has to wait |
| `useConversationActions.ts` | Everything the person can ask of the chat, and what is still on its way |
| `useMessageDraft.ts` | The message being written, its files, and unsent messages from before |
| `useSendMessage.ts` | Sends the message or puts it in the queue, and never twice |
| `useAgentPicker.ts` `AgentPicker.tsx` | Choosing an agent for a new chat, and resuming a past session |
| `MessageEntries.tsx` | The messages and the cards that ask something. Drawn again only when one of them changed |
| `useTurnSteps.ts` `useTurnClock.ts` `WorkingLines.tsx` | What each agent is doing now, and for how long |
| `MessageForm.tsx` and the files it uses | Everything below the messages: recipients, settings, the message box and the queue |

A workspace's screen is `gui/src/pages/WorkspacesPage.tsx`, which picks the workspace and the section. These files do the rest:

| File in `gui/src/pages/workspace` | What it does |
|---|---|
| `WorkspaceView.tsx` | One workspace: its header, the chat, and the open part beside it |
| `arrangePanes.ts` | Which of the chat, the open part and Review are on screen |
| `usePanes.ts` `PaneDivider.tsx` | How the chat and the open part share the width |
| `WorkspacePanel.tsx` | The open part: the Board, the Artifacts, or a page that scrolls |
| `OverviewSection.tsx` | The Overview, with adding a repository and the workspace's settings |
| `ReviewSlot.tsx` `useGoToFile.ts` | Review and Go to file, and where each leads |
| `useWorkspaceChecks.ts` `headerCheck.ts` | What is known about the changes and the tests |
| `useAsk.ts` | Puts a question about something on screen in the chat |

## When the check fails

Move the piece you need to an earlier part, or let the later part pass it in. Two files that import each other usually need
a third one that holds what they share.

[`scripts/boundaries-known.json`](../scripts/boundaries-known.json) lists the exceptions. The 58 imports and 32 files in
loops from when the check was added are gone. The 8 imports in it now broke the order of the core's folders when that became
a rule. The list may only get shorter, so the check does not accept new entries.

A loop counts only imports that run (not `import type`, and not `import()` inside a function), because those decide in which
order files start. The table counts every import, types too: a part that knows the shape of something in a later one has to
change along with it.
