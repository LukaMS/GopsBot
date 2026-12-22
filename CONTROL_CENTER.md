# Writing tasks for the Claude Control Center

This project is run from the Claude Control Center, a local dashboard that starts Claude Code on the tasks in this project's plan. It can run several tasks at once, but only when the plan says enough about each one.

**Use this file when you write or change a plan, a task list or a single task.**

## The task format

Write each task as a checkbox heading with fields under it:

```markdown
## Stage 1: Accounts

### [ ] A-01 Login endpoint
- **Goal:** a user can sign in with email and password.
- **Deps:** none
- **Files:** `server/auth/`, `test/auth.test.js`
- **In:**
  - `POST /api/login` returns a session cookie
  - wrong password gives a 401 with no hint which part was wrong
- **Out:** password reset (A-04)
- **Verification:** `npm test -- auth` passes

### [ ] A-02 Login screen
- **Goal:** the sign-in form, against the API shape in A-01.
- **Deps:** none
- **Files:** `web/src/views/Login.tsx`, `web/src/views/Login.css`
- **Verification:** `npm run build` passes; the form shows the 401 message

### [ ] A-03 Android release build
- **Goal:** a signed release APK.
- **Deps:** A-01, A-02
- **Files:** `android/`
- **Load:** high CPU, high memory
- **Verification:** `./gradlew assembleRelease` succeeds
```

A-01 and A-02 run at the same time. A-03 waits for both, then has the computer to itself.

| Field | What it does | If you leave it out |
|---|---|---|
| ID in the heading (`A-01`) | A stable name that **Deps** can point to: capital letters, a dash or dot, a number | Nothing can depend on the task |
| **Deps** | Task IDs that must be done first. `A-01 to A-04` and `none` work too | It can start at any time |
| **Files** | Every file, folder or pattern the task will change | **The task runs alone in the project** |
| **Load** | `high CPU`, `high memory`, or both | Treated as light |
| **Parallel** | `no`: always run alone in the project. `yes`: may run next to others even without **Files** | Decided from **Files** |
| **Model** | `haiku`, `sonnet`, `opus` or a full model ID, for this task only | The project's model |

Everything under the heading is given to Claude as the task's description. The other field names (Goal, In, Out, Verification) are for the reader; use what helps.

### Files

- Paths are relative to the project folder. Put them in backticks.
- A folder covers everything in it: `server/auth/`. Patterns work: `web/src/**/*.css`.
- List files the task will create, its tests, and shared files it has to touch, such as `package.json`, a route list, translations or a database schema. Two tasks that both list `package.json` don't run together.
- Write `none` for a task that changes nothing, such as research or a review.
- Don't list the plan file itself. The dashboard ticks it.
- Be exact. `src/` is safe but blocks every other task in `src/`. A file you forgot may end in a merge conflict.

### Load

Mark a task when it would slow the computer down for anything next to it:
- **high CPU:** full release builds, native or Gradle builds, long test suites, video or image processing
- **high memory:** emulators and simulators, Docker stacks, local AI models, large data imports

Ordinary editing, type checks and small test runs are not heavy. By default a heavy task runs alone on the whole computer, so marking too much makes everything wait.

### Parallel: no

Use it when separate files aren't enough to keep tasks apart:
- dependency or framework upgrades, renames and refactors across the project
- database migrations against a shared database
- anything that needs a fixed port, a connected phone or another thing there's only one of

## Planning so that more runs at once

1. **Split by area, not by layer of work.** "Orders page" and "Settings page" can run together. "Add all the types" then "add all the screens" can't.
2. **Put shared groundwork first,** in one small task: types, schema, routes, new packages. Let the rest depend on it.
3. **Agree on the interface in the task text,** as A-02 does above, so two sides can be built at once.
4. **Keep hot files out of most tasks.** If every task must edit `App.tsx`, add one last task that wires everything in.
5. **Only add real dependencies.** Each one makes tasks wait for each other.
6. **One session per task.** If it needs more than one sitting, split it. If it takes five minutes, join it with another.
7. **Say how to check it.** The task runs with nobody watching, so give the command that proves it works.

Each task branch starts from the project's main branch. If a task builds on code from another task, that branch has to be merged first, so put a stage boundary there.

## Other formats

Tables work, with the same names as columns:

```markdown
| ✓ | ID | Task | Needs | Files | Load |
|---|---|---|---|---|---|
| [ ] | F-01 | Orders page | — | `web/src/Orders.tsx` | |
| [ ] | F-02 | Import old orders | F-01 | `scripts/import.js` | high memory |
```

So do lists, with indented fields:

```markdown
- [ ] F-03 Fix the date format
  - **Files:** `web/src/dates.ts`
```

`[ ]` is to do, `[x]` is done, and `[~]` is in progress (or built and waiting for a check, if the file's legend says so).

Special marks inside a task:
- `🟡` on a line marks a choice for the owner. Write the options and the default: `🟡 Hosting: Netlify (default), or Cloudflare Pages`. The owner can answer it before the task starts, and the answer is written under it as a `✅` line. Follow it.
- `⏸` on a line pauses the task until the owner answers.
- An **Owner** or **Lane** column with `YOU` marks a task the owner does. Claude skips it.

## When the dashboard starts you on a task

- **You may be in a separate work folder** (a git worktree) next to other running tasks. The prompt says so. Then:
  - work only in that folder, never in the main project folder
  - stay within the task's **Files**; if you must go outside them, keep it small and say so in your summary
  - don't tick the plan file, even if this project's rules say to; `complete_task` does it
  - install packages if they're missing, and use a free port for servers
- **Commit your work** to the branch you're on. The owner reviews and merges it.
- **Report with the `control-center` tools:**

| Tool | Use it to |
|---|---|
| `log_progress` | Post a short note at each major step |
| `ask_user` | Ask the owner something only they can decide, and wait for the answer. Give options and your recommendation |
| `add_task` | Record follow-up work instead of doing it now. Set `files`, and `load` if it's heavy, so it can run next to other tasks |
| `update_task` | Change a task's title, description, status, model, files, load or parallel |
| `complete_task` | Finish, with 2–4 sentences on what changed and how you checked it |
| `block_task` | Stop because you can't go on, with the reason |
| `get_next_task`, `get_project_status`, `list_projects` | See what's open |

Fields set in the plan file can only be changed in the plan file, not with `update_task`.

## For the owner

- **Turn it on:** Settings → Runs & queue. Raise "Runs at the same time" and "Of those, at the same time in one project".
- **It needs** a git repository and **Branch per task** on. Projects that run their own command (`/auto-next`) run one task at a time. To change that, set "Start next runs" to "The dashboard's task prompt" in the project's Settings.
- **`.env` and similar files:** list the gitignored files Claude needs in `.worktreeinclude`, one per line, so they're copied into the work folders.
- **Tell Claude about this file.** Add a line to the project's `CLAUDE.md`: `When you write or change tasks, follow CONTROL_CENTER.md.`
