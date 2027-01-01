# An interface for AI agents

**Status:** decided and built 2026-11-24 (A1-A5), released in 2.0.2 (2.0.1,
which carried it first, was folded into 2.0.2 rather than released); to be tried
from Claude Code and Claude desktop on an installed build. First
written as a proposal on 2026-11-13; the user's answers are in section 9.

The goal: an LLM agent -- Claude Code, or Claude desktop's chat -- answers
"what did I do yesterday?", "how much went on MG-12 this week?" or "is
anything left unsent?" from SprintTicker's own records, and can stop the
task running and start another when the user asks it to.

## 1. The shape: one API in the app, two thin clients

| | Command-line tool | MCP server |
| :--- | :--- | :--- |
| Command | `sprintticker day yesterday` | `sprintticker mcp`, over stdio |
| Serves | Anything with a shell: Claude Code, scripts, the user | Any MCP host: Claude Code and Claude desktop's chat |
| Answers | Text, or `--json` | The same text, and the JSON as structured content |

Both are one script in `packages/agent-cli`, and both call **the running
app** over its local port. **The rules live in the app, not in the
client**: which day "yesterday" is, the totals, the words for a send's
state, the text of every answer. The client formats nothing it could get
wrong; it forwards. That is the duplicated-constant hazard of CLAUDE.md §3
in another process, and the Stream Deck plugin is the precedent: it imports
`shared/deck-protocol.ts` and nothing else. The agent's client imports
`shared/agent-protocol.ts` and nothing else.

**Not chosen: the app serving MCP itself** at `/mcp`. It would put the MCP
SDK in main -- a `dependencies` entry, shipped in app.asar (CLAUDE.md §2) --
and turn the loopback server's plain POST routes into JSON-RPC sessions. The
stdio server is a few dozen lines of newline-delimited JSON-RPC with no SDK.

## 2. Where the answers come from: the running app, never the file

The client asks `http://127.0.0.1:39123/api/v1/agent/<command>`
(`LOCAL_API_PORT`; `SPRINTTICKER_PORT` moves it, for the checks that run a
second app on another port). It never opens `sprintticker.db`, and **when
the app is closed it says so and exits non-zero** -- no fallback to the
file:

1. **An agent's shell may be reading another file.** CLAUDE.md §7: a process
   started from the Claude desktop app (MSIX) gets `%APPDATA%` redirected,
   and an agent once reported zero projects while the app showed
   twenty-five. Over loopback the app answering is the app the user sees.
2. **Opening the file is a write.** `DatabaseConnection` sets WAL and runs
   the migrations: a client of another revision would migrate the real
   database.
3. **The running session is not in the file as a number.** The engine
   computes it (`getCurrentSession`): pauses, negative pauses, an
   interruption answering as the session.

## 3. The commands

`AgentService` (`main/services/agent-service.ts`) answers each from what
the window reads, and the writes through what the window, the bar and the
deck call. Each is a POST route, a command of the tool and an MCP tool;
the list is `AGENT_COMMANDS` in `shared/agent-protocol.ts`.

| Command | MCP tool | Answers or does | Built from |
| :--- | :--- | :--- | :--- |
| `now` | `get_running` | Each task open, running or paused, its time, which one is the main task, an interruption and what it holds | `engine.getCurrentSession()`, `getOpenSessions()` |
| `day [<day>]` | `get_day` | A day's entries in the order worked, the total, each task's share, where the sends stand | `getWorklogsByDate`, `summarizeDay`, `describeSends` |
| `week [<day>]` | `get_week` | Time per project, task and day; what the provider holds; time to place | `getWorklogsBetween`, `buildWeekSheet` |
| `check [<day>]` | `check_week` | Check my week's list: to place, not sent, refused, gaps, overlaps, changes after the close | `checkWeek`, `describeWeekCheck` |
| `to-place` | `get_to_place` | Interruptions waiting to be placed | `InterruptionService.getToPlace` |
| `tasks <words>` | `find_tasks` | Tasks matching a key or words, the user's own work included | `getAllListed`, `getOwnListed`, `matchesSearch` |
| `start <task> [--alongside]` | `start_task` | Starts a task by key or id; with one running, a switch. `--alongside` stops nothing | `engine.startTask`, `startAlongside`; refused during an interruption |
| `stop [<note>] [--task <task>]` | `stop_task` | Stops and logs what runs, or the open task named | `SessionEnding.complete` (Undo) |
| `done --confirmed [--task <task>]` | `mark_done` | Stops and marks the task done at the provider | `SessionEnding.complete(…, true)` (Undo) |
| `pause` / `resume` `[--task <task>]` | `pause_task` / `resume_task` | Pauses or resumes | `engine.pauseSession` / `resumeSession` |
| `main <task>` | `make_main_task` | Makes an open task the main one | `startAlongside` |
| `start-own <name>` | `start_own_work` | Starts work of the user's own, by its name | `engine.createOwnTask` |
| `discard --confirmed [--task <task>] [--interruption <code>]` | `discard_running` | Throws away what runs, or an interruption that waits | `SessionEnding.discard`, `InterruptionService.discard` (Undo) |
| `undo` | `undo_last` | Takes back the last action, within its ten seconds | `UndoService.run` |
| `interrupt [<name>]` | `start_interruption` | Starts an interruption: every running task waits | `ContextScheduleService.interrupt` |
| `name <name> [--interruption <code>]` | `name_interruption` | Names the one that runs, or one that waits | `InterruptionService.rename` |
| `keeps <task>` / `waits <task>` | `keep_running` / `make_wait` | During an interruption, lets one task run through it, or wait | `setTaskWaits` |
| `place <task> [--interruption <code>]` | `place_interruption` | Logs an interruption that waits on a task | `InterruptionService.place` (Undo) |
| `keep-off [--interruption <code>]` | `keep_interruption_off` | Keeps it in SprintTicker, never sent | `InterruptionService.keepOff` |
| `add-time <task> --from <time> --to <time>` | `add_time` | Adds time nobody timed | `addUndoably` |
| `correct <code>` | `correct_entry` | Changes an entry's start, end or note | `correctUndoably` |
| `move <code> <task>` | `move_entry` | Moves an entry to another task | `moveUndoably` |
| `split <code> <time> <task>` | `split_entry` | Cuts an entry in two; the rest goes to the task | `splitUndoably` |
| `delete <code> --confirmed` | `delete_entry` | Deletes an entry | `deleteUndoably` |
| `lunch` / `away` / `back` | `start_lunch` / `go_away` / `come_back` | The mode chip's Lunch, Away and Working | `ContextScheduleService.chooseMode` |
| `stand-up` | `join_stand_up` | Times the stand-up; the tasks it stops start again after it | `ContextScheduleService.joinStandup` |
| `end-day --confirmed` | `end_day` | End my day, and never the computer's shutdown | `endDayUndoably` |
| `send-again` | `send_again` | Tries the failed sends again | `OfflineSyncWorker.requeueFailedWorklogs` |

**An entry and an interruption are named by a code**, which `day --codes`
and `to-place` show: the first six characters of the random part of its id
(`codeOf`). Never by its place in the list, which the next change moves,
nor by its time, which two can share. A code two entries share is refused,
with their ids. Without `--codes`, a day is easier to read and unchanged.

A day is `today`, `yesterday`, `last-working-day` or `YYYY-MM-DD`, resolved
**in main** on the app's clock and `WorkingCalendar`, so the client and the
app never disagree about which day "yesterday" is. A week is named by any
of its days, `this-week` or `last-week`.

## 4. Answers

Every answer is `{ protocol, readAt, text, data }`:

- `text` is the answer written for a reader -- the window's own words and
  figures -- and is what the tool prints and what the MCP tool returns as
  text. An LLM reads it first.
- `data` is the same answer as JSON (`--json`, and MCP's structured
  content).
- **Totals are given, never left to add up**, in seconds and as text
  (`formatHoursAndMinutes`). An agent summing twelve durations gets it
  wrong often enough to matter. When tasks ran together, a day and a week
  give both of the window's figures: `total`, the work time, and `onTasks`.
  `onTasks` is null when one figure says it all. With several tasks running,
  today also has `withRunning`, the figures Today shows.
- **Times are local with an offset** (`2026-11-12T14:05:00+01:00`) beside
  the UTC value. "What did I do at 3?" is a local question.
- **States are words**: an entry's `syncState` comes with the word the
  window shows.
- `protocol` names the version, so a client of another version says so
  instead of misreading.

A refusal is `{ protocol, error, message }` with a code: `off`,
`unauthorized`, `invalid-request`, `not-found`, `refused`,
`needs-confirmation`.

## 5. Security

- **Loopback only**, as today, behind `WebhookServer`'s screening: POST,
  `application/json`, any `Origin` refused (a page cannot reach it, and
  DNS rebinding is closed). A `Host` check is added: `127.0.0.1:<port>` or
  `localhost:<port>`.
- **Off until the user turns it on** (Settings › Data › AI agents). Off, the
  routes answer `404`, as an unknown path does.
- **A bearer token**, made when access is turned on, kept in `SecretStore`
  (DPAPI), shown with Copy and Make a new one. Any local program can read the
  database, so the token is not against local malware: it keeps other
  Windows sessions on the machine out (loopback is shared, the file's ACL is
  not), lets the user revoke an agent, and keeps "may read my time" apart
  from `/api/input` and the deck. Sent as `Authorization: Bearer`, **never
  in a URL** (why `redactTokenInUrl` exists), never logged, compared in
  constant time.
- **The token reaches the client through its configuration**
  (`SPRINTTICKER_TOKEN`, or the MCP host's `env` block), never a file in
  `%APPDATA%`: under MSIX redirection the agent's shell may read a stale
  copy of it (§7), which fails as "wrong token" with no hint why.
- **Never answered:** provider credentials, the provider's site, account
  ids, the device's address or token, task page URLs.
- **What an agent reads leaves the machine**, with the conversation, to the
  model's vendor: task keys and titles, and worklog notes (the user's
  decision: notes are read, section 9). Settings says so beside the switch.
- **Bounded**: an answer covers at most a week; the body cap is unchanged.

## 6. Writes

The user's decisions (section 9): writes are in, and **the ten-second Undo
is enough** -- an agent's stop is held and undoable like a click's, and the
Undo bar shows in the app.

- **The same commands every surface uses, never a rule of the agent's.**
  Stop and Done are the window's `SessionEnding` (`undoableSessionEnding`);
  a start is `engine.startTask`, refused during an interruption with
  `END_THE_INTERRUPTION_FIRST` as the window's, the picker's and the deck's
  are; pause and resume are the engine's.
- **With several tasks open, a command never guesses which one.** `stop`,
  `done`, `pause` and `resume` without `task` change nothing and list them.
  The main task is what the bar shows, not what the caller said. With one
  task, or during an interruption, no name is needed. A named task is acted
  on alone, and a name that is not open is refused.
- **`task` is given by its name only** (`named` in `AGENT_COMMANDS`): the
  loose words after `stop` are its note. An interruption has no note, so a
  stop that ends one says the words were not kept.
- **An older client keeps working.** The protocol is still 1: the new fields
  are additions, and `running` is still what a command without a name acts
  on. With several tasks open, an older client prints the refusal above.
- **Done asks first**, as on the deck: it changes the ticket at the
  provider, so `mark_done` without `confirmed` answers `needs-confirmation`,
  and the tool's description tells the agent to confirm with the user.
- **What loses time asks first too**: `discard` and `delete` without
  `confirmed` change nothing and say what would be lost, and their MCP tools
  are marked destructive. So does `end-day`, which lists the tasks it would
  stop (the user's answers, 2027-01-01).
- **A warning of the window is a question here.** The window shows a closed
  week or an overlap beside the Save button; an agent's user sees no such
  note, so the command is refused with `needs-confirmation` and the reason.
  Only an overlap the change makes or lengthens is asked about.
- **With several interruptions waiting, or one running, `place` and
  `keep-off` never guess**: they list them with their codes. `discard` acts
  on a waiting one only when given its code.
- **An agent cannot shut the computer down**, whatever End my day's setting:
  `AgentDesk.day.end` has no way to ask for it.
- **The schedule still decides.** A lunch outside its hours, or a return
  before they end, is changed back by the next check, and the answer says so.
- **One function per action, shared with the window's handlers**
  (`IPCHandlerRegistry.agentDesk`), so the window follows each change and
  neither side has a copy. The app's refusals reach the agent in its own
  words.
- **A start by key** resolves among the listed tasks and the user's own
  work; a key that matches none, or several, is refused with the
  candidates.

## 7. Distribution

Shipped in the installer (the user's decision): the bundled script and a
`sprintticker.cmd` in `resources/agent/`, run by the app's own executable
under `ELECTRON_RUN_AS_NODE`, so nothing else needs installing. Settings
shows the exact lines to give Claude Code (`claude mcp add …`) and Claude
desktop (its `claude_desktop_config.json` entry), with this machine's paths
and the token filled in (`shared/agent-setup.ts`). `verify:packed` checks
the files are there, runs the script under the packed executable against
the app it started, and runs the `.cmd`. The portable build gets no lines:
it runs from a temporary folder gone at its exit.

## 8. Phases

| Phase | What | Done when |
| :--- | :--- | :--- |
| **A0** | This note, the user's answers recorded | 2026-11-24 |
| **A1** | `shared/agent-protocol.ts`, `AgentService`'s reads, the routes with the switch, token and `Host` check; Settings › AI agents | Each read and each refusal tested through `inject` |
| **A2** | `packages/agent-cli`: the commands as a command-line tool, text and `--json`, exit codes | Tested against a fake server |
| **A3** | `sprintticker mcp`: the same commands as MCP tools over stdio | `tools/list` and `tools/call` tested; listed from Claude Code |
| **A4** | Shipped in the installer, the setup lines in Settings | `verify:packed` checks it |
| **A5** | The writes of section 6 | Each command and refusal tested |
| **A6** | What the window does and the agent could not: interruptions, corrections, the day, undo (2027-01-01) | Each command run through the client against the app's real registry, `tests/support/agent-rig.ts` |

## 9. The user's answers (2026-11-24)

1. **Which agent?** Both Claude Code and Claude desktop: the tool and the
   MCP server together.
2. **Writes?** Yes; the ten-second Undo is enough, no confirmation in the app.
3. **Worklog notes?** Read. They are mostly the app's own words ("Stopped by
   switching task"), plus what the user types in Add time or Correct, and
   interruption names.
4. **Shipped in the installer**, not a developer tool.
5. **Later, on 2027-01-01:** every action of the window is an agent's too;
   discarding, deleting and ending the day are asked about first.
6. **Defaults accepted:** a token, off until turned on; never the file when
   the app is closed; "yesterday" is the calendar's, `last-working-day` the
   working calendar's; the command is `sprintticker`.
