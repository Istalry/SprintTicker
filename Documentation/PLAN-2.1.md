# Plan 2.1: one way to edit History, and updates in one click

Two independent pieces of work, planned on 2026-12-10. Each can ship on its own.

- **History editing (H):** the Day strip gets the Calendar's handles, and both get finer, easier handles.
- **Updates (U):** a real update popup, then download, install and restart in one click.

**Status:**

| Part | Where it stands |
|---|---|
| H, History editing | **Done** (2026-12-10), H1-H5, not released. Your answers are under "Your decisions". |
| U, Updates | **Done** (2026-12-10), U0-U6, not released. Your answers and what changed from the plan are under "Your decisions" and "As built". |

---

## H. One way to edit an entry in History

### What is wrong today

The same entry is edited three different ways depending on where you click.

| Where | Click on an entry | Drag | Handles |
|---|---|---|---|
| Calendar | Selects it; a second click opens Correct / Split / Move / Delete | Moves it, also to another day | Start and end, when selected |
| Day strip | Opens the Correct dialog at once | Nothing | None |
| Day table | ⋯ menu; the pencil renames the task (own work only) | Nothing | None |

The Calendar's handles are also coarse:

- They snap to **15 minutes** (`CALENDAR_SNAP_MINUTES`, `shared/calendar.ts:13`).
- An entry can't be resized below **15 minutes** (`resizedEntry`).
- The grab area is the 8 × 24 px pill only (`CalendarBlock`, `WeekCalendar.tsx:516`).
- Nothing shows the new time while you drag.
- The keyboard can select and delete, but not move or resize.

### The target

**Every view edits an entry the same way:**

1. Click selects the entry. Handles appear on its two edges.
2. Drag the body to move it. Drag an edge to change its start or end.
3. Click it again, or use ⋯, for Correct… / Split in two… / Move… / Delete….

Selecting a row in the Day table selects the same block in the strip, and the other way round.

**Finer handles:**

- **Snap to 5 minutes.** Hold **Alt** while dragging for 1-minute steps.
- **Minimum length: one step** (5 min, or 1 min with Alt) instead of 15.
- **A wider grab zone:** the whole edge, about 8 px, keeps the small pill as its visible mark.
- **A live time label** while dragging, for example `10:05 – 11:20 (1h 15m)`.
- **Keyboard on a selected entry:** arrows move it by one step. Shift + arrows move the end; Alt + arrows move the start.

Unchanged: the edge you don't drag keeps its exact time, to the second. A closed week still asks first, an overlap still offers its fixes, and every change goes through `updateWorklog` with Undo, as today.

### Steps

| Step | What | Done when |
|---|---|---|
| H1 | Move the drag logic out of `WeekCalendar` into one hook, `useEntryDrag(axis)`, shared by both views. Pure maths stays in `shared/calendar.ts`. | The Calendar works exactly as before on the hook; its tests pass unchanged. |
| H2 | Finer handles: 5-min snap, Alt for 1 min, one-step minimum, wider grab zone, live time label. | Tests drag by 5 min and by 1 min with Alt; resize to 5 min. |
| H3 | Day strip: select instead of opening Correct; handles; drag to move and resize, horizontally; the same second-click menu. | `history-day.test.tsx` drags a block and an edge, and asserts the `updateWorklog` call. |
| H4 | Day table and strip share one selection. | Clicking a row highlights its block, and the other way round. |
| H5 | Keyboard move and resize, in both views. | Arrow-key tests in both views. |
| H6 | UI/UX review (`ui-ux-behaves`, `ui-design-review`), docs, pictures (`pnpm docs:images`), CHANGELOG. | USER-GUIDE's History section describes the one way. |

### Your decisions (answered 2026-12-10)

1. **Snap step:** 5 min, and 1 min with Alt held.
2. **Minimum length:** one step: 5 min, or 1 min with Alt.
3. **Day strip click:** selects, like the Calendar; a second click opens the actions.
4. **Handles:** only on the selected entry.
5. **The table's pencil:** gone; renaming your own work is **Rename…** in ⋯.

Decided while building it:

- **A dragged edge lands on the clock's five minutes**, not on a shift of five: 10:03 dragged lands on 10:05 or 10:10, never 10:08. The edge left alone keeps its time to the second.
- **An arrow key goes to the next mark** that way (10:03 → 10:05), and the change waits for Enter or for leaving the entry, so six presses send one correction, not six.
- **A drag dropped back where it began changes nothing**, and a gesture that ends where it began sends nothing.

---

## U. Updates: a real popup, and update in one click

### What exists today

- `UpdateChecker` (`src/main/updater/update-checker.ts`) asks GitHub's `releases/latest` 30 s after launch, then daily. You can switch it off in Settings.
- A banner says "SprintTicker X is available" with **View release**, which opens the page in your browser. You download and install by hand.
- `latest.yml` is already attached to every release, and `electron-builder.json` already has a `publish` block "for electron-updater later".

### This reverses a recorded decision

ROADMAP §2 closed the download on 2026-09-09: *"The download is not planned."* The reasons were:

- Unsigned updates would trigger SmartScreen on every update, and some would be blocked.
- A signing certificate costs money every year and now needs a hardware token.

That reasoning was never measured. An updater downloads with Node, not a browser, so the installer may not carry the "downloaded from the internet" mark that SmartScreen reads. **So U0 measures it first**, and the plan continues only if the result is acceptable.

### The target

**When a new version is published:**

1. A popup in the window says *SprintTicker 2.1.0 is ready* and shows the release notes. It offers **Update and restart** (the primary button), **Later**, and **Skip this version**.
2. **Update and restart** downloads with a progress bar, checks the file against `latest.yml`'s SHA-512, installs silently and starts the new version.
3. Before quitting, the app waits for any 10-second Undo hold to end and sends what is queued. It then quits the normal way, clearing the bar and closing the Stream Deck socket, like End my day's shutdown (`EndDayShutdown`).

**What does not change:**

- The popup never takes the focus (CLAUDE.md §5). When the window is hidden, a toast announces the update instead, and clicking it opens the window.
- A running session keeps running. The new version reopens it from the database, as after any restart.
- The **portable** build can't replace itself, so it keeps **View release**.
- The automatic check stays switchable off. Settings text changes from "Nothing is downloaded or installed" to say exactly what is.

### Steps

| Step | What | Done when |
|---|---|---|
| U0 | **Measure.** Build two unsigned versions and update one to the other by the updater's own method, on this machine: a download without a browser, then a silent `setup.exe /S --updated`. Record whether SmartScreen, Defender or UAC asks anything, for a per-user and a per-machine install. | A written result in ROADMAP §2. If SmartScreen blocks, stop and decide again. |
| U1 | **Updater service in main**, its downloader and installer runner injected, so tests never download or spawn anything. Choose between `electron-updater` and our own small updater (decision 2). | Tests: found, downloading, hash mismatch refused, install started, failure reported. A failure never reads as "up to date" (audit F-18). |
| U2 | **Safe restart:** set `quitting`, wait for the Undo hold, drain the queue for at most 30 s, run the normal quit, then start the installer. | Tests, with fakes, that a pending Undo or queue delays the install, and that the quit path still clears the bar. |
| U3 | **The popup**, a `useModal` dialog: version, notes, progress, the three buttons, an error state with **Try again** and **View release**. Release notes shown as plain text, never HTML. | Renderer tests for every state. UI/UX review. |
| U4 | **Release side:** make sure the packed app carries `app-update.yml` and that `latest.yml` names the setup file. `verify:packed` checks both. | A packed build passes `verify:packed`. |
| U5 | **End to end, before any release:** a packed 2.1.0-test updates itself to 2.1.0 from a local feed on localhost, on a throwaway profile. | The new version starts, with its session restored. |
| U6 | Docs: README "Updates", USER-GUIDE, ROADMAP §2 (the reversed decision and its date), SECURITY.md (the new download request), CHANGELOG. | `docs:check` passes. |

### Your decisions

1. **Go ahead with U0?** It reopens the 2026-09-09 decision, and the rest depends on its result.
2. **`electron-updater` or our own small updater?**
   - `electron-updater` is proven, but adds about 10 packages to what ships. It also makes `dependencies` and the externals list grow, which `runtime-dependencies.test.ts` holds equal.
   - Our own updater would be about 200 lines: read `latest.yml`, download, check the hash, run `setup.exe /S`. It adds no dependency, but the NSIS edge cases become ours.
   - **Recommended:** `electron-updater`, unless U0 shows a problem that only our own updater avoids.
3. **When to download:** only on the click, as you described? Or in the background, so the click only installs and restarts?
4. **Skip this version:** keep it, or only Later?
5. **The portable build:** keep **View release**, or drop the portable build when installs update themselves?

### As built (2026-12-10)

- **U0:** no SmartScreen, no Mark of the Web on the download, no UAC prompt for the per-user install. Smart App Control was off on this machine. A per-machine install was not measured; its installer asks for administrator rights by design.
- **Decisions:** `electron-updater`, bundled by Vite (a devDependency, so nothing new ships in `dependencies`); download on the click; **Later** only; the portable build keeps **View release**.
- **The popup is the existing banner**, with **Update and restart**, a progress bar and an error state. The header's Status panel shows the same bar. No release notes are shown; **View release** opens them.
- **The installer's own relaunch never fired** (`--force-run`, measured twice). So the app writes a PowerShell helper beside the download and starts it as it exits: the helper waits for the app to end, shows a small *Installing* window, runs the installer silently, and starts the app again with its own switches. It starts the old version if the install failed.
- **Signed updates** (added 2026-12-10, after reading how gitgud does it): `latest.yml` is signed with an Ed25519 release key, and the app refuses a release whose signature does not match, before downloading anything, and a download whose SHA-512 is not the signed one. Measured: a release signed with another key was refused with nothing downloaded; the correctly signed one installed and reopened.
- **U5:** a packed test build updated itself to the next from a feed on localhost (`--update-feed`), on its own app id and profile; the last runs reopened on the new version. **A per-user install in a folder chosen at install** updated in that folder and reopened from it, with nothing written to the default folder. **The portable build** showed **Later** and **View release** only, and refused an install asked through the bridge without downloading anything. An install for every user was not measured: the app asks for administrator rights when it cannot write to its own folder, wherever that is. Session restore after the update was not tested separately: the new version reopens the database as any restart does.

---

## Order

H and U touch different files and can run in parallel. U0 should come first in U, because the answer can cancel the rest. Both land in 2.1.0.
