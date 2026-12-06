# The cold user check

A verification step for every UI change a person sees. Gate 1 runs it in `baseline` mode on today's screens before building; Gate 2 runs it in `before-after` mode after code review passes and before committing.

**Why:** code reviews confirm that code works, tests pass, and edge cases are handled, but they do not judge whether the resulting screens make sense together. Inconsistent card styles, duplicated items, mismatched counts, and internal jargon slip past code review until a real user opens the app.

## Who runs it

- A fresh model session that has **never seen the code, design doc, or diff**.
- From a **different vendor** than the builder whenever one is available.
- Given **only**:
  - the screenshots (`before` only in Gate 1 `baseline` mode; matched `before` and `after` sets in Gate 2 `before-after` mode);
  - the visible text extracted from each screen;
  - 2–4 plain-English user tasks;
  - the checklist in [user-check-prompt.md](user-check-prompt.md).

## What it gets

1. **Screenshots captured by clicking through the real app**, never by jumping directly to hidden URLs.
   - Run the baseline (and candidate in Gate 2) builds against disposable realistic fixture data at desktop light (`1440×900`), compact dark (`1100×700`), and narrow/mobile (`420` wide).
   - In Gate 2, capture one set **before** (baseline) and one **after** (candidate) of the exact same screens in the exact same order.
   - Include every screen that displays the changed concept (for example: summary card, list page, search/jump dialog, sidebar, and detail view).
2. **Two to four tasks phrased as a real user would say them**, for example:
   - *"Where are the rollout notes the assistant wrote?"*
   - *"Which project has an active run right now?"*
   - Name what the person wants to accomplish — never name buttons, tabs, or internal labels.
3. **The visible text of each screen** (`document.body.innerText` saved as `<name>.txt`), so the reviewer can quote exact wording without misreading pixels.

## What it answers

For each task (using the `before` screens in `baseline` mode, or only the `after` screens in `before-after` mode):

- where the user would click;
- whether the screenshots show it would work;
- anything that caused hesitation.

Then a coherence sweep over the evaluated screens:

- **Same thing, same look.** Things of one kind share one card or list style. Count the styles on each screen.
- **Each item once.** No item or group is listed twice on the same screen.
- **Same name and count everywhere.** Titles, counts, and identifiers match across overview cards, pages, search dialogs, sidebars, and home views.
- **Plain words.** Quote every internal, technical, or cryptic label a user would not expect (raw paths used as titles, file-format jargon, unexplained symbols or shortcuts, raw branch/ID strings when a readable title exists).
- **Purpose in three seconds.** Each section heading clearly states what it holds and why someone would look there.
- **Understandability score.** *"Would I understand this screen tomorrow?"* Score 1–10 for each screen (baseline only in Gate 1; before and after in Gate 2).

## Verdict

- **BLOCK** if:
  - a task cannot be finished;
  - any coherence item fails on an evaluated screen;
  - in `before-after` mode, any screen's score drops from before to after.
- **PASS** otherwise. Record non-blocking polish items in a follow-up backlog rather than ignoring them.
- In Gate 2, treat every `BLOCK` like a blocking code-review finding: fix it, capture fresh screenshots into a new folder, and re-run the check (at most 3 rounds).

## Running it

1. Copy [user-check-prompt.md](user-check-prompt.md) to your scratch folder and replace `{{MODE}}` (`baseline` or `before-after`), `{{APP_CONTEXT}}`, `{{SHOTS}}`, `{{TASKS}}`, and `{{OUT}}`.
2. Run a fresh read-only session from another vendor:
   - **Claude Code:**
     ```bash
     env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT claude -p "Read <prompt> and do it." --permission-mode plan --add-dir <shots> < /dev/null
     ```
   - **Codex:** pass every PNG explicitly with `-i` so the vision model inspects each image (read-only sandbox prints the report to stdout; redirect to `<out>`):
     ```bash
     args=(); for f in <shots>/*.png; do args+=(-i "$f"); done
     codex exec -s read-only -C <shots> "${args[@]}" - < <prompt> > <out>
     ```
3. Save the final report alongside the screenshots (for example `design/evidence/<slice>-<date>/user-check.md` with relative image links) and verify every image link resolves.
