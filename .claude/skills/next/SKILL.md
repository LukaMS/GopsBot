---
name: next
description: Continue the GOPS improvement plan. Pick the next unchecked task from docs/IMPROVEMENT_PLAN.md (or the task ID given), implement and verify it, tick it off, log it in docs/PROGRESS.md, and commit.
argument-hint: "[task id, e.g. 4.1]"
---

# Continue the GOPS improvement plan

Requested task: `$ARGUMENTS`. If this is empty, pick the next task automatically.

## 1. Get oriented

1. Read `docs/PROGRESS.md`, especially **Status** and **Working notes**. The notes record tool quirks on this machine; follow them.
2. Read `docs/IMPROVEMENT_PLAN.md`. In §3 the open tasks are listed in execution order; §5 repeats the order with each task's model.
3. Run `git status` and `git log --oneline -5`. If there are uncommitted changes, ask the user what to do with them before starting.

## 2. Choose the task

- If a task ID was given, do that one.
- If the arguments come from Claude Control Center ("Work on <id> (<title>) now…"), the task ID is the number at the start of the title, for example `2.4`.
- Otherwise, take the **first unchecked task in §3**, in file order. Control Center uses the same order to pick the model for the run.
- Exception: if a long training run is going in the background, take the next unchecked task that doesn't need the CPU (a UI task) instead, so the run isn't disturbed.
- Before writing code, tell the user in one or two sentences which task you're starting and its "done when" check. Then proceed without waiting. Only stop to ask if the task has a real decision the plan doesn't settle, for example Phase 6 feature choice or how much compute to spend.

## 3. Do the task

- Read the code you'll change before changing it. Follow `CLAUDE.md`: fixtures for rule or observation changes, the observation version, storage compatibility, and the UI checks.
- Large tasks (**[L]**) may span sessions. Finish a coherent, tested slice, then record exactly what remains in `docs/PROGRESS.md` and leave the checkbox unticked.
- Training tasks: compare any new policy against `training/reports/league-release-v1/` with the `league` command, and report the numbers.
- Long-running commands (training, big leagues) go in a background task. Don't block on them.

## 4. Verify

Run everything relevant and fix what fails:

- **Web:** `npm run lint`, `npm test` and `npm run build` in `web/`, plus `npx playwright test --project=chromium --project=mobile-chromium` when UI or flows changed.
- **Training:** `.venv/Scripts/python -m pytest training/tests -q`.
- **UI changes:** screenshots at 1366×860 and 390×844. Look at them, and stop any dev server you started; the port-4173 cleanup is in the working notes.

## 5. Record and commit

1. Tick the task's checkbox in `docs/IMPROVEMENT_PLAN.md`. **Don't change the rest of the checkbox line:** Control Center matches tasks by that text. If the result differs from the plan, add an indented `- ✅ …` line under the task instead.
   - If the task produced follow-up work, add it as a new task in execution order, with a model in the §5 table.
2. Update **Status** in `docs/PROGRESS.md` (done / next), and add a log entry: what changed, key files, findings or numbers, gotchas.
3. Commit with a message naming the task ID, ending with the Co-Authored-By trailer from the system instructions.
4. **Don't push** unless the user asks. A push to `main` redeploys the public site.

## 6. Report

Tell the user, briefly:
- what was done and how it was verified, including anything that was **not** verified;
- the next task in the order.

Then ask whether to continue.
