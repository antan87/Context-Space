---
name: ux-gates
description: Two UX gates for bigger UI changes in any web or desktop app. Before building, inspect today's real screens and review a static mockup through a first-time user's eyes. After building, run a cold user check on matched before/after screenshots of the real app. Use when a change adds or restructures a page, section, card or list style, navigation, or a label shown on more than one screen, or fixes anything the owner called confusing. Skip it for layout-preserving bug fixes, single-label tweaks, and backend, CLI, or test-only changes.
metadata:
  contextspace:
    title: UX gates for bigger UI changes
    category: workflows
    tags: [ux, ui, verification, screenshots]
---

# UX gates for bigger UI changes

Code reviews check that code is correct. They rarely check whether the screens make sense together, so pages with mismatched card styles, duplicated items, and cryptic labels pass every code review until a person hits them in the real app.

These two gates catch those problems. Gate 1 runs before any code is written; Gate 2 runs before you commit.

## Is this a bigger UI change?

**Yes — use both gates** when the change:

- adds or restructures a page, panel, or section;
- adds or changes a card or list style;
- moves or restructures navigation;
- renames something shown on more than one screen;
- fixes anything the owner called confusing or inconsistent.

**No — skip both gates** when the change is:

- a bug fix that keeps the existing layout;
- a single label tweak on one screen;
- backend, CLI, docs, or test-only work.

When unsure, run Gate 2 only.

## Gate 1: look before building

1. **Capture today's screens.** Serve the baseline build (such as `main`) with realistic disposable fixture data. Run `node <skill-dir>/scripts/capture.mjs <url> <dir> before --steps <steps.mjs>`, clicking through every screen that shows the thing being changed. Navigate like a person; do not jump straight to deep URLs.
2. **Run a baseline check.** Copy [the cold user check prompt](references/user-check-prompt.md), set `{{MODE}}` to `baseline`, and run it on those `before` screenshots with 2–4 plain-English tasks phrased as a real user would say them. It records every baseline blocker in the user's terms without requiring `after` screenshots.
3. **Write a short proposal and static mockup.**
   - Write a one-page design note covering:
     - what each affected surface shows (a table: `surface → items → title → count`);
     - one card or list style per kind of thing;
     - the exact words and labels used.
   - Build a static HTML mockup in a scratch directory using the app's real design tokens (colors, type, spacing) and realistic data, rendered to PNG at desktop light (`1440×900`), compact dark (`1100×700`), and narrow/mobile (`420` wide).
4. **Review the mockup cold.** Give a fresh model from a **different vendor** than the one that made the mockup three inputs: the baseline screenshots, the baseline report, and the mockup PNGs — plus the same tasks.
   - Question: does the mockup fix every baseline blocker without adding new ones, and can each task be completed in it?
   - Verdict is `BLOCK` or `PASS`. Revise until `PASS` (at most 2 rounds), then hand the approved mockup PNGs to the builder alongside the design note.
5. **Show the owner.**
   - Share the mockup images inline in the proposal and mention them in chat. In a ContextSpace workspace, also save them under `board-pictures/<slice>-mockup-*.png` so they appear on the Board.
   - When the change replaces something the owner explicitly asked for, ask before building (`ctxspace ask` in ContextSpace). Otherwise proceed; the owner can still redirect while implementation runs.

## Gate 2: verify after building

Runs after code review passes and before committing.

1. Serve the baseline build and the candidate build on two local ports with the same realistic disposable fixture data. Run `node <skill-dir>/scripts/capture.mjs` against each into a fresh directory with the **exact same steps and order**: `before` for baseline and `after` for candidate.
2. Fill in [the cold user check prompt](references/user-check-prompt.md) with `{{MODE}}` set to `before-after`, a one-sentence description of the app (`{{APP_CONTEXT}}`), the screenshot folder (`{{SHOTS}}`), the user's tasks (`{{TASKS}}`), and the output path (`{{OUT}}`). Run it with a **fresh model that has never seen the code, plan, or diff** — from a different vendor than the builder whenever available:
   - **Claude Code:** `env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT claude -p "Read <prompt> and do it." --permission-mode plan --add-dir <shots> < /dev/null`
   - **Codex:** `codex exec -s read-only -C <shots> -i <png>... - < <prompt>`
3. **Handle the verdict:**
   - **BLOCK** if a task cannot be finished, any coherence item fails on a changed screen, or any screen's score drops. Fix blockers like code-review findings, then re-capture into a fresh folder and re-check (at most 3 rounds).
   - **PASS** otherwise. Move non-blocking polish ideas to your project's follow-up list.
4. **Save evidence.** Keep the report and screenshots together (for example under `design/evidence/<slice>-<date>/`). Include at least one before/after pair and the screen scores in the PR description.

## Pictures in the documents, not only words

Every gate document embeds its screenshots inline with markdown images using paths relative to that markdown file, so reviewers see them directly (in GitHub or ContextSpace's Artifacts reader).

- **Proposal:** pair today's screenshots beside the proposed mockup PNGs screen by screen ("Today" vs "Proposed"); use ASCII sketches only as a supplement.
- **Check reports:** include a picture for every screen judged.
- **Copy reports together with their pictures:** when moving a report out of a temporary or cache directory, copy every referenced image into the evidence folder, rewrite every link to a relative path, and verify every link resolves.

## The coherence checklist (both gates)

- **Same thing, same look.** One card or list style per kind of thing on a screen.
- **Each item once.** No item or group listed twice on the same screen.
- **Same name and count everywhere.** Overview cards, full pages, search or jump dialogs, sidebars, and home screens agree.
- **Plain words.** Avoid internal jargon where a person expects plain language: raw file paths as titles, format words like "markdown", cryptic counters or shortcut labels, or raw branch/ID syntax when a human title exists.
- **Purpose in three seconds.** Every section heading tells a first-time user what it holds and why they would look there.
- **Before vs after.** "Would I understand this tomorrow?" Score each screen 1–10 (baseline score in Gate 1; before and after in Gate 2, where no changed screen's score may drop).

Read the full procedure in [references/user-check.md](references/user-check.md), the fill-in template in [references/user-check-prompt.md](references/user-check-prompt.md), and the starter Playwright capture helper in [scripts/capture.mjs](scripts/capture.mjs).
