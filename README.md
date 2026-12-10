<p align="center">
  <img src="packages/desktop-app/public/icon.png" width="96" alt="SprintTicker icon">
</p>

<h1 align="center">SprintTicker</h1>

<p align="center">
  <em>A time tracker for the BUSY Bar — your task, your timer and your day, on the LED bar on your desk.</em>
</p>

<p align="center">
  <a href="https://github.com/Istalry/SprintTicker/actions/workflows/quality.yml"><img src="https://github.com/Istalry/SprintTicker/actions/workflows/quality.yml/badge.svg" alt="Quality"></a>
  <a href="https://github.com/Istalry/SprintTicker/releases/latest"><img src="https://img.shields.io/github/v/release/Istalry/SprintTicker?label=download" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D6" alt="Windows 10/11 x64">
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT">
</p>

<p align="center">
  <img src="docs/images/bar-hero.webp" width="608" alt="The bar cycling through a tracked task at 01:24, the paused screen, the Lunch scene and a Slack banner">
</p>

<p align="center">
  <a href="https://github.com/Istalry/SprintTicker/releases/latest"><b>⬇️ Download</b></a> ·
  <a href="Documentation/USER-GUIDE.md"><b>📖 User guide</b></a> ·
  <a href="https://istalry.github.io/SprintTicker/"><b>🌐 Docs site</b></a> ·
  <a href="#-features"><b>✨ Features</b></a>
</p>

https://github.com/user-attachments/assets/1b92dc52-8c89-4097-917a-e5fe35775f69

> [!NOTE]
> Not affiliated with, endorsed by, or supported by Flipper FZCO. "BUSY Bar" is
> their product; this is a third-party companion app for it.

A Windows desktop companion for the **BUSY Bar** — a small USB device with a
72×16 RGB LED matrix on the front. The app tracks what you are working on and
puts it on the bar: the current task, a timer, the day's ceremonies, and
Windows notifications from the apps you choose, arbitrated so the most important
thing holds the display rather than the most recent thing.

It ships with a Stream Deck plugin that puts the session on keys, and a canvas
emulator so the whole thing can be developed with nothing plugged in.

**No BUSY Bar? It still works.** Answer *I have neither* in the first run
and SprintTicker is a time tracker with a mini timer, OpenProject and Jira
sync, and End my day; add a bar later and nothing is lost.

<table>
  <tr>
    <th width="50%">🟢 With a BUSY Bar</th>
    <th width="50%">💻 Without one</th>
  </tr>
  <tr>
    <td><img src="docs/images/app-session-tracking.png" alt="Today, with the bar's preview in the header, tracking OP-12 at 01:24"></td>
    <td><img src="docs/images/app-nobar-session.png" alt="Today in no-bar mode: no preview, the same session and worklogs"></td>
  </tr>
  <tr>
    <td>The preview in the header shows what the bar shows, frame for frame.</td>
    <td>The same four places; only the bar's own settings step aside.</td>
  </tr>
</table>

## 👀 At a glance

| | |
| :---: | :--- |
| <img src="docs/images/bar-tracking.webp" width="304" alt="Tracking: green stopwatch, task OP-12, 01:24"> | ⏱️ **Tracking** — the task on top, the time below, the stopwatch's hand ticking. |
| <img src="docs/images/bar-paused.webp" width="304" alt="Paused: amber stopwatch, two pause bars before OP-12, the time below"> | ⏸️ **Paused** — Pause again within 4 s stops, later it resumes; a wheel click interrupts. |
| <img src="docs/images/bar-standup.webp" width="304" alt="Daily Stand... with a meeting icon, 00:00"> | 🗣️ **Stand-up** — its own timer, three people at a table taking turns to speak. |
| <img src="docs/images/bar-banner.png" width="304" alt="A Slack banner: Mira, New message"> | 🔔 **Notifications** — from the apps you allow, with their own icon. |
| <img src="docs/images/bar-scene-lunch.webp" width="304" alt="The Lunch scene"> | 🥪 **Lunch, Away, meetings** — full-screen scenes while you are not at your desk. |
| <img src="docs/images/bar-scene-task-done.webp" width="304" alt="DONE! with a green check"> | ✅ **Done** — a moment of celebration when a task is finished. |

## 🧭 What this is

- 👤 A **personal, single-user desktop app.** Everything lives in a local SQLite
  database and talks to one device over USB.
- 🪟 **Windows-only in practice.** The notification listener drives PowerShell
  against the Windows Action Center database, and packaging targets `win-x64`.
- ⚠️ **Unsigned.** There is no code-signing certificate, so Windows SmartScreen
  warns on first launch. See [Packaging](#-packaging).

## 🚫 What this is not

- Not a team or multi-user product. No server, no account, no telemetry. The one
  requests it makes are an update check against GitHub, which sends nothing
  about you and can be turned off, and the update's download when you click
  **Update and restart** — see [Updates](#-updates).
- Not a general BUSY Bar SDK. It speaks enough of the device's HTTP API to do
  its own job; the device's own documentation is the reference.
- Not signed. Releases are built by CI and attached to a GitHub Release, but
  without a certificate SmartScreen warns on first run, so in-app updating
  stops at telling you a new version exists.

## 🚀 Quick start

1. ⬇️ **Download** the installer from the
   [latest release](https://github.com/Istalry/SprintTicker/releases/latest) and
   run it — SmartScreen will ask, see [Installation](#-installation).
2. 🔌 **Answer the first run**: where your tasks are, what is on your desk,
   your day. Every step is optional.
3. ▶️ **Pick a task and press Start.** Connect OpenProject or Jira whenever you
   like; until then, local tasks work on their own.

<p align="center">
  <img src="docs/images/app-setup-wizard.png" width="49%" alt="First run, step 1: where are your tasks?">
  <img src="docs/images/app-setup-wizard-nobar.png" width="49%" alt="First run, step 2: what's on your desk? I have neither">
</p>

---

## ✨ Features

### 🗂️ The window

Four places -- **Today**, **Tasks**, **History** and **Settings** -- and a
header with the bar's preview, the Work / Lunch / Away mode, the mini timer,
**End my day**, and one word for how things stand (**All good**, **2
waiting**, **Sending stopped**, **Not set up**, **Update**, **Bar offline**)
that opens the details. **Ctrl+K** offers every action your state allows. Settings is six groups with a search box that knows the settings'
old names; the developer tools stay hidden until you ask for them.

### ⏱️ Time tracking

Timestamp-based sessions with start / pause / resume / finish, a live tracker on
the bar, and a local worklog history: each day as a timeline with the time
you didn't time, the week as a timesheet, **Check my week**, **Add time** and
**Split in two**, and a CSV export. Everything you stop, discard, correct or
move waits ten seconds for **Undo** before it is sent, and **End my day**
shows the day's entries, sends them, and can shut the PC down afterwards. A session left
running overnight or over the weekend is paused at your last activity and you
are asked when you stopped, while overtime past midnight runs on untouched; a
session is logged as one worklog per day it ran on, and a long pause starts a
new one. A worklog already sent can be corrected or
deleted from History, and the change reaches Jira or OpenProject through
the sync queue. Persisted
through `better-sqlite3` with versioned schema migrations, so upgrading never
discards existing worklogs.

**Interrupt** starts a timer at once when someone comes to your desk -- one
click on the session card, in the mini timer or in the tray, a wheel click on
the bar, a Stream Deck key, or a keyboard shortcut from any app
(Ctrl+Alt+Shift+I; Switch, Previous and Back have theirs too). Your task
waits, paused; the interruption pauses and stops as a task does, its **Stop**
returns to your task, and its time goes to
the task you **place** it on -- or stays off your provider.

A **mini timer**, a small always-on-top window, shows the running task and its
time on screen, with or without a bar, beside the icon of whatever holds the
bar -- the session, a notification, a prompt, lunch:

<p align="center">
  <img src="docs/images/app-mini-timer.png" alt="The mini timer: OP-12, 01:24:10, pause, stop and switch buttons">
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/images/app-projects.png" alt="Projects and tasks: Moonlight Garden's tasks, yours first, then one unassigned and a teammate's"></td>
    <td width="50%"><img src="docs/images/app-history.png" alt="History: 4h 10m over four tasks today"></td>
  </tr>
  <tr>
    <td>📁 <b>Projects &amp; Tasks</b> — local, or synced from your tracker.</td>
    <td>📊 <b>History</b> — any day, broken down by task.</td>
  </tr>
</table>

🔎 **Hide empty**, on by default, keeps every project list short:
Tasks and the task picker hide the
projects with nothing to do that the lists would show. Tasks stars the
projects you use most, above the rest.

👥 **Unassigned and teammates' tasks**: every task list also shows the open
tasks nobody is assigned, and on request a teammate's task in progress, each
marked as such, after your own work. Timing an unassigned task for two minutes
assigns it to you (a start to glance at a task moves nothing); one someone took meanwhile stays theirs, and you are told who has it.

↗️ **Open on the provider**: an arrow beside a task opens it on Jira or
OpenProject in the browser, from the session, the task list or History.

🚀 **Start with Windows**, a switch in Settings, General and in the tray: at
sign-in SprintTicker starts in the tray, with no window. It reads what
Windows will do, so an entry switched off in Windows' Startup apps reads off.

### 🔷 OpenProject integration

Fetches projects and work packages over the REST API v3, updates a work
package's status when tracking starts or completes, and posts tracked durations
to `/api/v3/time_entries` as ISO 8601 durations.

Time entries go through an **offline sync queue**, ten seconds after you stop
so Undo can take them back: if the server is unreachable, the row waits with
exponential backoff and is sent when connectivity returns. Nothing billable is
dropped because a POST failed, and an entry the provider refuses says why and
is not retried.

Its **notifications become Windows toasts** -- assigned, mentioned, commented,
status changed, date alert, each switchable -- and optionally banners on the
bar. A click opens the work package.

Local **ad-hoc tasks** cover work that has no ticket. Their time stays in your
history and is never sent to the provider.

<p align="center">
  <img src="docs/images/app-providers.png" width="70%" alt="Settings, Account: the account line, the tasks to fetch, when a start and a Done move the task, and Advanced">
</p>

### 🟦 Jira Cloud integration

Projects, issues, worklogs and status changes, against a site URL, an account
email and an API token. Verified against a live Jira Cloud site.

Two things it does differently from the OpenProject adapter, both because Jira's
model allows it:

- **Status needs no configuration.** It reads Jira's `statusCategory`, which
  every workflow has, where OpenProject needs its states chosen in Settings ›
  Account, from the instance's own list.
- **Transitions are configured by name.** Jira has no writable status field — a
  status is reached by executing a transition — and a transition id means
  nothing outside the one workflow it belongs to, whereas the name usually
  carries across.

Which issues to fetch is a setting: by default your own, every open one nobody
is assigned, and a teammate's while it is in progress, each stored with whose
it is; or everything open, or your own JQL. The same vocabulary drives the
OpenProject adapter, each rendering it in its own dialect.

Its activity **becomes Windows toasts** too -- assigned, status changed,
commented, mentioned -- and optionally banners on the bar. Jira Cloud has no
notification feed, so the app reads the changes on the issues you follow off a
search, leaving out your own.

> [!NOTE]
> **Jira records time to the minute**, so a session shorter than 60 seconds
> cannot be stored there. The app keeps it in local history rather than
> queueing something the API will refuse.

### 🖥️ Front display rendering

Everything on the front matrix is rasterised in the main process to a 72×16 PNG
and uploaded to the device: 16×16 app icons, scrolling task titles, notification
banners, LED status colours and `.anim` animations.

Frames are hashed and identical frames skipped, so a tracking session sends
traffic on state change rather than on every tick.

A **canvas emulator** in the dashboard mirrors the same render, and
`pnpm dev:mock` runs the whole app with the hardware layer stubbed.

Every icon and scene is drawn for SprintTicker, and animated on the bar itself:

| | | | | | | |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| <img src="docs/images/bar-icon-stopwatch.webp" width="72" alt="Stopwatch"> | <img src="docs/images/bar-icon-stopwatch-paused.webp" width="72" alt="Stopwatch, paused"> | <img src="docs/images/bar-icon-bolt.webp" width="72" alt="A lightning bolt"> | <img src="docs/images/bar-icon-meeting.webp" width="72" alt="Three people at a table"> | <img src="docs/images/bar-icon-bell.webp" width="72" alt="Bell"> | <img src="docs/images/bar-icon-clock.webp" width="72" alt="Alarm clock"> | <img src="docs/images/bar-icon-burger.webp" width="72" alt="Burger"> |
| tracking | paused | interruption | stand-up | notification | end of day | lunch |

<p align="center">
  <img src="docs/images/bar-scene-away.webp" width="49%" alt="The Away scene: a steaming coffee cup">
  <img src="docs/images/bar-scene-eod.webp" width="49%" alt="The end-of-day scene: a moon, SEE YOU!">
</p>

### 🎛️ Physical input

Each control has one meaning: **Pause** says yes (pause, resume, dismiss)
and **Pause again** stops -- a task or an interruption; a **wheel click** starts an
interruption, or says no to a question; **turning** it opens a short menu --
DONE, DISCARD, the previous and recent tasks -- one entry at a
time. Back is not used. Any other task is chosen in the picker on the
computer, which Pause opens when nothing runs.

### 🔔 Windows notifications with priority preemption

The app watches the Windows Action Center and mirrors notifications from apps
you allow onto the bar, with each app's **real icon** resolved from its MSIX
manifest or its Start Menu shortcut and downscaled to 15×15.

<p align="center">
  <img src="docs/images/bar-banner.png" width="456" alt="A Slack banner on the bar">
</p>

Every claim on the display carries a score, and the highest score holds it:

| Claim | Score |
| :--- | ---: |
| 🧳 Away | 100 |
| 🎛️ Bar menu | 97 |
| 🥪 Lunch | 95 |
| 🌙 End my day question | 80 |
| 🥪 Resume question | 76 |
| 🗣️ Stand-up question | 75 |
| ⏸️ Nothing timing | 74 |
| 🔔 High-priority notifications | 70 |
| 💬 Default notifications | 65 |
| ⏱️ Your timer | 45 |

Per application you choose `Don't show`, `Default` or `High priority`; the table
decides what that means in context. With the ordering above, notifications do
not interrupt Lunch or Away — that is the scores working as configured, and
every row is editable in **Settings → Desk devices → What the bar shows first**.

<table>
  <tr>
    <td width="50%"><img src="docs/images/app-notifications.png" alt="Windows notifications on the bar: the switch and each app known"></td>
    <td width="50%"><img src="docs/images/app-priority.png" alt="What the bar shows first: Away 100, Lunch 95, editable per mode"></td>
  </tr>
</table>

Notification text is **redacted from logs and from the diagnostics export** by
default. Launch with `--debug-notifications` to see it while troubleshooting.

### 🎹 Stream Deck

A plugin for Elgato's Stream Deck app puts the session on keys you place
yourself: the running task and its time, pause and resume, the task picker,
Interrupt, and three answer keys with one meaning each -- A says yes (done,
back, join, resume), B stops or waits, C throws away. Five keys, on a Stream
Deck Mini's six; Previous task and three Recent keys are there to add. It talks to the app on
this machine, and every key turns grey while SprintTicker is closed. See
[the plugin](#-stream-deck-plugin) below. Tried on Stream Deck Mobile and on
a physical Stream Deck Mini.

### 📅 Ceremonies and schedules

Configurable working hours, lunch and away detection, a stand-up prompt whose
Join switches the timer to the stand-up's task and back to your task after it,
and **End my day**, which the bar's **Pause** confirms and a **wheel click**
puts off. Lunch pauses the running task, and when it ends the window
and the bar ask *Back at your desk?* -- nothing restarts on its own; start or
resume a task during lunch and Lunch ends for the day instead. Locking the
computer only shows Away on the bar: the task keeps timing, and back after a
while you are asked whether that time was on it. No question
takes the window: each waits as a card on Today and in the mini timer, and a
reminder asks once when nothing is timing, a pause runs long, or an
interruption does.
Ceremonies happen on the working days you pick, less the holidays your
OpenProject instance lists, and the last one in a week closes it with a
reminder of the time logged.

<p align="center">
  <img src="docs/images/app-ceremonies.png" width="70%" alt="Settings, My workday: working days, stand-up, lunch, end of day, when the week closes, and the reminders' delays">
</p>

---

## 📋 Requirements

| | |
| :--- | :--- |
| **OS** | Windows 10/11 x64 |
| **Node.js** | `>=22.12.0` (`.nvmrc` pins `24.18.0`). Vitest 5 sets this floor. |
| **pnpm** | `>=11.0.0` (pinned to `pnpm@11.25.0` via `packageManager`) |
| **Git LFS** | **Mandatory** — see below |
| **Python** | Only to compile animations (the firmware's `seq2anim.py` and `seq2anim_v1.py`, with Pillow and colorlog). Nothing needs a C++ compiler: `better-sqlite3` ships prebuilt. |
| **Hardware** | A BUSY Bar over USB — optional; `pnpm dev:mock` covers the rest |

### 🗃️ Git LFS is mandatory

`Animations/` is ~1,800 PNGs stored in Git LFS. Cloning without LFS installed
leaves every one of them as a **130-byte pointer file**, and because
`electron-builder` copies the folder verbatim into `extraResources`,
`pnpm package:win` then succeeds and ships an installer whose animations are
broken. Nothing errors; you find out on the hardware.

```bash
git lfs install
```

Run that **before** cloning. If you have already cloned without it, `git lfs pull`
repairs the working copy.

**If you only want to read the code, skip the download.** A full clone pulls
roughly 15 MB of LFS objects, and LFS bandwidth is billed to this repository's
owner against a 1 GB monthly allowance — about 65 clones. When it runs out, LFS
fetches fail for *everyone* and the repository looks broken to people who have
done nothing wrong.

```bash
GIT_LFS_SKIP_SMUDGE=1 git clone https://github.com/Istalry/SprintTicker.git
```

That leaves `Animations/` as pointer files, which is fine for reading, editing
and running the test suite — nothing under `tests/` touches them. Run
`git lfs pull` before `pnpm dev` or `pnpm package:win`, or you get the silent
broken-animation build described above.

---

## 📦 Installation

### ⬇️ From a release

Download the installer from the
[latest release](https://github.com/Istalry/SprintTicker/releases/latest) and
run it. Nothing else is needed — the installer carries its own Node runtime,
native modules and animation frames.

**Windows will warn you on first run.** The build is unsigned, so SmartScreen
shows "Windows protected your PC" over an unrecognised publisher. Choose **More
info → Run anyway**. There is no way around this short of a code-signing
certificate; see [ROADMAP.md](ROADMAP.md) §2 for why one is not in place.

The portable executable is the same application without an installer. It still
keeps its database in the `userData` directory described under **First run**,
so it is portable in the "no install step" sense rather than the "leaves
nothing behind" sense.

### 🧑‍💻 From source

```bash
git lfs install
git clone <repository-url>
cd SprintTicker
pnpm install
```

`pnpm install` runs Electron's install script, which downloads Electron
itself. It is listed under `allowBuilds` in `pnpm-workspace.yaml`, so no
separate build approval step is needed on pnpm 11.

### 🧩 The native module

`better-sqlite3` is a native addon, but there is nothing to build: since version
13 it ships one prebuilt N-API binary per platform, which Node (for the tests)
and Electron (for the app) both load as it is. Alternating `pnpm test` and
`pnpm dev` needs no rebuild, and no compiler is involved on Windows x64.

---

## 🏁 First run

1. Launch the app; the first run opens on its own: your account (with
   **Test connection**), your desk (the bar, the Stream Deck plugin) and your
   day.
2. The device answers at `10.0.4.20` over USB, which is the default and needs no
   token — nothing to configure for a normal USB setup. Both the address and an
   API token are editable under **Settings → Desk devices → Connection** for a bar on
   Wi-Fi, or one reached through a proxy.
3. An account can wait: **Settings → Account → Set up**, for OpenProject or
   Jira. Until then, the app runs on tasks of your own.
4. In **Settings → Desk devices → Windows notifications on the bar**, choose which applications may reach the
   bar. Nothing is mirrored until you allow it.

<table>
  <tr>
    <th width="50%">🟢 Desk devices, with a bar</th>
    <th width="50%">💻 Desk devices, without one</th>
  </tr>
  <tr>
    <td><img src="docs/images/app-device.png" alt="Desk devices: connected on USB, firmware, battery, the bar's settings and the Stream Deck's line"></td>
    <td><img src="docs/images/app-nobar-device.png" alt="Desk devices in no-bar mode: one line with Add, and the Stream Deck's line"></td>
  </tr>
</table>

Application data lives in Electron's `userData` directory. On Windows an
installed build uses `%APPDATA%\SprintTicker\sprintticker.db`.

---

## 🔄 Updates

**An installed SprintTicker updates itself in one click.** When a newer
release exists, a banner says so. **Update and restart** downloads it, checks
it, sends your waiting time, and installs it; the app closes for about a
minute and opens again on the new version. **Later** hides the banner until the
next check. Nothing downloads before that click.

What the click does, in order:

1. Checks the release's signature: `latest.yml` must be signed with the
   project's release key, or nothing is downloaded. Then downloads the
   installer, with a progress bar in the banner and the header's **Update**
   panel, and checks it against the SHA-512 that signed file names.
2. Waits for any 10-second Undo to end and sends what is queued, for at most
   30 seconds; anything left waits for the next start.
3. Quits the normal way: the bar is handed back and the Stream Deck closed.
4. A small window, *Installing SprintTicker 2.1.0*, shows while the installer
   runs silently; the app then opens again. A running session keeps running.

The **portable** build cannot replace itself, so its banner keeps **View
release**, and you download the new version by hand. An install in a folder
you chose updates in that folder. An install for every user asks Windows for
administrator rights once, at the install. A failed update says why, with
**Try again** and **View release**.

**Two outbound connections, both disclosed.** The check is one request to
`api.github.com` thirty seconds after launch and once a day after that, sending
nothing but the request itself — no identifier, no usage data, no telemetry.
The download goes to `github.com`'s release files, and only on your click.
Turn the check off under **Settings → General → Check for updates**, which
stops the automatic request rather than hiding its result. **Check now** still
asks when you click it.

A check that fails says so. It never reports "up to date" when it could not find
out; the previous updater claimed to check and never did, and was deleted for it
(audit F-18).

**Unsigned builds update without warnings.** The file the updater downloads
carries no "downloaded from the internet" mark, so SmartScreen does not
inspect it, and a per-user install needs no administrator rights. Measured on
2026-12-10 by updating a packed test build to the next one; see
[ROADMAP.md](ROADMAP.md) §2.

---

## 🛠️ Development

```bash
pnpm dev
```

Starts the Vite dev server for the React UI on `http://localhost:3000`, watches
and rebuilds the Electron main and preload bundles, and launches the app. The
local HTTP server listens on `http://127.0.0.1:39123`.

With no hardware attached:

```bash
pnpm dev:mock
```

Equivalent to `MOCK_HARDWARE=true`, or `--mock-hardware` on a packaged build.
The driver logs what it would have transmitted and the canvas emulator shows the
frame.

### ✅ Quality gates

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm test:coverage
```

`pnpm test` runs 4255 tests across 211 files for the app -- the main and shared
process code, plus the renderer's views mounted in jsdom (the renderer is not
counted in coverage) -- then the animation studio's 117 across 6 files, the
Stream Deck plugin's 320 across 8, and the AI agent client's 24 in 1;
`pnpm test:studio`, `pnpm test:deck` and `pnpm test:agent` each run one of the latter. `pnpm test:coverage` enforces a
threshold floor of 92% statements / 93.5% lines / 90% functions / 85%
branches.

The floor is a **ratchet**: raise it when the measurement rises, never lower it
to make a run pass. It is deliberately set just under what the suite measures,
so a real regression fails the build while an unrelated refactor has about a
point of headroom.

It once read 80/70 on a more generous ruler. `@vitest/coverage-v8` made
AST-aware remapping the default after v1, and the older provider counted a whole
line as covered when any part of it ran; the same unchanged suite then measured
76% where it had reported 88%. Nothing regressed -- the measurement got honest,
which is why statements and lines no longer report an identical figure.

`pnpm preflight` runs the release pre-flight check: it verifies that the root
and the app's `package.json` versions agree, and that the Windows SQLite binary
the installer carries is present. It also runs in CI, so a version drift is caught when it is introduced rather than
when someone tries to cut a release.

`pnpm db:check-migration [path]` is for a release that adds a database
migration. It copies your database -- `%APPDATA%\SprintTicker\sprintticker.db`
unless you name another -- migrates the copy, and prints what changed: archived
tasks kept for history, sessions it closed, and a verdict. It exits 1 if a
worklog, a second of tracked time or a task reference went missing. The
original is never opened.

### 📐 Conventions

Code standards, the process boundaries between main / preload / renderer, and
the BUSY Bar hardware contract the render path must not violate are all in
[CLAUDE.md](CLAUDE.md). Read the hardware contract before touching display code:
an 8-digit `#RRGGBBAA` colour is not a style preference, and a gradient with the
wrong number of stops reboots the device.

---

## 📦 Packaging

Windows x64, via `electron-builder`:

```bash
pnpm package:win
```

Builds both the NSIS installer and the portable executable into
`packages/desktop-app/dist-electron/`, with the Stream Deck plugin and the AI
agents' command inside; `pnpm verify:packed` then starts the build on a
throwaway profile and checks what it does. Individual targets:

```bash
pnpm --filter @sprintticker/desktop-app package:installer
```

```bash
pnpm --filter @sprintticker/desktop-app package:portable
```

**A release needs its update signed.** `package:win` signs
`dist-electron/latest.yml` into `latest.yml.sig` with the release key, and
`verify:packed` fails without it: an installed copy refuses an update whose
signature does not match the public key in `update-signature.ts`. The key is
read from `UPDATE_SIGNING_KEY` (the PEM itself, as CI's secret),
`UPDATE_SIGNING_KEY_FILE`, or `~/.sprintticker-keys/update-signing.pem`.
Without one, `package:win` builds anyway and warns that the build cannot be
released; CI's tag build fails instead.

```bash
node scripts/sign-update.js sign packages/desktop-app/dist-electron/latest.yml
node scripts/sign-update.js verify packages/desktop-app/dist-electron/latest.yml
```

> [!WARNING]
> **Builds are unsigned.** There is no code-signing certificate for this
> project, so Windows SmartScreen shows "Windows protected your PC" on first
> launch — click **More info > Run anyway**. `electron-builder` reads `CSC_LINK`
> and `CSC_KEY_PASSWORD` from the environment, so the day a certificate exists,
> signing turns on with no change to the build configuration.

---

## 🔌 Local HTTP API

The Electron main process hosts an HTTP server on `http://127.0.0.1:39123` for
remote key presses, the Stream Deck plugin's WebSocket and the AI agents'
command.

| Route | Method | Description |
| :--- | :--- | :--- |
| `/api/input` | `POST` | Inject physical hardware key events (`up`, `down`, `start`, `ok`, etc.) |
| `/api/v1/deck` | WebSocket | The Stream Deck plugin: the state pushed, the keys' requests |
| `/api/v1/agent/<command>` | `POST` | The AI agents' reads and writes; off until turned on, and behind a bearer token |

### 🔒 Security

Loopback is not a security boundary: any page in any browser on this machine can
POST to `127.0.0.1`, and this API can drive the hardware and inject input
events. Requests are screened before routing:

- **`Content-Type: application/json` is required.** A browser may send a
  cross-origin POST without permission only while the request stays "simple",
  which restricts it to form, plain-text and multipart bodies. Requiring JSON
  forces a CORS preflight, and no `Access-Control-Allow-Origin` is ever sent, so
  that preflight fails and the real request is never made.
- **Requests carrying an `Origin` header are refused.** Browsers set it, native
  clients do not.
- **Bodies are capped at 64 KB.**

This is not authentication. Any local program can still call this API --
except the AI agents' routes, which also need access turned on, a `Host`
naming loopback and the token; what the checks close is the path from a web
page you happen to be visiting to your hardware. The server binds to `127.0.0.1` only and is never reachable from the
network.

---

## 🎹 Stream Deck plugin

`packages/streamdeck-plugin` is a plugin for Elgato's Stream Deck app (7.1 or
later, Windows). Build it and install it:

```bash
pnpm deck:pack   # dist/io.github.istalry.sprintticker.streamDeckPlugin
```

Double-click the file it writes, then drag the **SprintTicker** actions onto
keys, or pick one of the ready-made profiles it brings, for the Stream Deck
Mini and Stream Deck Mobile. The installer carries the plugin too, and the
first run offers to install it. Releases attach it beside the installer as
`SprintTicker-StreamDeck-<version>.streamDeckPlugin`, under a version of its
own; the release workflow refuses a tag whose plugin changed while that
version did not, since Stream Deck would keep the old one. Its [README](packages/streamdeck-plugin/README.md) lists the actions and
what each key shows; the protocol it speaks is in
[API.md](Documentation/API.md#the-stream-deck-socket). `pnpm deck:validate`
builds it and runs Elgato's own validator on it, as CI does.

---

## 🤖 AI agents

`packages/agent-cli` is the `sprintticker` command and its MCP server, through
which Claude Code or Claude desktop asks the running app what you worked on:
`sprintticker day yesterday`, `sprintticker week last-week`, `sprintticker
check`, or "stop this task and start MG-13". Turn it on in **Settings ›
Data › AI agents** and paste the line shown there into Claude Code, or the
entry into Claude desktop's configuration. The installer carries the
command, run by SprintTicker's own executable; it asks the app over its
local port and never opens the database. Its [README](packages/agent-cli/README.md) lists the commands; the
design is [AGENT-INTERFACE.md](Documentation/AGENT-INTERFACE.md).

---

## 🧰 Tools

- **Animation studio** — `pnpm studio` serves a scene editor at
  `http://127.0.0.1:5180` for the bar's full-screen animations: a rounded
  gradient plate, a frame-by-frame animated icon and a line of large text, each
  with optional motion. It exports the PNG sequence and `meta.json` the app
  plays from `Animations/<id>/<id>/`, optionally compiles the `.anim`, and can
  play the scene on a real bar under its own name. Scenes are saved as JSON in
  `packages/anim-studio/scenes/`. See
  [packages/anim-studio/README.md](packages/anim-studio/README.md).
- **16×16 pixel art editor** — `pnpm editor` serves it at
  `http://localhost:39124`, for drawing and tweaking the icons the bar renders.
- **Pixel fonts** — the two front-display fonts are drawn as ASCII art in
  `packages/desktop-app/fonts/*.glyphs`. Edit a glyph there, run
  `pnpm fonts:build` to regenerate `src/shared/fonts/`, and
  `pnpm fonts:preview "some text"` to see it in the terminal.
  `pnpm probe:busybar --font-sheet` shows every glyph on a real bar.
- **Icon downsampler** — `node scripts/convert-icons-pixelit.js`.
- **Fake OpenProject server** — `pnpm mock:openproject` serves an
  OpenProject-shaped API on `http://127.0.0.1:8099` that accepts any API key and
  paginates everything, so the provider layer can be exercised without an
  instance. Point **Settings → OpenProject** at it and you should see 25
  projects, the last named `Fake Project 25 (LAST)`. The same module backs
  `tests/provider-integration.test.ts`, so the automated check and the manual
  one cannot drift.
- **Fake Jira server** — `pnpm mock:jira` serves a Jira Cloud-shaped REST v3 API
  on `http://127.0.0.1:8098`, paginating projects on `startAt` and issues on an
  opaque `nextPageToken` exactly as Jira does. It backs
  `tests/jira-integration.test.ts`. Note the app itself cannot be pointed at it:
  `JiraProvider` forces `https://`, deliberately, so the test injects a fetch
  function instead. Use `curl` for manual pokes.
- **Fake SprintTicker server** — `pnpm mock:provider` serves the Provider API
  ([`PROVIDER-API.md`](Documentation/PROVIDER-API.md)) on
  `http://127.0.0.1:8097/sprintticker/v1`, token `fake-provider-token`, with
  switches for the failures a client must survive (an expired token, a lost
  answer, a task taken during an assignment). Point **Settings → Account → A
  SprintTicker server** at it. It backs `tests/custom-server-provider.test.ts`.
- **Provider API conformance check** — `pnpm provider:check --url <base URL>
  --token <token> --task <task id>` runs the contract's sixteen checks
  against a server and names the rule each failure breaks; it writes only
  on the task given. `--fake` runs it against the fake server, as CI does.
- **Animation debugger** — in-app under **Settings → Developer**, shown by
  **Show developer tools** in General:
  marquee speeds, particle effects, LED colours and icon rasterisation, live.
- **Hardware contract probe** — `pnpm probe:busybar` checks a real bar: it
  reports the firmware version, verifies the calls this app depends on, and says
  which newer fields the device accepts -- and, by reading the panel back, that
  an animation in the other firmware's format shows the error icon rather than
  playing. Run it after a firmware release; the
  test suite mocks the driver and so proves what we *send*, never what the
  device does with it. Close the app first, or its priority-95 claim shows up as
  409s. `--compositing` measures whether an animated icon plays beside a text
  image, and `--rear` what the rear display accepts and shows; both draw above
  the app, so they run with it open.
- **Documentation pictures** — `pnpm docs:images` rebuilds every screenshot and
  bar clip in `docs/images/`. It runs the app on a throwaway profile with
  invented projects, under `--mock-hardware`, records what the app sends its
  emulator, and renders that as the LED panel; the scenes and icons come
  straight from `Animations/`. It runs beside your SprintTicker: the
  capture's instance takes a local port of its own (`--local-api-port`).
  Needs Python with Pillow, as compiling an animation does.
- **The dry run at scale** -- `pnpm dryrun:scale` runs the app the same way
  against a fake OpenProject of 20 projects of 50 tasks, with 60 working
  days of history and a day played through it, and times every screen from
  the action to the paint, beside your SprintTicker in the same way.

Windows batch shortcuts for the common commands sit in the repository root:
`install.bat`, `run_editor.bat`, `package-win.bat`, `test-coverage.bat`.

---

## 🗂️ Repository layout

```
SprintTicker/
├── packages/
│   ├── desktop-app/       # Electron 44 + React 19 + Vite 8 + Vitest 5 + Tailwind + SQLite
│   ├── anim-studio/       # Animation scene editor, Vite + TypeScript (pnpm studio)
│   ├── streamdeck-plugin/ # Elgato Stream Deck plugin (pnpm deck:pack)
│   └── agent-cli/         # The sprintticker command and MCP server, for AI agents
├── Animations/            # Our full-screen animations: PNG frames (LFS) + .anim
├── Documentation/         # User guide, architecture, API reference, hardware guide
├── docs/                  # Generated: those three as one page (GitHub Pages)
├── docs/images/           # Generated: the screenshots and bar clips (pnpm docs:images)
├── scripts/               # Preflight, packaging, probe and icon tooling
├── scripts/lib/           # Device helpers shared by the probe and the studio
├── scripts/doc-images/    # Captures and renders docs/images/
├── tools/pixel-editor/    # Standalone 16×16 editor (pnpm editor)
├── tools/glyphs-to-ts.js  # Compiles the pixel-font glyph sheets (pnpm fonts:build)
├── CLAUDE.md              # Code standards, process boundaries, hardware contract
└── ROADMAP.md             # What is planned, and what blocks it
```

---

## 📚 Documentation

The three documents below are also published as one browsable page at
**[istalry.github.io/SprintTicker](https://istalry.github.io/SprintTicker/)**.
That page is *generated* from them by `pnpm docs:build` — edit the Markdown,
never `docs/index.html`, and CI fails the build if the two have drifted.

**Start here:**

- [**User guide**](Documentation/USER-GUIDE.md) — first run, what each place
  does, the controls on the bar itself, and troubleshooting.
- [**Architecture**](Documentation/ARCHITECTURE.md) — how the system is put
  together as shipped: process boundaries, the provider layer, the priority
  engine, the render pipeline, the sync queue and the data model.
- [**API reference**](Documentation/API.md) — the four API surfaces: IPC
  channels, the local HTTP API, the `ITaskProvider` contract, and the BUSY Bar
  device contract.

**Reference:**

- [**Work of your own and the calendar**](Documentation/LOCAL-WORK-AND-CALENDAR.md)
  — a task on the fly in a project of your own, one line per task, and
  History's calendar: the design, being built.
- [**AI agents**](Documentation/AGENT-INTERFACE.md) — how Claude Code and
  Claude desktop ask the running app, and what they may change.
- [**Provider API**](Documentation/PROVIDER-API.md) — the contract a
  task-tracking server implements to become a SprintTicker provider, beside
  Jira and OpenProject. `pnpm provider:check` tells a server's builders what
  it gets wrong.
- [BUSY Bar API & Display Technical Developer Guide](Documentation/BUSY%20Bar%20API%20%26%20Display%20Technical%20Developer%20Guide.md)
  — the display contract, written for this project.
- [Hardware samples](Documentation/hardware-samples/) — captured device payloads.
- [Design history](Documentation/design-history/) — the pre-implementation design
  documents. Kept for provenance and **not maintained**: where they and the code
  disagree, the code is right.

`Documentation/private/` holds third-party reference material this project did
not write — BUSY Bar's own OpenAPI specification and example app. It is
deliberately untracked; fetch it from [busy-app](https://github.com/busy-app) if
you want a copy.

---

## ⚠️ Known limitations

- **Windows only.** Nothing here has been run on macOS or Linux.
- **One device, one user.** The address defaults to `10.0.4.20` over USB and is
  configurable, but the app drives a single bar.
- **The rear 160×80 display is the firmware's.** It mirrors the front at twice
  the size, and shows its own clock when the front is empty; the app draws
  nothing there.
- **Two remote task providers**: OpenProject and Jira Cloud. Anything else means
  writing an adapter against `ITaskProvider`.
- **Builds are unsigned**, so SmartScreen warns on the first install. An
  update from inside the app was measured asking nothing (2026-12-10); see
  [ROADMAP.md](ROADMAP.md) §2.

---

## 🤝 Contributing

This is a personal project, but issues and pull requests are welcome.

Before opening a PR, `pnpm lint`, `pnpm typecheck` and `pnpm test` must all
pass, and new behaviour needs a test. Follow the conventions in
[CLAUDE.md](CLAUDE.md).

---

## 📄 License

MIT — see [LICENSE](LICENSE).

The BUSY Bar hardware, its firmware and its official documentation are not part
of this repository and are not covered by that license.

One folder is not MIT: `scripts/busybar-anim-toolchain/`, the firmware's own
`.anim` compiler, is (c) Flipper FZCO under **GPL-2.0-or-later**. It runs as a
separate program at build time, is not bundled into the installer, and carries
its licence and provenance in its own folder.

The animations in `Animations/` are drawn for this project and are MIT like
the rest. Earlier versions shipped three frame sets from the BUSY Bar firmware
(CC-BY-SA-4.0); they are no longer part of the application, and
[LICENSE](LICENSE) records where they came from.

The front display's fonts are drawn for this project and are MIT like the rest.
Earlier versions used a table converted from the firmware's own font
(OFL-1.1); it is no longer shipped.
