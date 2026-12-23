# The parts of the app, and which may use which

The table is the rule: `npm run check:boundaries` reads it, and a pull request that makes one part use another in a way
that is not listed fails. A part is the folders and files under "Where"; the longest match wins, so one file can belong to
another part than the rest of its folder.

The table starts with the parts that everything rests on. A part may only use parts that come **before** it. When you need
something from a later part, move the piece you need to an earlier one, or let the later part pass it in.

| Part | Where | What it does | May use |
|---|---|---|---|
| shared | `src/types.ts` `src/agent/conversation-types.ts` `src/agent/conversation-summary.ts` `src/agent/conversation-changes.ts` `src/agent/conversation-mentions.ts` `src/agent/usage-limits.ts` | Describes the data that the server and the screens exchange. Runs in both | nothing |
| utils | `src/utils` | Small helpers that know nothing about a workspace: processes, paths, Git, files | shared |
| harnesses | `src/harnesses` | What the app knows about each AI assistant, such as Claude Code and Codex | shared utils |
| backup | `src/backup` | The file format of a workspace backup | shared utils |
| storage | `src/storage` | Opens SQLite, with a fallback in memory | shared utils |
| analyzers | `src/analyzers` | Reads what a project is made of | shared utils |
| resources | `src/resources` | The skills and agents that come with the app, and putting them in a workspace | shared utils harnesses |
| services | `src/services` | Reads one file for the screens: what may be shown, and the symbols in it | shared utils resources |
| core | `src/core` | What is in a workspace: the plan, the Board, knowledge, and Git across repositories | shared utils harnesses backup storage analyzers resources services |
| generators | `src/generators` | Writes the instruction files each assistant reads | shared utils harnesses analyzers resources core |
| orchestration | `src/orchestration` | Finds, starts and stops a project's own services | shared utils core |
| workspaces | `src/workspaces` | Makes, refreshes, updates, archives and removes workspaces | shared utils harnesses analyzers resources core generators orchestration |
| diagnostics | `src/diagnostics` | The data guide and the problem report | shared utils core |
| workrooms | `src/workrooms` | Rooms that people on different computers share | shared utils storage resources core |
| agent | `src/agent` | The chat: starts assistants, and carries messages, questions and permissions | shared utils harnesses resources core |
| terminal | `src/terminal` | Terminals in the app | shared utils harnesses core workspaces agent |
| mcp | `src/mcp` | The tools an assistant can use while it works in a workspace | shared utils harnesses resources core generators workspaces agent workrooms |
| http | `src/http` | Turns a request from the screens into a call to one of the parts | shared utils harnesses resources services core generators orchestration workspaces diagnostics workrooms agent terminal |
| server | `src/server.ts` | Starts and stops the server, and connects the routes | shared utils harnesses analyzers resources services core generators orchestration workspaces diagnostics workrooms agent terminal mcp http |
| commands | `src/commands` | The `ctxspace` commands | shared utils harnesses analyzers resources services core generators orchestration workspaces diagnostics workrooms agent mcp server |
| start | `src/index.ts` `src/desktop-server.ts` | Where the command line and the desktop app start | shared utils core server commands |
| screens | `gui/src` | Everything you see. It asks the server for the rest | shared |

## Inside the chat

The rest of the app uses only `src/agent/conversations.ts`. It opens, joins, connects, stops and closes chats, and hands
the rest to these files. They reach back only through `chat-host.ts`, so none of them needs to know the class.

| File in `src/agent` | What it does |
|---|---|
| `conversation-room.ts` | One chat in memory: its messages, its agents, and what can be answered from them alone |
| `conversation-record.ts` | Reads and writes the saved chat |
| `conversation-turns.ts` | Sends a message to one agent, to several at once, or to several in turn |
| `conversation-queue.ts` | Messages that wait until an agent is free |
| `conversation-limits.ts` | Going on after a usage limit |
| `conversation-answers.ts` | What the person answers to a permission, a question or a sign-in |
| `agent-events.ts` | Turns what an agent reports into messages and state |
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

## When the check fails

Move the piece you need to an earlier part, or let the later part pass it in. Two files that import each other usually need
a third one that holds what they share.

[`scripts/boundaries-known.json`](../scripts/boundaries-known.json) can list exceptions. It held 58 imports and 32 files in
loops when the check was added, and is empty now. It may only get shorter, so the check does not accept new entries.

A loop counts only imports that run (not `import type`, and not `import()` inside a function), because those decide in which
order files start. The table counts every import, types too: a part that knows the shape of something in a later one has to
change along with it.
