<p align="center">
  <img src="gui/public/favicon.svg" alt="" width="72">
</p>
<h1 align="center">ContextSpace</h1>
<p align="center"><strong>One place for a feature, the repos it touches and the AI working on it.</strong></p>
<p align="center">
  <a href="https://github.com/antan87/Context-Space/releases/latest">Download for Windows or Linux</a> ·
  <a href="#your-first-feature">Your first feature</a> ·
  <a href="docs/reference.md">Reference</a>
</p>

![Demo: create a workspace from two repos, watch the plan fill in, answer a question and review the code.](docs/images/demo.gif)

<p align="center"><em>The real app, with an invented example project. The AI's part is scripted, so real work takes longer.</em></p>

A feature often needs changes in more than one repo, but an AI coding tool usually starts in one of them. ContextSpace puts the repos in one workspace, tells your AI how they fit together, and shows you what it's doing.

It's free and open source, and it works with the Claude Code, Codex or Antigravity account you already have.

## What you get

| Bring the repos together | Follow the plan |
|:---|:---|
| ![Choosing two repos for a new workspace](docs/images/tour-repos.webp) | ![A plan with two finished steps and the step Claude is on now](docs/images/tour-plan.webp) |
| Say what you want to build and pick the repos. ContextSpace writes the instruction files your AI reads, such as `AGENTS.md`. | See what's finished and what your AI is doing now, and look back at what changed. |

| Answer its questions | Review before you commit |
|:---|:---|
| ![A question from Claude with two suggested answers](docs/images/tour-question.webp) | ![Changed lines in the checkout code](docs/images/tour-review.webp) |
| When a decision is yours, the question waits in the app with suggested answers. | Read the changes from every repo in one place. |

**Your own checkouts are left alone.** A new workspace only reads your repos. Changes happen in a separate copy, on its own branch.

## When an AI reaches its limit

![Claude has reached its five-hour limit. Let Codex continue is beside Continue at reset.](docs/images/handover-once.webp)

When a usage limit stops one AI, another one in the same chat can take over. It gets your last request, the files you attached and the names of the files that were changed.

- **Once:** choose **Let Codex continue** beside **Continue at reset**.
- **By itself:** open **Usage** above the message box and choose a backup under **When a limit stops an agent**. This is off until you choose one, and applies to that chat.

You need to be signed in to both tools. The backup keeps its own permission setting, and work isn't handed back by itself.

## Install

Download the latest version from [Releases](https://github.com/antan87/Context-Space/releases/latest). You need [Git](https://git-scm.com) 2.20 or later, and at least one AI tool from the list below, installed and signed in.

**Windows:** run `ContextSpaceSetup.exe`. The installer isn't code-signed yet, so Windows may warn you before it starts.

**Linux:** download the `.AppImage` file, then run:

```bash
chmod +x ContextSpace-*.AppImage
./ContextSpace-*.AppImage
```

If it stops with `libfuse.so.2`, which newer Ubuntu versions don't include, start it like this instead:

```bash
APPIMAGE_EXTRACT_AND_RUN=1 ./ContextSpace-*.AppImage
```

The first time, the app asks where your repos are and where to keep workspaces.

There is no Mac download yet. You can [install from source](docs/reference.md#install-from-source-cli-gui-and-desktop-development) instead.

## Your first feature

1. Choose **New workspace** and say what you want to build.
2. Choose the repos it touches. To let your AI change code, open **More options** and choose **New branch & worktree**. Otherwise the repos start read-only. Then **Create workspace**.
3. Choose an AI and ask it to plan the work.
4. Follow the plan, answer its questions, and open **Review** to read the changes.

Prefer the terminal? The `ctxspace` command does this too. You install it separately: see [Getting started](GETTING_STARTED.md).

## Which AI tools work

| Tool | Chat in the app | Reads the workspace instructions |
|:---|:---:|:---:|
| Claude Code | Yes | Yes |
| OpenAI Codex | Yes | Yes |
| Google Antigravity | Yes | Yes |
| GitHub Copilot, Cursor, Pi | No | Yes |

ContextSpace doesn't include an AI or an AI subscription. You use your own.

## Where your work is kept

Workspaces, plans and chats are stored on your computer. Your AI tools still send what they need to their own providers, and the app checks GitHub for updates. [Data and privacy](docs/data-and-privacy.md) lists what is stored and what leaves your computer.

## Help and contributing

Something not working, or missing? [Open an issue](https://github.com/antan87/Context-Space/issues). To work on ContextSpace itself, see [Contributing](docs/reference.md#-contributing).

[MIT license](LICENSE)
