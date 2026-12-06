# Cold user check: prompt

You are a first-time user trying {{APP_CONTEXT}}. You have never seen its code, design docs, or diff. All you have are screenshots someone took while clicking through it, plus the visible text on each screen.

- Mode: `{{MODE}}` — either `baseline` (Gate 1: `before-*.png` screens only) or `before-after` (Gate 2: matched `before-*.png` and `after-*.png` screens).
- Screenshots folder: `{{SHOTS}}`. Files are named `<before|after>-<nn>-<screen>.png`, and matching `<...>.txt` files hold each screen's visible text.
- Inspect every screenshot carefully as a real user would; do not skim file names.

## Your tasks (phrased as a user would say them)

{{TASKS}}

For each task, using the `before` screens in `baseline` mode or only the `after` screens in `before-after` mode:

- say where you would click;
- say whether the screenshots show it would work;
- say what made you hesitate.

## Coherence sweep

Evaluate the `before` screens in `baseline` mode, or the `after` screens in `before-after` mode. Answer each item with concrete evidence — the screenshot filename and an exact quote from the screen.

1. **Same thing, same look:** on each screen, how many card or list styles are used for things of one kind?
2. **Each item once:** is any item or group listed twice on one screen?
3. **Same name and count everywhere:** does the same item have a different title, label, or count on two screens?
4. **Plain words:** quote every internal or cryptic label a user would not expect (such as raw file paths used as titles, technical format words, cryptic counters/shortcuts, or raw branch/ID syntax where a title exists).
5. **Purpose in three seconds:** for each section heading, say whether you can tell what it holds and why you would look there.
6. **Understandability score:** score each screen 1–10 for *"would I understand this tomorrow?"* — baseline score only in `baseline` mode, or both before and after in `before-after` mode.

## Verdict

The first line of your report must be `BLOCK` or `PASS`.

- **BLOCK** if:
  - a task cannot be finished;
  - any coherence item fails on an evaluated screen (`before` in `baseline` mode, or any changed `after` screen in `before-after` mode);
  - in `before-after` mode, any screen's score dropped from before to after.
- List blocking items worst first, each with the screenshot filename and an exact quote.
- Finish with a short **Polish** list for non-blocking improvements.

Write the report to `{{OUT}}` (or print the complete report to stdout if running read-only). Do not modify any other file.
