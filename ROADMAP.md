# Roadmap

Phase 1 was cleaning: data integrity, a working quality gate, deleting dead
code, hardware and notification correctness, and documentation. That work is in
the repository's history.

`F-nn` references throughout point at `AUDIT.md`, the audit that started this
work.

This file is Phase 2 — what comes next, in order, and what has to be true first.
Each item states its blocking condition. An item whose blocker is unmet is not
"next up"; it is waiting.

---

## 1. Go public

**Blocked on:** the pre-flight checklist below, all of it.

The repository is intended to be public. Everything on this list is
irreversible once it is — a force-push does not retract a fork, and unreachable
objects survive on GitHub's servers.

- [x] **Personal data purged from history** (2026-09-05). A 3.9 MB `-wal` file
      captured from `wpndatabase.db` had been sitting in the history with ~1,175
      real toast records — Slack channel names, work item titles, shell fragments. Also in
      history: `coverage/**` (recommitted a dozen times), `__pycache__`,
      `__MACOSX`, deleted `Unity_AutoLinker*.ps1` scripts carrying an employer
      path, and the third-party BUSY Bar documentation that was removed from
      the working tree in Phase 1. One `git-filter-repo` pass covers all of it.
- [x] **Commit authorship rewritten** (2026-09-05). Every commit had been
      authored under a corporate address on what is a personal project; all 75
      are now `Istalry <7848814+Istalry@users.noreply.github.com>`, author and
      committer. Same `git-filter-repo` pass, one force-push.
- [x] **`Animations/` provenance confirmed.** They are the BUSY Bar firmware's
      own frame sets, (c) Flipper FZCO under CC-BY-SA-4.0, which permits
      redistribution with attribution. `LICENSE` carries the notice. The
      ShareAlike condition is worth remembering before anyone edits a frame:
      the edit, not the app, becomes CC-BY-SA-4.0.
- [x] **The `.anim` toolchain's licence recorded** (2026-09-29).
      `scripts/busybar-anim-toolchain/` came from the firmware without a
      notice. The firmware's `REUSE.toml` puts its `scripts/` under
      GPL-2.0-or-later, so the folder now carries the GPL text, its provenance,
      and a modification notice on `seq2anim.py`, which differs from firmware
      1.2.3. `LICENSE` and the README name it as the one non-MIT part. It
      is not in the installer.
- [x] **No credentials in history.** A scan of all commits found only test
      placeholders (`my_secret_token`, `<cloud-token>`), before and after the
      rewrite. The `secrets` job in `quality.yml` runs gitleaks over the full
      history on every push, so this stays checked rather than being a one-off.
- [x] **CI green on a fresh clone.** Run #25 on `7d026bc` (2026-09-07): all
      three jobs green in 1m58s — lint and typecheck, 377/377 tests across 35
      files, and gitleaks reporting no leaks. The ten annotations are the known
      renderer floating-promise warnings, not errors.

      Note for anyone reproducing it: clone somewhere outside `%TEMP%`. MSBuild
      refuses to build `better-sqlite3` with its output under the temp directory
      (MSB8029, then a C1083 on the generated `sqlite3.c`), which looks exactly
      like a repository defect and is not one.
- [x] `SECURITY.md`, issue and PR templates, `CODEOWNERS`, `dependabot.yml`.
- [x] **Private vulnerability reporting enabled** (2026-09-07), at the same time
      as the repository went public. It cannot be switched on before then -- the
      feature does not exist for private repositories -- and `SECURITY.md`
      sends reporters to `/security/advisories/new`, which 404s until it is on.
      Flipping both together meant there was never a window with a public
      repository and no private channel.
- [x] Enable **Dependabot alerts** (2026-09-07). 0 open, 95 closed. Separate
      from `dependabot.yml`, which schedules version bumps; alerts fire on
      published CVEs. Code scanning needs an Organization and is out of reach.
- [x] **No outbound requests** (F-30). Inter and JetBrains Mono are bundled
      from `@fontsource`, latin subset only. The pixel editor uses system font
      stacks. `git grep fonts.googleapis` returns nothing.
- [x] **Content-Security-Policy and navigation guards** (F-31).
      `default-src 'none'` with explicit allowances, injected into the built
      HTML by a Vite plugin so the dev server keeps working; `sandbox: true`;
      `setWindowOpenHandler` and `will-navigate` both deny. Verified against a
      packaged launch with `ELECTRON_ENABLE_LOGGING=1`: no violations.
- [x] **Neutral schedule defaults** (F-38), and the alias duplication behind
      them (F-37).

---

## 2. Release automation and in-app updates

**Shipped.**
[v1.0.0](https://github.com/Istalry/SprintTicker/releases/tag/v1.0.0) was
published on 2026-09-07: an NSIS installer and a portable executable, built by
CI from `27e7601`.

Until then you had to clone and build, which was a real adoption barrier and the
reason nobody but the author had ever run a packaged build. The release was
verified by downloading and installing the published artifact rather than a
local one — the packaged app had never been exercised that way, and packaging,
ABI and LFS failures in this repository have historically only appeared there.

- [x] **`build-windows.yml`** producing the NSIS installer and portable
  executable, attached to a GitHub Release on a `v*` tag (2026-09-07).
  - **CI drafts; publishing stays manual.** The assets are unsigned, so
    SmartScreen warns on first run, and that deserves a release note and a
    look at the build before anyone downloads it. v1.0.0 was reviewed and
    published by hand the same day.
  - The tag is checked against `package.json` *before* the build, because
    electron-builder names every artifact from that file — a mismatched tag
    would otherwise produce a v1.1.0 release full of 1.0.0 files, after paying
    for the whole build first.
  - Re-running a tag build replaces the assets rather than failing on the
    existing draft.
  - Workflow artifacts are kept for manual runs only. Each build is ~236 MB
    across the two executables and a free account has 500 MB of Actions storage,
    so retaining a second copy of what the release already holds would fill the
    quota in two tags.
  - `latest.yml` is attached now, at 349 bytes, so it is already in place when
    there is a certificate and an updater to read it.
  - `lfs: true` is **mandatory** on this job — see the LFS note in the README.
    Cache `.git/lfs` with `actions/cache`; the free tier's **1 GB/month
    download** cap is the binding constraint, not storage, and an uncached
    `lfs: true` checkout burns through it in roughly 77 runs.
  - Signing stays out of the build configuration. `electron-builder` reads
    `CSC_LINK` / `CSC_KEY_PASSWORD` from the environment, so nothing here has to
    change to *allow* signing. That is no longer the same as it being easy: see
    the HSM note under `electron-updater` below.
- **`electron-updater`.** `electron-builder.json` already stages `publish`
  (`github`, `draft`) — it emits `latest.yml`, which is harmless without an
  updater and required with one, and CI always passes `--publish never`.
  - [x] **Notification-only checking shipped** (2026-09-07). The app asks the
    releases API whether a newer version exists and says so; it downloads and
    installs nothing. `/releases/latest` returns only published, non-draft
    releases, so the drafts CI produces stay invisible until reviewed.
    - A failed check is reported as a failure. The previous `AutoUpdateManager`
      logged "checking for updates" and never checked (audit F-18), so the
      checker throws when it could not find out and the caller shows the reason
      — it can never resolve to "up to date" by accident.
    - It is the app's only outbound request, so it is a documented setting that
      stops the request rather than hiding the result, and README and
      SECURITY.md now say what it sends. The Google Fonts removal (F-30) was
      about an *undisclosed* connection; this one is disclosed and refusable.
    - The URL passed to `shell.openExternal` is checked against this
      repository's prefix. An `openExternal` that opens whatever it is handed
      launches arbitrary protocol handlers.
  - [x] **The download is not planned** (2026-09-09) — decided, not pending.
    Notification plus a manual install is the finished state of this feature,
    not a stopgap waiting on a certificate.
    - Unsigned auto-updates re-trigger SmartScreen on every update and some are
      blocked outright, so an in-app install would be *worse* than the manual
      route it replaced. A certificate is the only thing that changes that, and
      the ones that satisfy SmartScreen are an annual cost plus an identity
      verification process — not proportionate for a single-author personal
      project with a working manual path.
    - What the user loses is one download and one double-click per release,
      perhaps twice a year. What they keep is the app's only outbound request
      staying a single unauthenticated GET that can be switched off.
    - Nothing is being left half-built. `latest.yml` is attached to every
      release and `electron-builder.json` already stages `publish`, so if the
      decision is ever revisited the release side needs no change — but it is a
      decision now, and this item is closed rather than blocked.
    - **The "just add `CSC_LINK`" note elsewhere in this file was already
      stale.** Since June 2023 the CA/Browser Forum requires the private key of
      every new code-signing certificate to live on a FIPS-140-2 token or in a
      cloud HSM, so there is no longer a `.pfx` to base64 into a repository
      secret. Signing in CI now means an HSM signing service and a custom
      `signtool` step, which is a further reason this is not a two-secret
      change.
  - [x] **Reopened, and shipped: update in one click** (2026-12-10, plan
    U in [PLAN-2.1.md](Documentation/PLAN-2.1.md)). The reasoning above was
    never measured, and the measurement disagreed with it:
    - A file `electron-updater` downloads carries no Mark of the Web, so
      SmartScreen never inspects it; the per-user installer ran silently with
      no UAC prompt. Measured on 2026-12-10 by updating a packed, unsigned test
      build to the next one, three times, with Smart App Control off. A
      per-machine install asks for administrator rights, by design.
    - The download happens only on the user's click, from the folder of the
      release the check found (a `generic` feed). The check stays the only
      automatic request.
    - **Signed without a certificate.** `latest.yml` is signed with an
      Ed25519 release key (`scripts/sign-update.js`, Node's own crypto, no
      dependency); the app checks that signature before downloading, then
      holds the installer to the SHA-512 it signed. Without it, whoever could
      replace a release's installer could replace `latest.yml` beside it, and
      every copy would install their file silently. The idea is gitgud's
      (Tauri's minisign-signed updates), read on 2026-12-10.
    - The installer's `--force-run` relaunch never fired, so a PowerShell
      helper the app starts as it exits runs the installer and reopens the app.
  - `nsis.differentialPackage` is **off** deliberately. Differential updates
    need a signed, published baseline to diff against; against unsigned draft
    releases the blockmap is dead weight in every artifact. Turn it on with the
    certificate, not before.
  - The rationale above cannot live in `electron-builder.json`: electron-builder
    validates that file against its JSON schema and rejects unknown keys, so a
    `_comment` field fails the build rather than documenting it.
- [x] **`verify:packed` asserts what the app does** (2026-09-09). The false-pass
  probe had already been fixed — it tried port 8080 first, from a build that no
  longer opens one, so any unrelated process there reported success — but what
  remained was still only "the binary booted and something is listening", which
  its own comment admitted. It now makes three requests to the running packaged
  app:
  - a well-formed Unity heartbeat is **accepted**, which exercises routing, body
    parsing, payload validation and the JSON response in one call, and is the
    request the Unity plugin actually makes;
  - the same request without `Content-Type: application/json` is **refused**
    (415);
  - a request carrying an `Origin` header is **refused** (403).

  The last two are the loopback hardening, and they earn their place in a
  *packaged* check specifically: loopback is not a security boundary, and those
  two rules are the whole of what stands between a web page the user happens to
  be visiting and hardware this API can drive. A regression in either is
  invisible from the UI and cannot fail a unit test that stubs the server.
  Whether to make it a required check is now a question about CI cost — it needs
  a full packaging run — rather than about whether it proves anything.

---

## 3. More task providers, Jira first

**The Jira Cloud adapter has been run against a real Jira Cloud site**
(2026-09-08): projects and issues listed, statuses read back, and a task marked
done moved the issue on the board. The three format traps below all held on the
first try -- the numeric `started` offset, Atlassian Document Format comments,
and the `nextPageToken` pagination -- so they are recorded here as facts about
the API rather than as suspicions.

The three things that were most likely to be wrong, each of which would have
failed as a bare `400` with nothing in the body naming the field:

- `started` on a worklog must be `yyyy-MM-dd'T'HH:mm:ss.SSSZ` with a **numeric**
  offset. `toISOString()` is rejected, and so is the `+02:00` form the device's
  own `toIsoWithLocalOffset` produces -- Jira wants `+0200`.
- v3 comments are **Atlassian Document Format**, not strings. A plain string is
  what the v2 API took.
- `/rest/api/3/search/jql` pages on an opaque `nextPageToken`, not `startAt`.
  The `startAt` endpoint is the deprecated one, and `/project/search` still uses
  it -- so the adapter contains two different pagination loops on purpose.

What the live run *did* find was in the status round trip, and no unit test
could have caught it because the defect only appears across two operations.
Marking a task done does not close the issue -- it fires the configured
completion transition, since you send your own work for review rather than
closing it -- which in a default workflow lands the issue in "To Review",
category `indeterminate`. Reading that back on category alone gave
`in_progress`, and `saveTask` upserts with `status = excluded.status`, so the
next sync overwrote the DONE the user had just set. The badge changed its own
mind a minute later, which reads as the app forgetting. The readback now treats
a status named by one of the configured completion transitions as done, which
is the same answer `OpenProjectProvider` already gave for its configured To
Test / To Review status ids; the category stays the fallback, so an install
with nothing mapped still needs no setup.

**Worklog submission is verified too**, on both a Story and a Task, so the
adapter is exercised end to end: projects, issues, status readback, transitions
and worklogs. The apparent "time tracking works for Task and not Story" was the
delay below, not the issue type -- the same Task-type issue had one worklog
arrive and another not, which is what ruled the type out before the retest
confirmed it.

The delay was real, though, and worth recording because the fix reverses an
earlier deliberate decision. A finished session's worklog was queued and left
for the worker's own timer, `SYNC_INTERVAL_MS`, which is five minutes -- so
finishing a task and then looking at Jira showed nothing, which reads as a
broken sync rather than a pending one. `stopSession` now asks the worker to
drain immediately. The comment saying not to do that was correct when it was
written: a flush racing the timer over the same rows meant both POSTed them and
the session was billed twice. F-02 and F-03 removed that -- `processPendingQueue`
will not start a second concurrent pass and `claimSyncItem` is atomic -- so the
hazard is gone and only the delay was left.

Waking the worker was not enough on its own. A stop landing *during* a pass hit
the single-dispatcher guard and got no dispatch, so it waited out the full
interval anyway -- and for this app's core loop, finish one task then start and
finish the next, that is the common case rather than a corner, because a pass
holds a network round trip open. The guard now coalesces: a request arriving
mid-pass sets a flag and the row is drained before the pass ends.

Reading the app's own terminal during a live run settled the rest of it, and
the answer was not what the durations suggested:

- **`404 - Le ticket n'existe pas`.** One of the missing worklogs was for an
  issue that had since been deleted. Not a duration problem at all.
- **`400 - Le journal de travail ne doit pas avoir pour valeur Null`.** Jira's
  time tracking is minute-granular, so `timeSpentSeconds` below 60 rounds to
  zero minutes and is refused.
- **Neither stopped retrying.** `isPermanent` covered only 401/403, so both
  spent the full retry budget sending byte-identical requests to byte-identical
  URLs. Any 4xx is now permanent except `408` and `429`, the two that describe
  a moment rather than a request. The device driver already had this rule --
  its `413` is documented as permanent for the same reason -- and it had simply
  never crossed to the provider side.

The minute floor is declared by each adapter, `ITaskProvider.minimumLoggableSeconds`,
rather than fixed in the engine: it is a fact about each remote API, and
OpenProject records arbitrary durations, so it must not lose a user's time to
Jira's limitation. The engine reads it before queueing, and `JiraProvider.logTime`
enforces it as a *permanent* failure so a row queued by an older build parks
with an explanation instead of retrying.

That run also showed why the terminal was hard to read at all: an OpenProject
notification poll ran every sixty seconds regardless of which provider was
active, and printed a full stack trace each time for a server that was neither
running nor in use. It is gated on the active provider now, and a path that
degrades to an empty list by design logs one line rather than thirty.

One cause of the missing worklogs turned up while writing the tests for that,
and it is the likeliest explanation for the shortest of them. A session started
and stopped inside the same second logs **zero**: `elapsedSeconds` is floored to
whole seconds and clamped at 0. Every provider's `logTime` rejects a
non-positive duration by throwing `ArgumentException` -- deliberately -- but
`ArgumentException` is not a `ProviderRequestError`, so the queue cannot tell
the row is hopeless. It took the ordinary backoff and spent all
`MAX_SYNC_ATTEMPTS` retries across several hours before parking something that
could never have been sent. `stopSession` no longer queues a zero-second
session; the local worklog is still written, because the session did happen.

Worth noting how it hid: the two tests written for the immediate-dispatch fix
above both started and stopped in the same tick, so they were passing *because*
a zero-duration row was being queued. They now backdate the session's start
time, the same way the end-to-end simulation does.

Two existing tests had to change with it, which is worth being explicit about.
Both asserted a row was sitting in the queue as PENDING, and that state is now
too short-lived to observe -- with no provider configured the row is parked at
once where it used to be parked five minutes later. They assert the recorded
worklog instead, which is the fact that has to survive either way. The
end-to-end offline simulation also turned out to have been muting only the
worker it constructed while the engine's own stayed online, so "the machine is
offline" was never really simulated; it just never showed while nothing
dispatched at stop time.

Four defects came out of that first day, all fixed and all invisible to the
suite before they were reported:

- The bar showed `?` for accented characters. `sanitizeAsciiText` was written
  for exactly this and transliterates rather than substitutes, but only the
  notification composer and the device's element path called it -- the front
  matrix is rasterised through `PixelCanvas`, which called nobody. It now
  sanitises inside `drawTextClipped` and `drawSmallText`, before the
  measurement, since transliteration changes length.
- Finishing a task with the bar's own buttons logged the time and left the task
  in progress. `stopSession(comment, markDone)` takes the flag second and both
  hardware paths passed only the comment -- one of them an action named
  `COMPLETE_AND_LOG_ACTIVE_TASK`, the other the FINISH branch that plays the
  completion confetti on its way past. FINISH is also the wheel's default
  selection, so this was the press a user makes without scrolling.
- The bar displayed `10001: Active Task` -- Jira's internal issue id, which
  appears nowhere in Jira's UI, next to a placeholder title. `taskKey` and
  `customTitle` were optional arguments defaulting to the id and the literal
  string, and the app's IPC handler passed neither. The engine now reads both
  from the task row it already fetches, which fixes every call site at once
  rather than threading two more arguments through the bridge.
- The task list did not react to a status change. `onProjectsUpdated` refreshed
  the projects and not the tasks under them, and `fetchTasks` ran only when the
  selected project changed -- so leaving the tab and coming back was the only
  way to see a badge move, which reads as the action not having worked.

**Blocked on:** nothing else. The prerequisites below are all in place.

The provider interface already exists (`task-provider-interface.ts`), and
OpenProject and ad-hoc both implement it, so a Jira provider is mostly HTTP.

Five pieces of groundwork exist specifically so that adding a provider does
not multiply existing bugs:

- Providers now report failure by **throwing** a typed `ProviderRequestError`
  rather than returning `[]`. Returning an empty array was indistinguishable
  from "this user has no tasks", and the sync worker treated it as
  authoritative and pruned the local cache (F-01). A new provider must throw.
- The sync queue has a single owner and atomic claim semantics (F-02, F-03).
- `logTimeForProvider(providerId, …)` exists so a queued OpenProject worklog
  cannot be dispatched to whichever provider happens to be active when the
  worker wakes up.
- **Pagination is done (F-12).** One helper,
  `providers/openproject-collection.ts`, walks `_links.nextByOffset` to the end
  of any v3 collection and is used by all five collection call sites. It throws
  on reaching its page cap rather than returning a partial list, because a
  short list is exactly what makes the sync worker prune. A Jira provider
  cannot reuse the walker itself -- Jira paginates on `startAt`/`maxResults`
  rather than HAL links -- but the request half has now been extracted from it,
  below.
- **Provider credentials are encrypted at rest (F-11).** `db/secret-store.ts`
  wraps Electron's `safeStorage`; a value already on disk in plain text is
  upgraded the first time it is read. Every failure mode degrades rather than
  loses the key: no keystore means plaintext and one warning, and ciphertext
  written by another OS account reads back as "not configured" so the user is
  prompted to re-enter rather than shown a crash. The remaining exposure is
  that `GET_PROVIDERS` still hands the decrypted key to the renderer, because
  the settings form shows it -- making that field write-only is a product
  decision, not a bug fix.
- **Jira Cloud is a sibling adapter, not a subclass.** What the two providers
  share is already shared -- `providerFetch`, `ProviderRequestError`,
  `TaskScope`, `SecretStore` -- and what is left is all dialect. Two things the
  Jira side does *better*, worth stealing if the OpenProject one is ever
  revisited: status comes from `statusCategory`, which every workflow has, so it
  needs no configuration at all, where OpenProject needs three numeric status
  ids pasted in by hand. And transitions are configured by **name**, because a
  Jira transition id only means anything inside one workflow.
- **Which tasks to fetch is a setting, not a constant (F-12).** `shared/task-scope.ts`
  holds the vocabulary -- assigned to me / everything open / a custom query --
  and each adapter renders it in its own dialect, since OpenProject takes a
  JSON filter array and Jira takes JQL. The default is the old hardcoded
  behaviour, so an existing install sees the list it always saw. A custom query
  is validated before it is sent and **throws** if it is not a filter array:
  an invalid filter that quietly matched nothing would let the sync worker's
  prune delete every cached task for the project, which is F-01 reachable from
  a text field.
- **The error contract is settled: every provider method reports failure by
  throwing.** `logTime` and `updateTaskStatus` used to log and return a falsy
  result, which reached the sync queue as the string "Provider reported
  failure" -- the same row whether the API key had been revoked or the wifi had
  dropped. The queue now reads `ProviderRequestError.isPermanent` and parks a
  hopeless row at once instead of retrying a revoked key to its attempt
  ceiling, recording what the server actually said. That is only safe because
  saving credentials calls `requeueFailedItems()`, which had no production
  caller at all, making FAILED terminal in practice despite its docstring --
  so a corrected API key now un-parks the time the wrong one stranded.
  `fetchUnreadNotifications` still degrades to an empty list on purpose:
  nothing is pruned on the strength of it.
- **The shared HTTP client is done.** `providers/provider-http.ts` is the one
  place a provider talks to the network: per-attempt timeout, status
  classification into `ProviderRequestError`, `Retry-After`-aware backoff, and
  bounded retries. Every provider request now has a timeout, which none of them
  had. Its load-bearing rule is that **only GET/HEAD/OPTIONS are retried**:
  `POST /api/v3/time_entries` has no idempotency key, so repeating it after a
  response that was sent but never received bills the session twice, and an
  over-reported day is harder to spot than a missing entry the sync queue will
  resend anyway. `OpenProjectProvider` takes its `ProviderFetchOptions` through
  the constructor, so a test no longer has to stub a global to exercise it.

A fake OpenProject (`pnpm mock:openproject`, `scripts/fake-openproject.js`)
now serves a paginated, filter-aware v3 API. It backs
`tests/provider-integration.test.ts` and can be pointed at by the running app,
so a provider change can be exercised without an instance. A Jira provider
should grow its own routes in the same harness rather than a second one.

Also worth doing while this area is open:

- [x] **`deviceFetch` and `provider-http.ts` stay separate** — decided, not
  pending. What looked like duplication is one shared idea (timeout, bounded
  retries, backoff) wrapped around the part that genuinely differs: status
  classification. The device's codes carry meanings the providers have no
  equivalent for — `409` is a priority conflict and *not a failure*, `413` is
  permanent because retrying sends identical bytes — while the providers care
  about 401 vs 429 vs 5xx. A shared client would need a per-caller classifier
  injected, which is the whole of what is not already shared. `deviceFetch` also
  already had the timeout the providers were missing, so there is no defect to
  carry across. If the two ever converge, it should be on the backoff schedule
  alone: the one piece with no caller-specific meaning.
- [x] **A fake Jira and an integration test** (2026-09-09).
  `scripts/fake-jira.js` is a sibling of the OpenProject harness — same factory
  shape, same request-spy array, `pnpm mock:jira` to run it by hand — and
  `tests/jira-integration.test.ts` drives the real adapter over a real socket.
  It covers what a mocked `fetch` structurally cannot: that both pagination
  walks agree with a server (`startAt` for projects, the opaque
  `nextPageToken` for issues), that the worklog body carries a numeric offset
  and an ADF comment, that a transition configured by name resolves to the id
  the workflow uses, and that a 401 is classified as permanent.
  - The fake **clamps `maxResults`** the way the OpenProject one clamps
    `pageSize`. Without that, the adapter's request for 100 would be honoured,
    everything would arrive in one page, and both walks would silently never
    run — the harness would pass while proving nothing.
  - The test constructs `JiraProvider` directly and injects a `fetchFn` that
    rewrites the origin, because `sanitizeSite` forces `https://` and a
    plain-HTTP loopback fake is therefore unreachable through `ProviderManager`.
    Weakening the scheme rule to suit a harness would trade the F-11 fix for
    test convenience. The cost is that this exercises the adapter and not
    `ProviderManager`'s credential wiring, which the OpenProject integration
    test already covers.
- [x] **Jira is offered in the first-run wizard** (2026-09-09) — and step 2 now
  does something. The task was written as "add Jira to the dropdown", but the
  dropdown turned out to be decorative: `providerId` and `fallbackKey` were
  local `useState` that nothing read, `onClose` took no arguments, and the
  component contained no save call at all. A user who chose a provider here
  found the app still on its default. Adding a third option to that would have
  stranded a Jira user *worse* than leaving it out — the F-18 shape once more.
  - Completing the wizard now calls `setActiveProvider`, which already
    persists, reinitialises the providers and kicks a sync pass, so the
    Projects view fills instead of showing an empty list.
  - It collects only the minimum each provider needs to work: domain and API
    key for OpenProject, site, email and token for Jira. Not the transitions or
    the task scope — Jira reads status from `statusCategory` and needs no
    mapping to start, and duplicating the whole Settings form into the wizard
    is the constant-duplication trap in a different costume.
  - Only the chosen provider's fields are sent. `setActiveProvider` takes a
    partial update, so the other provider's stored credentials are left alone
    rather than blanked by empty strings from a form that never showed them.
  - A failed save is displayed. Closing quietly would leave the user believing
    setup had happened, which is the state the step was already in.
- [x] **`reconcileRemoteState` is no longer exposed** (2026-09-09). The
  `provider:reconcile` channel was declared on the preload bridge with **no
  handler in main**, so calling it rejected — the F-18 updater stub again, an
  API surface that throws when used. Nothing called it, on either side.
  - The channel, the bridge method and its type declaration are deleted
    together; `pnpm typecheck` is what proves all three went, because the
    `: IElectronAPI` annotation on the bridge turns any survivor into a compile
    error.
  - The provider methods stay. `OpenProjectProvider`'s is correct, tested code,
    and the day a UI wants a server-side day total the work is a handler plus a
    component rather than a rewrite.
  - The contract changed while it was open: `remoteLoggedTimeToday` is now
    `number | null`. Jira and AdHoc returned a confident `0` they had not
    measured, which a caller cannot tell apart from "you logged nothing today"
    — and that is the reading a UI would render. `null` means "this provider
    cannot answer". OpenProject returns `null` on a failed fetch too, for the
    same reason: understating the day as zero is the same lie in a different
    costume.
- [x] **The sync queue is visible** (2026-09-08). Every row that has not been
  delivered, with the provider's own message, the attempt count against the
  ceiling and when the next attempt is due, plus Sync Now and Retry Failed.
  It was built after diagnosing two failed worklogs took a terminal and three
  hundred lines of console for reasons already recorded on the rows.
  `getSyncQueueSnapshot` is a new read rather than a reuse of
  `getPendingQueueItems`: that one answers "what may I send now", so it hides
  both a parked row and one waiting out its backoff -- the two kinds anyone
  opening the panel is looking for. Rows are named from the local task cache,
  since the queue stores the provider's own id and `10004` appears nowhere in
  Jira's UI.
- [x] **`minimumLoggableSeconds = 60` is measured** (2026-09-09). It had been an
  inference — Jira's documented minute granularity plus one observed `400` — and
  if the real floor had been lower the engine would have been discarding time a
  user worked. `pnpm probe:jira-worklog` against a live Cloud site refused 1s,
  5s, 30s and 59s and accepted 60s, 61s and 120s. The boundary is exactly 60, so
  the constant was right and is now a fact rather than a guess.
  - The refusal is a `400` reading "the worklog must not be Null", with
    `errors.timeLogged` saying to indicate the time spent. It names neither the
    duration nor a minimum, which is why this took a live run to settle rather
    than being readable off a failed request. Recorded at the constant so the
    next person is not misled by it.
  - Worth keeping the probe: this is a fact about a remote API, not about this
    code, so Atlassian can change it without anything here failing.

---

## Device connection

- [x] **The bar's address and token are settings, not constants** (`ff8c072`).
  The app used to assume `10.0.4.20` over USB with no token, which held only
  until it did not: over Wi-Fi the bar takes a DHCP lease, and on one machine
  Windows' inbox CDC-NCM driver refused to start the interface at all (Code 10),
  leaving a passthrough-and-proxy on another address as the only way in. Both
  now live in `DeviceConfigDTO`, a changed address re-dials in place, and the
  host is validated against an allow-list before it reaches a URL. The traps
  that came with it -- token redaction in logged URLs, the `wsGeneration`
  guard against a superseded socket orphaning the live one -- are in
  `CLAUDE.md` §4, and the troubleshooting path is in the user guide.
- [x] **Find what removes the animated icon behind `IconAnimator`'s back.**
  Seen on 2026-10-02 with Unity compiling: the log alternated
  `remove icon_anim: device returned 400` and `Device is animating
  icon_gear_16x16`, once after each Windows notification the listener
  suppressed (screenshots, here). The animator handles it -- a 400 on a removal
  is "already gone" -- so nothing shows on the panel, but each round costs a
  removal and a redraw, and the driver logs the 400 as a warning before the
  animator files it as expected. Two questions: why a suppressed notification
  leads to a render at all, and what took the icon off the panel first.
  Reproduce with the real bar and a compile running; not a release blocker.
  **Answered on 2026-10-05, by the bar hanging twice.** Not the animator, and
  not the notifications, which only coincided with compiles: every Unity end
  rendered twice -- the engine's hand-back on the release, then the service's
  own idle render -- and each sent a clear. The clears ran side by side, so
  each removed `icon_anim` (the second got the 400), and a clear that came in
  after the removal skipped the settle and closed the screen at once, the
  sequence `CLAUDE.md` §4 records as hanging the bar. Clears are now
  serialised, a Unity end renders once and only when it still holds the
  display, a compile burst keeps the gear up for `UNITY_IDLE_RELEASE_GRACE_MS`
  instead of closing between compiles, and the 400 on a single-id removal is
  logged as "already gone". A day of Unity on the real bar was never read
  back: Unity support was removed on 2026-11-09. The rules it left in the
  driver stand.
- [ ] **Claude Code notifications show the Claude icon only some of the time**
  (reported 2026-10-02, after 1.2.0); the others draw the bell. Two
  candidates, not yet told apart. First, by design: `AppIconResolver` resolves
  off the notification path and caches in memory, so the first alert from an
  app after each launch draws the fallback -- which would read as "sometimes".
  Second, more than one sender: Claude Desktop (MSIX), VS Code and a terminal
  each post under their own AUMID, and not every one may resolve. The listener
  logs `appId=... | icon=resolved` or `icon=fallback:<id>` for every
  notification; one line of each kind for a Claude notification settles it.
  If it is the first, the cache could be warmed from the notification history
  at startup, or persisted.
  **The second is real for VS Code** (2026-11-04): it posts as
  `Microsoft.VisualStudioCode`, its shortcut is `Visual Studio Code.lnk`, and
  the resolver matched shortcuts by file name, so every one of its toasts drew
  the bell -- as did PowerToys' and Unity Hub's. Fixed: the shortcut is now
  found by AUMID through `shell:AppsFolder`. Claude Desktop (MSIX) resolved
  all along. What is left is the first candidate; the log line above still
  tells the two apart.
- [x] **Make the driver the one guardian of the hardware rules** (started
  2026-10-07, after the 10-05 hang). Four components talk to the display, each
  with its own concurrency discipline and none aware of the others: the frame
  gate, the clear chain, the animation player's scene lock and the icon
  animator's pump. Step 1 is done: `FirmwareSimulator` checks every request
  against the §4 rules, and the screen lifecycle tests run on it. A first
  generated stress run, mixing Unity, banners, the session and Lunch/Away over
  a device with latency, found on the current code:
  - **The screen closing with an image and an animation on it**, the pattern
    that hung the bar on rounds 3 and 4. Stopping a task with the idle clock
    on sends a clear (no session) and the LOGGED scene in one tick; the clear
    checks "nothing drawn since" before the scene's draw has answered, then
    sends its DELETE, and the two cross.
  - **A close too soon after an animation left.** A clear waits the settle
    after the animations *it* removed; a scene retired during that wait
    removes another, and the clear closes counting only its own. With the
    real 500 ms settle that is a close up to 500 ms early, the K case.
  - **A 508 and 30 ms frame streaming** when the same scene starts twice in
    one tick: the second uploads the `.anim` the first is already playing.
  - **Requests overlapping** all the time (about a thousand in sixty runs), and
    removals and clears the driver could have known were no-ops.

  **Step 2 is done** and fixes those: one queue for every display and asset
  request, so a check and the request it guards are atomic; a ledger of what
  the panel holds, which skips removals of absent elements, clears of an
  empty screen and uploads over a playing `.anim`; the settle enforced before
  anything that empties the panel, not only in `clearDisplay`. The stress
  test runs 30 generated days in CI with every rule enforced; 2000 ran clean
  locally, where the code before the 10-05 fix broke the close rules in a
  quarter of sixty. **Step 3 is done**: `DisplayHealthMonitor` records the
  last ten upload times, screen closes per hour and skipped requests, shown
  under Display Health in Device Diagnostics and carried in the diagnostics
  bundle, and logs one warning when the median upload passes 250 ms.
  **Checked on the real bar on 2026-10-07** (firmware 1.2.4, packaged build
  on a database copy): 38 compiles replayed through the webhook -- isolated,
  in bursts inside the grace, and with two ends in one instant, plus Play
  Mode -- for 26 screen closes and no hang. Uploads stayed at 24-69 ms
  (median 35-48) from first to last, no request timed out or was refused, and
  each burst closed the screen once. The bundle of a real Unity day was
  never read back; Unity support was removed on 2026-11-09.
- [x] **Display state found inconsistent by the same stress run**, none of it a
  risk to the device. **Done** (2026-10-07): the stress test now checks the
  panel against the state at the end of every run, with two Unity editors
  open, and that check found more than the three below -- 41 runs in 300 at
  first. The engine resumes a screen a preemption set aside, offers the free
  display to Unity as a background state before the mode, and Unity tracks
  one operation per editor. 4000 seeds run clean; each finding is a scripted
  case in `display-handback.test.ts`, eleven of which fail on the code
  before. **Checked on the real bar on 2026-10-07** (firmware 1.2.4,
  packaged build on a database copy): eight scenarios -- two editors
  compiling and in Play Mode, a build and a compile under a Slack banner,
  DONE! during Play Mode, leaving Lunch mid-compile, a session discarded
  under a banner -- each read back from the panel, all twenty showing the
  expected screen. Nine screen closes, no error, upload median 36-67 ms (the
  two outliers, 382 and 590 ms, were the LOGGED and LUNCH `.anim` uploads),
  and the bar back on its clock afterwards. Found, in order:
  - A one-shot scene (DONE!, LOGGED) ends by rendering the session without
    asking the engine who holds the display, so finishing a task during Unity
    Play Mode leaves the idle clock where the Play screen should be.
  - A Lunch render refused while Away is *queued*, and the engine replays it
    when Away ends: the app is back in WORK holding a Lunch lock at 95, which
    outranks every notification until something else releases it. Plausible
    in real use: lunch time arriving while the PC is locked.
  - `activeTrackerPriority` stays held after the session ends. Harmless at
    45, the lowest rank, but the engine reports a lock nobody holds.
  - The idle screen cleared whatever held the display when a session ended
    under it, a banner included.
  - A build preempted by a banner did not come back; a compile started under
    a banner never drew.
  - With two editors, the first compile to end took the gear down for both,
    and one editor's build end removed the other's build screen.
  - Leaving Lunch with an editor compiling: the gear's frame waited behind
    the sandwich scene, which never stopped.
  - Play Mode never came back after a compile: Unity took the lock at a
    forced 90 and Play Mode's own request, at 50, was refused by it.
- [ ] **Never remove a playing animation by id** (2026-10-07, before 1.2.1).
  Replaying every Unity scenario on the real bar for the release froze it on
  BUILDING 40%. The probe then reproduced it without the app: removing the
  playing gear icon by id hung firmware 1.2.4 on the 30th and the 59th round,
  the app on about the 13th and 36th, with uploads flat at ~23 ms to the end;
  the 1.2 KB pause icon survived 100. The 09-30 soak that called the old
  teardown safe ran ten rounds. Measured safe instead, 100 to 200 rounds
  each: closing the screen on animations alone, drawing another animation
  under the same id, and putting an animation to rest under an empty one
  before closing. **Done in code**: the driver parks animations under
  `blank_16x16.anim` and never sends their id in a removal; `clearDisplay`
  removes the images, waits the settle and closes on the animations; the
  simulator reports `animation-removed-by-id`. The same run found the bar
  coming back from its restart on the stale BUILDING screen -- the driver
  replayed its last pending frame -- so the driver now emits `reconnected`
  after any outage, a request with no answer included, and the renderer
  redraws the current screen. The stress test learned outages and reboots;
  3000 seeds run clean. **Checked on the real bar on 2026-10-07** (firmware
  1.2.4, packaged build on a database copy, no restart between runs): the 38
  replayed compiles, then the eight hand-back scenarios twice -- 47 screen
  closes, 90 frames and none failed, upload median 39-70 ms (the outliers,
  423-712 ms, the LOGGED and LUNCH `.anim` uploads), no error, no hang. The
  first hand-back run was spoiled by a real Unity editor posting to the test
  instance; the second, with it closed, showed every expected screen but one,
  covered by a real Claude notification that outranks compiling. The same
  day, the bar's USB cable pulled during a build: a build that ended while
  it was away came back on the clock, not on the stale BUILDING screen, and
  one still running came back on BUILDING with its hammer animating. A
  clear that fails because the bar is unplugged logged an error with a full
  stack; it is now one warning line. **Still to do:** the firmware report
  to Flipper, and `--compositing` in the probe, which still removes
  animations by id. **Firmware 1.3.1 does not fix it** (2026-11-04): its
  `canvas.c`, where removals and screen closes live, is identical to
  1.2.4's, and its log mentions neither.
- [ ] **Firmware 1.3: the probe and the release soak pass on a bar**
  (2026-11-04). 1.3 moved
  the `.anim` signature to `bicycle1` and reads nothing else; a 1.2 file is
  stored and drawn with 200s as a 9x9 load-error icon, which would have put
  that icon in place of every animated icon and scene. Every animation now
  ships in both formats, compiled by each firmware's own `seq2anim.py`, and
  the driver sends the one the reported version reads -- none when it reads
  none, and again after an update reboots the bar. The simulator learned the
  rule (`animation-unloadable`), and half the stress days run on 1.3.1.
  The bar is on 1.3.1, and `pnpm probe:busybar` passes every check there:
  it read the version, chose `bicycle1`, and saw the 33 KB Away scene
  play. `--teardown-soak --park --rounds 100`, the one close the app makes,
  passed all 100 rounds there with the 1.3 icon and blank, uploads flat at
  20-60 ms -- the same result as on 1.2.4. **Still to do:** a working day of
  the packaged app on 1.3.1 before this box is ticked. The probe now checks that a file in the
  other format reads back as the placeholder ("Animation in another
  format"), and on 1.3.1 it does: the gear as `bicycle0` drew 200 and showed
  a 9x9 still at (0,0). And 1.3.1's PR #1025 changes the
  USB network adapter's setup for Windows 11: re-test the native driver on
  the machine with the Code 10, with `usbipd` unbound first.

---

## 4. Animation and visual work

**Blocked on:** nothing now. F-07 (a full PNG upload every second) and F-08 (a
60 fps loop holding a power-save blocker through lunch) were the reason this
was gated, and both are fixed — frames are hashed and deduplicated, the
animation cache is bounded to two entries, and the blocker is released for
looping idle animations.

**Order of work, decided 2026-09-29.** Each is its own change:

1. ~~`BusyBarDriver` reports failure by throwing~~ -- done (below).
2. ~~**Our own fonts**~~ -- done (2026-09-29). Row 0 was the firmware's font
   (OFL-1.1, Flipper FZCO). Row 1 was a 3x5 font with 40 glyphs: `(`, `,`, `'`
   and `#` reached the bar as `?`, `g` and `q` were identical, and it cut at a
   fixed character count with no ellipsis, so mid-word. Both are replaced at the
   same size by Sprint 5 and Sprint Small.
   - Drawn as ASCII art in `packages/desktop-app/fonts/*.glyphs` and compiled
     by `tools/glyphs-to-ts.js`.
   - The generator refuses a missing character, a duplicate glyph or a blank
     edge column, and `fonts:check` runs in CI.
   - Row 1 now truncates by width with `…`, like row 0.
   - A large display face for the animation scenes belongs with the studio
     (item 3), which is its only user, rather than here.
3. ~~**An animation studio as its own package**~~ -- done (2026-09-29):
   `pnpm studio`, in `packages/anim-studio`. It is a standalone web editor,
   deliberately outside the Electron/React stack, that composes scenes in the
   official animations' visual language: a rounded gradient plate with an
   outline, an animated icon on the left, large text on the right.
   - It exports the PNG sequence `build-anims` already compiles.
   - It plays a scene on a real bar under its own application name.
   - Its display face, Bold 7, is generated alongside the app's fonts.
   - **Its bar preview has not yet run against a real bar.** Export and `.anim`
     compilation were exercised end to end; the upload and draw are covered
     only by tests against a scripted device.
4. **Our own animations and notification/event effects**, made with it:
   a sandwich stacking itself for Lunch, a steaming coffee for Away, animated
   icons for notifications and events. The three Flipper frame sets are
   removed in a separate change once the replacements have run on hardware.
   The `seq2anim` toolchain stays.
   - [x] **The official animations measured** (2026-09-29), in
     `packages/anim-studio/STYLE-GUIDE.md`. Only the icon moves, smoothly and
     anti-aliased at 60 fps. Every action is followed by a 1–1.6 s rest, and
     the loop ends on its first frame.
   - [x] **The studio brought up to that language** (2026-09-29). It gained
     keyframes with easing, anti-aliasing, motion blur, a glow layer, the
     plate's graded outline and highlight, text shadow and gradient, and Bold 9.
     Chosen with the user: pixel-art parts moved by smooth keyframes, 9px
     one-line titles, 60 fps.
   - [x] **Measured: an animated icon can sit beside a text image**
     (2026-09-29, `pnpm probe:busybar --compositing`). A 16×16 `animation`
     element at x=0 plays beside an `image` at x=17, and under a full-panel
     image with a transparent hole. With a higher `z_index` it plays above a
     full-panel opaque image. It keeps playing when only the text image is
     replaced. Notification and event icons can therefore animate on the
     device at zero requests per frame: the text is uploaded once.
   - [x] **Lunch and Away are ours** (2026-09-29). Lunch is a sandwich whose
     five layers fall, squash and stack, rest, then hop off the panel. Away is
     a coffee cup with three steam wisps rising and fading on staggered
     cycles. Both are studio scenes in `packages/anim-studio/scenes/`, 60 fps,
     with loops that close on their first frame, and both were read back
     animating from a real bar. `FRONT_ANIMATIONS` in
     `shared/render-constants.ts` names them, and a test checks each named
     folder exists with its frames and `.anim`. The playback paths are
     unchanged: the device plays the `.anim`, and PNG streaming takes over if
     it refuses the file.
   - [x] **Meeting is ours too** (2026-09-29). Three people behind a table
     speak in turn: the speaker nods, a soft spotlight comes up on them, and a
     speech bubble with a typing indicator pops above their head, then a rest
     before the next. It plays for the stand-up prompt and while tracking a
     stand-up task. Chosen with the user over three speech bubbles, which was
     the fallback if the table did not fit beside the 46 px title; it does, in
     18 px. At the same time Away moved to a purple plate and Meeting to a
     lighter blue, so each of the three has its own colour and reads at a
     glance: teal, purple, blue.
   - [x] **Animated icons: the mechanism, with the compiling gear**
     (2026-09-29). The screen keeps the static icon in its PNG at `z_index` 1;
     `IconAnimator` lays the 16×16 `.anim` over it at `z_index` 2, uploads it
     once per connection, and removes it alone with `element_ids` when the next
     screen has none. Every failure leaves the static icon showing. The probe
     gained two pixel checks for the layering the app uses: the icon stays on
     top of a redrawn frame, and removing it leaves the frame (firmware 1.2.4).
     Chosen with the user: Unity, the generic notification bell and the
     ceremony prompts animate; the tracking icon stays still, since it is on
     screen all day; app logos stay as they are.
   - [x] **The other icons** (2026-09-29): Play Mode, exception, bell, the
     end-of-day clock, the lunch-prompt burger and the Day Complete check,
     each animated from its own static bitmap so the rest pose matches it
     pixel for pixel. Build and bake get icons of our own, a hammer and a
     bulb, in place of the Unity logo, which is not ours to animate (chosen
     with the user). Work in progress moves steadily; events act, then rest,
     after the stepped gear read as a stutter. All eight read back animating
     from a real bar.
   - [x] **Task done is a full-panel scene played once** (2026-09-29), in
     place of the streamed confetti (about 80 requests over four seconds). A
     green badge drops in, the tick draws itself, confetti bursts and falls
     through, beside **DONE!**. Measured first: a one-shot `.anim` holds its
     last frame on the device, so the scene ends on the badge at rest and the
     session returns a second later. The emulator's preview of a
     device-played scene also keeps time with the bar now; it had been
     running at a quarter speed.
   - [x] **The OpenProject logo shines** (2026-09-29), on OpenProject
     notifications: a light sweeps across once, then it rests. The one app
     logo animated, by choice, and only with light -- its shape and blue are
     OpenProject's and stay exact.
   - [x] **The icons, reviewed** (2026-09-29). The earlier claim that each
     rest pose matched its still icon pixel for pixel was not true: colour
     quantisation had moved most of them, so the bar changed hue when an
     animation took over. Now exact, and a test holds it. Reworked where
     resampling spoiled 1px detail -- the burger hops by layers, the tick is
     retraced, the warning starts from its still -- and, at the user's
     request, the clock is redrawn as an alarm clock that rings and the pad
     is played rather than merely lit.
   - [x] **The three Flipper frame sets are removed** (2026-09-29), with their
     CC-BY-SA notice in `LICENSE`, the licence line in the installer's
     copyright and the docs footer. All three replacements had run in the app
     on the bar first. `Animations/` is now entirely ours; the old sets remain
     in history. The `seq2anim` toolchain stays, by choice.
   - [x] **Every screen, redone** (2026-09-30). An inventory of all
     twenty screens, rendered through the real renderer, found the checkmark
     shared by the tracking, paused, idle and Day Complete screens, the
     paused title cut to "SPR-...", and the Unity screens laying out the same
     information three different ways. Chosen with the user: Day Complete
     becomes a full-panel scene; the rest keep icon and two rows, put in
     order; interactions on the bar get feedback of their own.
     - [x] 9a, the screens put in order (2026-09-30): a stopwatch in three
       states for tracking, paused and idle; the paused task key whole, with
       STOP and FINISH side by side; every Unity screen as state, then
       project, then a one-pixel progress line.
     - [x] **Found on the way: clearing the display hangs the bar**
       (2026-09-30). Showing the new screens on the bar froze it, repeatedly.
       Measured in ten-round loops on firmware 1.2.4: emptying the panel
       closes the device's screen, and closing it after a picture and an
       animation have shared it hangs the bar within three to six rounds.
       Scene starts cleared the display, from screens that now carry
       animated icons. Scenes now go in under the frame and out under the
       next one, so changing screens never empties the panel; the driver
       tracks what it drew and takes animations down, with a pause, before
       the one clear left (idle clock, quit). A test replays the whole
       renderer against the firmware's screen rules.
     - [x] **The pause before the last clear, measured** (2026-09-30).
       `pnpm probe:busybar --teardown-soak` repeated the idle-clock release
       ten times with the 500 ms pause: no hang, uploads flat at 24-53 ms.
       The same release without the pause had hung on round 6.
     - [x] 9b, task selection (2026-09-30): a folder and a checklist for the
       two steps, the position as `3/12`, and a one-pixel scroll bar under
       the rows. Arrows beside the number were tried first and dropped: they
       cut a four-digit key such as `SPR-1428` beside `12/12`.
     - [x] **The picker, from use** (2026-09-30): each task's status on its
       card, the list sorted in progress -> to do -> done and then by the
       provider's priority (a new `priority_rank`, schema v4), and STOP /
       FINISH that stop at either end of the wheel.
     - [x] **The tracking screen, from use** (2026-09-30): the time in Sprint
       Bold 7, 7px digits where the 5px row face was, and the stopwatch
       ticking a seconds hand round its face -- a `.anim` the bar plays, so
       the frame still changes once a minute. This reverses "the tracking
       icon stays still": still, it read as nothing happening. Bold 7 moved
       from the studio to the app's fonts, since the app cannot import from
       the studio.
     - [x] 9c, LOGGED on STOP (2026-09-30): the amber stopwatch clicks and
       its hand sweeps back to twelve, from the bar's paused screen or the
       app's stop. The bar used to drop straight to idle, which read as the
       stop not having worked.
     - [x] 9c, GO! on starting a task from the bar (2026-09-30): LOGGED in
       reverse, landing on the tracking screen's icon. Found on the way: every
       lock release stopped the scene playing, so GO! would have lasted a
       frame.
     - [x] 9c, SEE YOU! at the end of the day (2026-09-30): a moon rising
       over a dusk plate and three stars coming out, in place of Day
       Complete's checkmark and two rows. The wrap-up's lock release now uses
       the scene's own duration. The animated check has no screen left; it
       stays until it is either given one or removed on its own.
5. [x] The rear display, measured and left to the firmware (2026-09-30).

Dropped on the same date, by choice rather than blocker: the lunch and break
countdown, the `coding` and `on_call` animations, and with the countdown the
device clock-skew correction, which only mattered for an element that hands
the device a timestamp.

- [x] **`BusyBarDriver` reports failure by throwing, not by returning `false`**
  (2026-09-29). This is the real fix behind the Away animation going dark for a
  fortnight. `uploadAsset` and `sendDisplayPayload` were `Promise<boolean>`, so a
  refusal was indistinguishable from a success to any caller that forgot to look.
  `.then(...).catch(...)` on one of them put the failure handling in a `catch`
  that could never run. TypeScript cannot help, because an ignored `boolean` is
  legal. An ignored rejection is an ESLint error under `no-floating-promises`, so
  throwing turns the whole class of bug into a build failure.
  - Every command now throws a `DeviceRequestError` with a `kind` (`disconnected`,
    `unreachable`, `conflict`, `too_large`, `busy`, `rejected`). A `409` on a
    draw is **not** an error: it resolves `'conflict'`. `sendPixelFrame` also
    tells `queued` and `superseded` apart from a refusal; all three used to be
    the same `false`. `connect()` and `reconfigure()` stay boolean, because they
    are probes.
  - **Converting the callers found the same bug a third time.** The renderer's
    frame deduplication was meant to forget a frame that did not land so it
    would be resent. The forgetting was a `.catch()` on `sendPixelFrame`, which
    never threw, so a refused frame stayed missing until the picture changed.
    A `409` deliberately keeps the frame, so a display held by another
    application is not re-uploaded on every render.
  - The animation player now also falls back to streaming when the clear before
    the draw fails (the animation would otherwise sit under the stale frame),
    and when the draw gets a `409`.
  - The ESLint `no-restricted-syntax` rule banning `.then(` under
    `src/main/hardware/**` landed with it, as a guard against the chained shape
    returning.
  - The suite gained the bad-result half for every command. Each mock had
    defaulted to success, so no failure branch in the driver had ever run.
  - `pnpm probe:busybar` covers hardware `.anim` playback at the pixel level,
    which catches the *symptom* against real hardware. It is a backstop, not a
    substitute: it only runs when someone runs it.

- [x] **`CountdownElement` is probed, and it is a layout exercise, not a
  rewrite** (2026-09-09). `pnpm probe:busybar` now draws one, reads the panel
  back with `GET /api/screen?display=0` and measures the pixels. Every number
  below is measured on firmware 1.2.3, not read from the spec.
  - **It does not render tall.** The warning that prompted this probe does not
    apply here: it draws **17×5px** for `01:06` — the same 5px height as row 1's
    own font. It has no `font` field and there is nothing to configure, but at
    that size there is nothing to fix either.
  - **It coexists with a 16px app icon comfortably.** Drawn at `x=17` beside a
    16×16 icon it occupies 17px of the 56px field, leaving 39px. The layout
    this was feared to break is not close to breaking.
  - **It ticks on its own.** Two readbacks 2s apart differ with no redraw from
    the app, which is the entire point: a live seconds display for **zero**
    uploads, against the two HTTP requests per frame the app pays today.
  - **`direction: "time_since"` counts up**, as documented, and
    `show_hours: "when_non_zero"` gives `MM:SS` until there is an hour to show.
  - **The trap, and it is a real one: the countdown counts against the
    *device's* RTC, not the app's clock.** The probe asked for 65 seconds
    elapsed and the bar drew `00:47`, because this bar's clock is **19 seconds
    behind** the host. Nothing is wrong with the element; the two clocks simply
    disagree, and the element believes the device. Handing the bar a timestamp
    computed with `Date.now()` displays a timer that is silently wrong by
    whatever the skew happens to be, and *nothing reports it* — the bar looks
    confidently incorrect. Re-running with the skew added produced `01:06`, so
    the fix is arithmetic, but it has to be deliberate: read `GET /api/time`,
    compute the offset, apply it to every countdown timestamp, and re-read it
    periodically since RTC drift is what caused this. Setting the device's clock
    instead is the other option and is a bigger decision — it is the user's
    device and the bar shows that time when this app is not running.
  - Until this is built the timer still shows `HH:MM`, not seconds: at 72×16 the
    paused layout clips to six characters, and seconds *rendered by the app*
    would mean a frame upload every second for a digit nobody reads. The
    countdown element is what makes seconds affordable, and it is now measured
    rather than hypothetical.
- ~~**Countdown display for lunch and breaks**~~ — dropped (2026-09-29). Not
  wanted; the measurements above stay as a record of how the element behaves,
  and the clock-skew work they describe is dropped with it.
- ~~**Wire up the rear 160×80 OLED**~~ — dropped (2026-09-30), and with it
  the **real CPU load on the performance monitor**, which only fed it.
  `pnpm probe:busybar --rear` read the rear for the first time and found it
  already useful: firmware 1.2.4 mirrors the front there at twice the size and
  shows its own clock when the front is empty. An app draw would replace
  that, and the firmware's own fonts there are small. Chosen with the user:
  keep the mirror. The preview-only rear modes (diagnostics, performance,
  stealth clock), their setting and the emulator's rear canvas are removed.
  The measurements are in CLAUDE.md §4 for whoever revisits it.
- Richer transitions and more `.anim` sets.
- [x] **The notification banner shows the message** (2026-09-07). It drew one
  centred row of eleven characters, and spent ten of them on a bracketed channel
  label the app icon already conveyed — so a Slack message reached the bar as
  "[Message]" and an ellipsis. It now uses the same icon-and-two-rows template
  as every other screen, still at one frame upload. Composition lives in
  `shared/notification-text.ts`, which is pure and tested, because the previous
  split across the listener and the renderer is what hid the problem.
- [x] **Per-app icon override reachable from the UI** (2026-09-07).
  `NotificationSourceRule.iconImagePath` was honoured by the listener but nothing
  could set it. It matters because Win32 icon resolution matches a Start-Menu
  shortcut by name and can pick the wrong executable.
- [x] **`pnpm editor` repaired** (2026-09-07). It had been resolving its bitmap
  module to the pre-move path and opening to an empty palette, which reads as
  "no icons yet" rather than as a broken tool. Now fails loudly at startup if
  the file moves again.
- [x] **The debug panel draws real screens** (2026-09-07). It used to inject
  hand-built payloads straight into the emulator, in a vocabulary main had
  stopped emitting — text at x=16 in a 56px field with a scroll rate, against
  x=17 in 55px and no scrolling. The panel a developer opens to check a layout
  was showing one the device cannot produce. Previews now run the real renderer
  over `PREVIEW_DISPLAY_SCREEN`, and the emulator's duplicate text
  rasteriser, marquee and second confetti simulation are gone with it.
- [x] **Dropped three animation sets that nothing played** (2026-09-07):
  `coding_72x16`, `dnd_72x16` and `on_call_72x16`, about 3.8 MB of the 12.5 MB
  in `Animations/`. No source file referenced them, and there is no state for
  `dnd` to attach to — `UserMode` is `WORK | LUNCH | AWAY`.
  - There was no compositing path to wire them into: `AnimationPlayer` sends one
    animation element at priority 95 and `transmitFrame` sends one full-panel
    image at priority 95, so they overwrite each other. An animation was
    therefore all-or-nothing across the whole panel, which suits only a state
    with nothing to say — Lunch, Away and the stand-up prompt, all already
    wired. `coding` would have to replace the task key and timer, and `on_call`
    needs a presence signal the app does not have.
  - **Firmware 1.2.3 lifts that blocker, and it is measured rather than
    assumed** (2026-09-09). `pnpm probe:busybar` against a real bar on 1.2.3
    reports `z_index` accepted on a draw and `element_ids` accepted on a delete.
    So elements can now be layered and removed individually instead of a frame
    being all-or-nothing.
    - Two elements at the same priority no longer have to fight: `z_index` is
      an integer, higher drawn on top, on the shared element schema.
    - `DELETE /api/display/draw` takes an `element_ids` array, with
      `application_name` as a sanity check that you own them.
    - **`z_index` genuinely reorders; it is not merely accepted** (2026-09-09).
      The first run proved only that the field survives a draw, which is a
      weaker claim than it reads as. The probe now draws two overlapping images,
      swaps their `z_index` and reads the panel back both ways: the frames
      differ, and the higher value is the one drawn on top. That is the fact §4
      would be designed around, so it is measured rather than inferred from a
      `200`.
    - `coding` and `on_call` are dropped (2026-09-29): not wanted, whatever
      the device now allows. The layering finding still matters for animated
      notification icons beside rendered text.
    - This does **not** make the animation work small. The blocker was one of
      three reasons; `coding` still has to coexist with the task key and timer
      inside 72×16, and `on_call` still needs a presence signal the app does not
      have. What changed is that the *device* is no longer the thing preventing
      it. Anyone picking §4 up should re-read this bullet rather than the one
      above it.
  - This stops future clones and CI checkouts fetching them, which is what the
    LFS bandwidth cap actually charges for. The objects stay in history; they
    are Flipper FZCO's own frame sets under CC-BY-SA-4.0 and can be restored
    from there or from [github.com/busy-app](https://github.com/busy-app).
- [x] **Row 0 is set in the BUSY Bar's own font** (2026-09-08). *Superseded on
  2026-09-29 by our own fonts (item 2 at the top of this section); kept as the
  record of why row 0 is proportional.* Reported from a
  photograph of the bar: every character stood two blank columns from the next,
  and `#` was an unreadable blob. Both came from one cause -- the hand-rolled
  "4x6" font was really 3px of ink in a 4px cell, drawn at a 5px stride, and 82
  of its 96 glyphs never used the fourth column. A `#` has nowhere to put two
  strokes and the gaps between them in three columns.
  - The firmware's own `lv_font_busy_regular_5` is now converted to
    `shared/busy-font.ts` by `tools/lvgl-font-to-ts.js`, which reads the
    generated LVGL C directly rather than a font binary. It asserts the 1-bpp
    packing assumption per glyph and fails loudly instead of emitting plausible
    rubbish, because a wrong bit order still yields glyphs of the right size.
  - The font is proportional, so there is no character capacity for row 0 any
    more: `i` advances 2px and `#` advances 6. `shared/proportional-text.ts`
    measures and truncates by width, and `PixelCanvas` uses the same helper --
    a one-character disagreement between composer and canvas is what truncates
    a row twice, the second time mid-word with no marker. The 55px field now
    holds about 14 characters of mixed case where it held 11 of anything.
  - `FONT_4X6` is deleted rather than kept as a fallback. Row 1's 3x5 font is
    untouched: it is genuinely fixed-width and legible at that size.
  - This adds a licence entry. The glyph table is **OFL-1.1** (Ark Pixel Font,
    (c) TakWolf; (c) Flipper FZCO), which permits bundling with an MIT
    application but keeps that one file under its own terms. See `LICENSE`.

---

## 5. Time tracking that forgives

**Done (2026-10):** ad-hoc time kept local and finishable; three ways to end a
session everywhere, with a confirmed discard; a task reassigned mid-session
kept and its completion confirmed; lunch never overriding what the user does;
a session left running across a change of day paused at the last activity and
asked about, with overtime untouched; worklogs filed on the day they began.

**Done (2026-10-15): correcting a worklog already sent.** Each send keeps the
provider's id for the entry (migration 8); corrections and deletions travel the
sync queue behind the send they correct; entries sent before the id was kept
are found by the marker in their comment. Corrected and deleted from Work
History.

**Done (2026-10-15): the edge cases of an audit of the whole time path.**
- A session's time goes to the provider its task came from.
- Lunch under Away stops the session.
- Projects made in the app survive the sync.
- A resend looks for its earlier send first.
- A closed task finishes without a transition.
- The open session follows a rename, and restarting a task no longer yours
  takes nothing back.
- The window refreshes after every sync, and a refused token is told.
- A clock set back during a pause is counted.
- The stand-up switches the timer to a Daily Standup task and back.
- Ceremonies keep to working days and holidays, and the week closes with a
  reminder.
- A session is split into worklogs at midnight and at long pauses.

**Done (2026-10-15): a session on the real bar**, firmware 1.2.4, against
a fake OpenProject. The picker, tracking, the paused menu,
DISCARD?, NOT YOURS, a closed task finished, the split at midnight, the
wrap-up prompt, a banner and the bar unplugged mid-question all behaved.
It found five bugs no test had, each now fixed with one that fails first:
lunch skipped whenever a task ran into it (the engine's tick read as a
start), unlocking into lunch keeping the Away scene, a task's reason for
leaving never read again, the wrap-up's cancel drawing twice, and the
window's preview drawing animations as pictures. The stand-up's screen
changed with it: the meeting scene of the prompt stayed while the stand-up
ran, and joining looked like nothing happening.

**Done (2026-10-16): the re-test.** Lunch with a task running stops it,
shows the sandwich and restarts the task at its end; locked into lunch and
unlocked during it, the bar goes from the coffee cup to the sandwich, and
the task still restarts after. The stand-up shows the session screen with
the meeting icon. It found one
more bug, fixed with a test that fails first: the stopwatch played on over
the sandwich, because the idle clock's clear was overtaken by lunch's draw
and the icon was counted gone anyway.

**Done (2026-10-16): the OpenProject contract on a real 17.9 instance**,
with SprintTicker's own provider against it: a time entry written, found
again by its marker, corrected with no `lockVersion`, and deleted. It found
the resend's search refused there -- 17.9 has no `work_package` filter on
time entries -- now fixed.

**Done (2026-10-16): the picker under a Unity compile**, from a real
editor: the picker stayed while Escape1 compiled, and BACK showed the gear.
It never showed covered: neither editor had ever run the plugin -- it had
no assembly definition, so Unity skipped it -- so the COMPILING seen over
the picker came from replayed events. Fixed, with the one compile error its
first real build showed.

**Done (2026-10-16): tasks nobody owns.** The sync keeps open unassigned
tasks and a teammate's in progress, each with whose it is (migration 12,
checked on real data); every list shows them under the **Unassigned** and
**Teammates'** switches, in the user's order; and starting an unassigned
task assigns it, leaving one taken meanwhile with whoever took it and
saying who -- toast, **TAKEN** on the bar, **Assigned to** in the window.
Checked on a real OpenProject 17.9 instance, the race included (the stale write answered 409 and the
second read decided again), and on the real bar; Jira against the fake only,
with no instance to try it on.

**Done (2026-10-16): open a task's page from the window.** An arrow beside a
task in the session panel, the Projects & Tasks panel and Work History opens
`<site>/browse/<KEY>` or `<site>/work_packages/<id>`. Main builds the URL
from the provider's own site and opens it only if it is http(s) there; the
renderer names the task, never a URL.

**Withdrawn (2026-10-22): instance-specific OpenProject extensions.**
OpenProject support is the stock API again, and ad-hoc time stays in local
history, never sent. What was measured on a real 17.9 instance along the
way stays: the `entity` filter for time entries and the assignment under
`lockVersion`.

**Done (2026-10-16): an animated meeting icon.** While the stand-up runs, the
three at the table take turns to speak, each sitting up a pixel, with a rest
between turns (`icon_meeting_16x16`, 336 frames, 8.9 KB). Its first frame is
the still icon, which `animation-assets.test.ts` checks.

**Done (2026-10-16): icons in the mini timer.** The icon of whatever holds the
bar sits beside the timer, with the screen's text as its tooltip: the
renderer keeps each frame's icon and pushes it only when it changes. Full-panel
scenes stand as an icon (`SCENE_ICONS`); Away and SEE YOU! got their own, a
cup and a moon taken from their scenes' sprites.

---

## 6. The 2026-11 redesign

**Status (2026-11-16):** release candidate. P0-P14 and P16 are done: the
new face, the undo and the held sends, interruptions as fragments, the
picker window, prompts without focus, History's week and Check my week, End
my day, the first run, the tray and the mini timer, the Stream Deck plugin
on protocol 2 with its shipped profiles, the bar rethought with the user
(Pause is yes and Pause again stops, the wheel's click interrupts or says
no, Back is unused, turning opens a short menu, the ⚡ icon, STAND-UP,
3 TO PLACE, MG-12 > RIN, NO TASK), and Tasks and Settings as their
screens. P15 -- the review, a dry run at 20 projects of 50 tasks, the
documents -- is done up to the candidate. The user's trial on the bar and
Stream Deck Mobile closed on 2026-11-16 (P15d in
`Documentation/REDESIGN-PLAN.md`), and its fixes are in; the user now uses
the candidate for real work. Also in 2.0: a SprintTicker server as a
provider (`PROVIDER-API.md`). 2.0.0 was published on 2026-11-17 and, before
anyone installed it, replaced in place on 2026-11-19 with the mini timer's
stay-on-top fix. With CI off until 2026-12-01, both were checked and built
by hand (CLAUDE.md §2), every gate CI runs passing locally. P15e, the motion
video, was dropped on 2026-11-24, the user's choice: the redesign is complete.

A new face and new flows for every surface: the window, the mini timer,
the tray, the bar and the Stream Deck. The target is drawn in
[`Redesign-2026-11-screens.html`](Documentation/design-history/Redesign-2026-11-screens.html)
(41 screens, a glossary, and a table of states × surfaces), and argued in
[`Redesign-2026-11.md`](Documentation/design-history/Redesign-2026-11.md).
It was reviewed in thirteen rounds by reviewers who had never seen the
app: a newcomer and a heavy user each time.

The model, in one sentence: one timer runs your task; when something
interrupts you, ⚡ times it apart, one interruption after another;
afterwards you place each one on a task, or keep it off the provider; time
reaches the provider when you stop, after 10 s to undo.

**The plan of record is [`Documentation/REDESIGN-PLAN.md`](Documentation/REDESIGN-PLAN.md)**:
fifteen phases, each landing working, tested and documented, with the
files, migrations, IPC and tests each one touches. Three releases:

- **1.5, the new face.** The grey look and type, then the four places
  (Today, Tasks, History, Settings in six groups), the header, and the
  developer tools hidden. Behaviour does not change.
- **1.6, the new flows.**
  - Every send waits 10 s and can be undone.
  - An overlapping entry is held.
  - In Progress and assignment come after two minutes of timing.
  - Interruptions become fragments in a row, and the task they interrupt
    waits as it was.
  - One picker, with Recent, Starred and Previous, in its own window.
  - Prompts never take the focus; Lunch and Away pause the task.
  - The window closes to the tray.
- **1.7, the rest.** History's week, timeline and Check my week; Add time
  and Split; End my day, with the PC shutdown after the undo; the first-run
  setup; the bar's new menus, each measured on a bar; and the Stream Deck
  plugin 0.6.0 on protocol 2.

Each phase's status is kept in the plan's last section, not here.

---

## 7. Next

Ordered; each says what has to be true first.

- [ ] **First: check 2.2.0 on a real database, then publish its draft.** On
  the computer that has SprintTicker and its history, since 2.1.0 cannot open
  the database once 2.2.0 has updated it. The draft `v2.2.0` is built and
  signed (2027-01-01).
  1. Quit SprintTicker from its tray icon: closing the window leaves it running.
  2. In an ordinary terminal, in an up-to-date clone (`git pull`, then
     `pnpm install`): `pnpm db:check-migration`. It works on a copy. With no
     clone there, copy `sprintticker.db`, `-wal` and `-shm` from
     `%APPDATA%\SprintTicker` to a computer that has one, and run
     `pnpm db:check-migration <path to sprintticker.db>`.
  3. **OK** at the end: publish the draft on GitHub. **PROBLEMS**: do not
     publish; fix the migration first.

  Already passed on a stand-in: 60 days of history made by the 2.1.0 app,
  killed during an interruption. Every row was kept, and 2.2.0 opened it.

- [ ] **Second, once 2.2.0 is published: merge Dependabot's two build-tool
  updates.** Not before: if the check above fails, 2.2.0 is built again, with
  the tools it was first built with. One at a time, each tried first.
  1. [#33](https://github.com/Istalry/SprintTicker/pull/33), vite 8.4.6. It
     bundles the app and the Stream Deck plugin. Run `pnpm deck:pack` before
     and after: if the plugin's files differ, raise its version above 0.7.0,
     or the next tag's build refuses it.
  2. [#34](https://github.com/Istalry/SprintTicker/pull/34), electron-builder
     26.18. CI never packages, so run `pnpm package:win` with
     `ELECTRON_BUILDER_CACHE` set to an empty folder: that is what runs the
     forced tar 8 (see "Dependency debt"). Then `pnpm verify:packed`: without
     the release key it may fail on the signature, and on nothing else.

- **Several tasks timed at once** (asked and approved 2026-12-30). Six parts,
  in this order; the bar and the Stream Deck come last.
  1. The engine keeps several sessions open: **done**.
  2. A day's total counts each hour once: **done**.
  3. The window and the mini timer list, start and stop each task: **done**,
     tried and accepted by the user.
  4. An interruption can run alongside the other tasks instead of pausing
     them. The engine's rules and the question in the windows: **done**.
  5. The `sprintticker` command and its MCP server: **done**. Every command
     was run against a demo app (2027-01-01).
  6. The bar, the Stream Deck and the tray: **done**, on the simulated bar
     only. Not tried on a real bar or deck.

  Ships in **2.2.0**, with the Stream Deck plugin 0.7.0, once the check above
  has passed.

- **Work of your own on the fly, one line per task, a calendar** (a user's
  feedback on 2.0.1-rc2, decided 2026-11-24). The design and the user's
  answers are [LOCAL-WORK-AND-CALENDAR.md](Documentation/LOCAL-WORK-AND-CALENDAR.md):
  *Project: Task: note* started from the picker, in a project of your own
  made there; the same name in the same project is the same task, and
  Today can show one line per task; History gets a week calendar with
  Google Calendar's gestures. Three phases, T1-T3, **done** (2026-11-24),
  released in 2.0.2.

- **AI agents can ask SprintTicker** (asked 2026-11-24). The design and the
  user's answers are [AGENT-INTERFACE.md](Documentation/AGENT-INTERFACE.md):
  one API in the running app, `/api/v1/agent/`, and two thin clients in
  `packages/agent-cli` -- the `sprintticker` command and its MCP server --
  for Claude Code and Claude desktop. **Done** (2026-11-24): A1, the app's
  reads behind a switch and a token (Settings › Data › AI agents); A2 and
  A3, the command and the MCP server; A4, both in the installer, run by the
  app's own executable, with the setup lines in Settings; A5, the writes --
  start, stop, done, pause, resume -- through the window's own commands,
  with the ten-second Undo. On 2.0.1-rc2 (2026-11-24) the installed
  command read the user's day and `claude mcp list` shows it connected.
  Released in 2.0.2: 2.0.1 was folded into it rather than released on its
  own (the user's choice, 2026-11-24). **A6** (2027-01-01) gives an agent the
  rest of what the window does -- interruptions, corrections, lunch, the
  stand-up, End my day, undo -- and ships in 2.2.0. **Left:** the user's
  trial from Claude Code and Claude desktop.

- **Stream Deck Mini, as an alternative to the bar** (planned 2026-10-16,
  revised 2026-10-22). The target is the six-key Mini: no dial, no screen,
  80x80 keys -- but the actions work on any Stream Deck. Decided:
  - **A plugin for Elgato's Stream Deck app**, on the official SDK
    (`@elgato/streamdeck`, MIT; 3.x needs Node 24 and Stream Deck 7.1). The
    app keeps the device, so the user's other keys stay, and SprintTicker
    ships no native module. Driving the device over HID was set aside: it
    takes the device from Elgato's app and brings `node-hid` into the asar.
    Injecting the bar's keys through `/api/input` was too: a bar key means
    something else on every screen, and a key labelled Pause must pause.
  - **Actions the user places, not a fixed layout** (revised 2026-10-22).
    The plugin declares actions, and the user drags each onto any key, as
    often as they like -- the Stream Deck app's own model. Each action's
    face is a pure function of the state, tested without a device:
    - *Session*: the bar's screen icon, the task's key and the time; pause
      or resume, or the window's picker with nothing running. Held, the
      picker whatever runs (revised 2026-10-22, below).
    - *Not done*, *Done*, *Discard*: the three ends. Done asks NOT YOURS?
      when `finishNeedsConfirmation` says so, and Discard always asks
      DISCARD?, each a second press on the same key.
    - *Yes* and *No*: the pending prompt -- the stand-up, the wrap-up (two
      presses), RESUME IT? -- and nothing, shown dimmed, when none is.

    **An answer never depends on how long a key is held** (the user,
    2026-10-22): a held press is too easy to get wrong, so yes and no are
    two keys, never OK held for BACK as first planned. A key may change with
    the state, as Session does, but its face always says what it will do.

    **Tried on Stream Deck Mobile, then cut to six** (2026-10-22). The phone
    app is a real device to the Stream Deck software, with the Mini's 3x2
    grid. Away changed nothing on a deck; Switch task and Session read as
    the same key; a Favourite was not worth a key. All three went, with
    `start`, `toggle-away`, `list-tasks` and the state's `mode` -- and
    Session's long press opens the picker, the user's own choice, so
    switching tasks needs no key of its own. Six actions are a Mini's six
    keys. The same test found the picker opening *behind* the app in front:
    Windows keeps the foreground from a process the user is not using, and
    the press reaches Stream Deck, not SprintTicker. `show()` + `focus()`,
    `setAlwaysOnTop` and `minimize()` + `restore()` all failed with another
    app in front; attaching to the foreground thread's input from
    PowerShell (`ForegroundRaiser`) brought it forward, measured.
  - **A profile the plugin ships, as a default to edit**: on the Mini, the
    six actions, one per key, with no folder -- the End folder planned for
    Not done, Done and Discard went with the three actions cut. Since
    plugin 0.5.0 (2026-11-09) the layout is Session, Interrupt and the
    answer keys A, B and C, five keys with one to spare. Installing
    the plugin is the whole set-up; anyone with another layout in mind, or
    another model, builds their own from the same actions.
  - **Done (2026-10-22): the app's side, which needs no device:** a WebSocket on 39123
    (`/api/v1/deck`, `ws` is shipped already) pushing the state when it
    changes -- the plugin ticks the time itself -- and taking `{ action,
    taskId? }`, validated, into a `DeckActionService` that calls what the
    mini timer and IPC call, so the rules cannot diverge. It never takes the
    bar's display. No token, as for Unity's webhooks; a handshake carrying an
    `Origin` is refused, since a browser opens a cross-origin WebSocket
    without CORS. The protocol lives in `shared/deck-protocol.ts`, the one
    place the plugin imports from. As built, a prompt key answers through
    `InputDecoder` (OK, BACK), as the bar's keys do; Done and Discard are
    refused without `confirmed` when they must ask, so a plugin cannot skip
    the second press.
  - **Done (2026-10-22): the plugin** (`packages/streamdeck-plugin`,
    `pnpm deck:pack`). The actions above, with key faces in SVG drawn
    from the state -- the bar's own icon on Session -- and a key showing
    OFFLINE rather than failing when SprintTicker is closed. The faces and
    presses are pure functions, tested for every kind; the controller and
    the link run on a hand-moved clock, and the link also against the app's
    real `DeckServer`; a package test holds the manifest to the code and to
    what the build writes, and `pnpm deck:validate` runs Elgato's validator
    in CI. The built bundle was run under a stand-in for the Stream Deck app
    against the packaged app on a throwaway profile, then on Stream Deck
    Mobile against the same app: registration, faces, an alert on Yes with
    nothing asked, and every key OFFLINE once the app quit.

  **Done: the user checked it works on a physical Stream Deck Mini
  (2026-11-24)**, with the profile the plugin ships (P13c).
- **Start with Windows, as a setting** (asked 2026-10-22). **Built
  2026-10-22** (`LaunchAtLoginService`). The tray's old *Start with Windows
  Startup* item wrote the login item and read it back from `openAtLogin`,
  which was never true for it; nothing else mentioned it. Now:
  - **A switch in Device & Logs**, beside the tray's, both reading Windows'
    own answer (`executableWillLaunchAtLogin`): its Startup apps page can
    turn the entry off behind the app's back. The window reads it again
    whenever it regains focus.
  - **Starting in the tray.** The entry carries `--hidden`, and a run with
    it makes the window without showing it; the tray, a second launch and
    the prompts show it. An enabled entry from an earlier version, which
    opened the window at every login, is rewritten at startup.
  - **The portable build** registers `PORTABLE_EXECUTABLE_FILE`, the file
    the user ran, since `process.execPath` names a temporary folder gone
    by the next login.
  - **Not from `pnpm dev`**, where the entry would start a bare
    electron.exe: the switch is shown disabled and says why.

  **Done: the user checked it at a real sign-in (2026-11-24).** The switch
  has since moved to Settings › General.
- **Stream Deck: better faces, and animated ones** (asked 2026-10-22).
  **Faces and one-shots built 2026-10-22**: the user chose "Tile" over the
  shipped faces and an LED-panel look, on a design canvas comparing nine
  states, and Done, Not done, Discard, Yes and No play a half-second
  one-shot. The Session key plays the bar's icon as the bar does, from
  the icon's own frames (built the same day): about one image a second for
  the stopwatch, which steps once a second, and up to ten for the gear --
  seen moving on Stream Deck Mobile the same day, banners included: the
  user kept the key a mirror of the bar, a notification's icon and all.
  **Releases carry the pack** (2026-10-22), as
  `SprintTicker-StreamDeck-<version>.streamDeckPlugin` beside the
  installer. Its version stays its own, the user's choice so that it can
  move apart from the app; `build-windows.yml` compares the new pack with
  the previous release's (`scripts/check-deck-release.js`) and refuses a
  tag whose plugin changed at the same version. First run on v1.3.0
  (2026-10-23): green, with no earlier pack to compare.
  **The 1.3.0 candidate ran on the real bar on 2026-10-23** (firmware
  1.2.4, packaged build on a database copy), driven from Stream Deck
  Mobile: pause and resume, Done to DONE! and the clock, the stand-up's
  Yes to the meeting table; and, from the window, an ad-hoc task under its
  name alone, the joined stand-up's icon playing on the device, and lunch
  with a task running -- the sandwich alone, the task back after it.
  Upload median 33 ms, nothing skipped, no hang. The LOGGED scene at the
  stand-up's end is covered at once by the task it resumes; the user
  kept it so.
  **Done: the user approved the faces on a physical Mini (2026-11-24).** Two different things
  answer to "animated icons", and only the first is ours to draw:
  - **The plugin's own keys.** Their images are what `setImage` sends, so an
    animation is the plugin's to play. Elgato's guidance for animated icons
    is 144 x 144, GIF or WebP, 10 to 20 fps, five seconds at most and under
    1 MB each. **Measured on Stream Deck Mobile (2026-10-22), with a
    throwaway probe plugin: `setImage` never animates.** An animated GIF,
    an animated WebP, SVG with SMIL and SVG with CSS keyframes all showed
    their first frame. Only the manifest's own state image plays as a GIF
    -- on the device, frozen in the Stream Deck app's window -- and
    `setImage` with no image brings it back, still playing. Frames sent
    from the plugin do play: asked for 15 fps, a Node `setInterval`
    delivered about 13 (365 PNG frames in 28.3 s, 211 SVG in 16.4 s), and
    the motion read as smooth on the phone. So a face that changes with the
    state can move only by the plugin redrawing it, a message per frame --
    worth it for one key at a time, and only while it moves; a manifest GIF
    suits only a face that never carries live text.
  - **An icon pack** (`.streamDeckIconPack`, made with Elgato's Icon Pack
    Man): icons a user picks from the Icon Library for *any* key. A user
    image set on one of our keys hides what the plugin draws, so a pack
    would dress other keys, not ours. A separate deliverable, and not needed
    for the first.

  What to animate is a design pass of its own, judged on the Mobile grid:
  the Session key already shows the bar's 16x16 icon of the moment, and the
  bar's animated icons -- the stopwatch's hand, the stand-up's speakers --
  are our own work, drawn in the studio, so a key can play the same motion
  the bar does. Every frame is drawn from scratch, never traced
  (`packages/anim-studio/STYLE-GUIDE.md`). The static faces need the same
  pass: their glyphs and text sizes were set before any key was seen on a
  device.

---

- **One way to edit an entry in History; updates in one click** (the
  user's feedback, 2026-12-10). The plan and the user's answers are
  [PLAN-2.1.md](Documentation/PLAN-2.1.md). Both ship in **2.1.0**.
  **History editing is done** (2026-12-10): the day's strip edits an entry as the
  calendar does, with handles, a shared selection with the table, drags on
  five minutes (one with Alt), a live time label and arrow keys. **Updates
  in one click are done** too (2026-12-10), signed with the release key: **Update and
  restart** downloads, sends the queue, installs and reopens the app, which
  reopened the 2026-09-09 decision under §2 once U0 measured no SmartScreen
  prompt.

## Test coverage: 80/70 reached on the honest metric

**Done**, as of the Jira provider, and raised again since. The suite measures
**93.24 statements / 87.15 branches / 93.76 functions / 95.64 lines across 4255
tests in 211 files** (2026-12-10, with signed updates in one click), and the floor is
ratcheted to 92 / 85 / 90 / 93.5.

It read 80/70 once before, until `@vitest/coverage-v8` 1 became 5 and AST-aware
remapping became the default; the same 346 tests then measured 76.19% instead of
88.15%. The suite did not get worse -- the ruler got accurate, and the old one
counted a whole line as covered when any part of it ran. Getting back here on
the accurate ruler took the provider work in §3, which is well-covered by
construction because none of it touches hardware or Electron.

The floor is still ratcheted up whenever the measurement rises. What is left is
not a number but the thin areas below.

Where the numbers are thinnest, worst first. None of these is a percentage
problem; each is a specific untested path:

| Area | Statements | Note |
| :--- | ---: | :--- |
| `main/diagnostics` | 98.5% | Was 66%. Closed below. |
| `main/services` | 94.8% | Was 78%. Closed below; what is left is mostly the default executors that shell out, which tests replace by design. |
| `main/hardware` | 93.7% | Was 74%. Closed below; what is left is mostly `display-renderer` and `animation-player` error paths. |
| `main/ipc` | 93.7% | Was 82%, branches 64%. Closed below. |
| `main/tray` | 92% | Was 69%. Closed below. |

- **`main/ipc` 82% → 93.7%** (2026-09-30), branches 64% → 87%, and this one
  found a defect. The registry subscribed to the decoder's actions twice, and
  both subscriptions sent `ON_HARDWARE_INPUT_EVENT`, so every press reached
  the renderer twice. The wrap-up modal counts presses: with the bar not on
  its prompt, one START armed the confirmation and the duplicate confirmed it,
  running the wrap-up -- and the shutdown, if ticked. The new tests drive the
  handlers by channel and payload shape: the wrap-up's partial failures, the
  shutdown aborted only when pending, lunch splitting and resuming a session,
  provider secrets stored sealed, the release-page allow-list, the diagnostics
  export's cancel and failure paths. **One more thing the suite did to the
  machine:** the wrap-up tests POSTed to ports 8081-8089, which saves the
  scenes of any Unity Editor open with the plugin. The save is now an
  injected `UnitySceneSaver`.
- **`main/hardware` 87% → 93.7%** (2026-09-30). `app-icon-bitmap-processor`
  (48% → 97%) is tested against a fake `nativeImage` whose `toBitmap()` hands
  back BGRA, as Chromium does -- swapping two channels fails four tests, where
  before it would have drawn every app icon with red and blue exchanged. The
  driver (84% → 93%) gained the StateStream socket against a fake `ws`: the
  `wsGeneration` guards on a superseded socket's close and messages are each
  pinned by a test that fails when the guard is removed, and the token is
  checked to reach the URL but never the log. Also the ping loop's loss,
  recovery and reminder, and the contract `formatHardwarePayload` enforces --
  every colour count in, exactly one or two out, since a wrong count reboots
  the bar. `input-decoder` (94% → 99%) covers a START that dismisses a
  notification instead of pausing, and the end-of-day confirmation starting
  over when its prompt leaves and returns. No defects found; one dead setter
  removed.
- **`main/services` 79.7% → 94.8%** (2026-09-30). The notification listener
  (63% → 96%) is now tested against a fake PowerShell process: its status and
  error lines, notifications shown and suppressed, message text kept out of the
  log, and the restart backoff -- including that the exit caused by a
  deliberate stop does not restart it, which mutating the guard showed nothing
  had pinned. `system-automation-service.ts` (61% → 99%) gained the macOS and
  Linux paths and a test that its test-environment guard never reaches the
  machine; Unity telemetry (83% → 98%) the screens that must come down --
  Unity closing mid-compile, a compile inside a build, the exception timer.
  **One defect, in the suite rather than the app:** the Unity injector's
  gitignore setup ran `git config --global` for real even with its path
  overridden, and on a machine with no `core.excludesfile` -- a CI runner, a
  fresh checkout -- *wrote* the test's temporary file into the global git
  config. Git is now an injected `GitRunner`, like the other shell-outs.
- **`priority-preemption-engine.ts` 83% → 100%** (2026-09-30), and this one
  found a defect too. Releasing a lock replays the next queued alert, then
  restores the context mode "if nothing was replayed" -- tested as the queue
  being empty, which it is right after the last waiting alert is taken out to
  be replayed. So a lone queued alert drew and the mode was restored over it in
  the same call; idle with the firmware clock on, that restore is a
  `clearDisplay`, and the alert vanished the instant it appeared. It now tests
  whether a replay took the lock. The new tests spell the matrix out rather
  than borrowing the shipped defaults, since the ranking is configuration.
- **`main/diagnostics` 66% → 98.5%**, and this one found defects rather than
  just covering lines. `logger-interceptor.ts` had **no test file at all**;
  writing one meant giving it a `restore()`, because `intercept()` was an
  irreversible change to a process-wide singleton and leaving it in place is the
  console-over-rpc hazard below. It also turned out `intercept()` was not
  idempotent: a second call captured the first call's wrapper as the "original",
  so every line would have been recorded twice and `restore()` would have
  unwrapped only one layer.
  - **Three fields in the diagnostics bundle were invented, not measured** —
    and this is the bundle a user attaches to a bug report. `appVersion` was the
    literal `'1.0.0'`, so every report since the 1.1.0 release named the wrong
    version. `electronVersion` fell back to `'30.0.0'` for a build running
    Electron 44. Worst of the three, `webhookServerStatus.listening` was
    hardcoded `true`: it asserted the Unity listener was up in exactly the
    bundle a user sends because it is not. `WebhookServer.getStatus()` now reads
    `server.listening` — the socket, not a flag that stays true after it dies —
    and anything genuinely unknowable is reported as unknown.
  - The single existing test **asserted all three invented values**, so it
    passed while the bundle lied. That is CLAUDE.md's "test the behaviour, not
    the implementation you just wrote", found in the wild.
  - The interceptor's most valuable test is the one tying it to
    `notification-redaction.ts`: what this class captures is what leaves the
    machine, which is how 1,175 real toast records once did.

Two more were closed on 2026-09-09, and both were behaviour a user
reaches with a physical control rather than percentage-chasing:

- **`input-decoder.ts` 66% → 94%.** The hardware task picker was entirely
  untested — the one screen driven wholly from the bar. The lock assertions are
  the point: `renderTaskSelection` acquires `menuPriority` on every redraw, and
  every exit has to release it. When nothing did, the lock outlived the menu
  and the bar stayed on the picker until an unrelated higher-priority event
  overwrote it (F-15); nothing proved that stayed fixed. The listener guard is
  now driven through `driver.simulateInputEvent` rather than by calling
  `handleHardwareInput` directly, so the try/catch is actually in the call
  stack — the earlier tests all bypassed the very guard that keeps a throw on a
  button press from terminating the main process.
- **`tray-manager.ts` 69% → 92%.** `updateContextMenu` is private and runs only
  from `initialize`, so its click handlers are reachable only through the
  template `Menu.buildFromTemplate` receives. The quit item used that technique;
  nothing else did, which left every item a user actually reaches untested —
  and the tray is how you pause without opening the window.

One thing that surfaced while doing it, worth recording because it failed the
gate while every test passed: the added tests multiplied this suite's console
output, and vitest forwards each line to the main thread over rpc. The worker
began tearing down with logs still in flight — `Closing rpc while
onUserConsoleLog was pending` — an unhandled error that exits non-zero on a run
where every test is green, intermittently and more often under coverage.
The first fix was to stub `console` at the top of each noisy fixture, before
anything logs. Volume was the whole problem; nobody was reading the output.

**That treated the symptom, and it came back** (2026-09-09). The diagnostics
tests reproduced it once in three runs while stubbing console correctly, because
per-fixture stubbing is whack-a-mole — the next suite that logs brings it back,
and the *forwarding* is the mechanism. `disableConsoleIntercept: true` in
`vitest.config.ts` writes console output straight to stdout instead of over rpc,
which removes the mechanism rather than the symptom: six consecutive clean
coverage runs since. The fixture stubs stay, because keeping the suite's output
readable is a separate and still-good reason for them.

The renderer is not measured at all -- `coverage.include` is `src/main/**` and
`src/shared/**`. Since 2026-09-30 it has smoke tests (below) that mount every
view, but roughly 4,700 lines of TSX are still otherwise untested. Extending
the gate to cover it is a separate decision from raising the floor on what it
already measures.

---

## Dependency debt still outstanding

- [x] **ESLint 8 -> 10, flat config** (2026-09-09). Done on
  `chore/dependency-debt`. It was planned as 8 -> 9; the registry settled that
  during the work — **9 is now the `maintenance` dist-tag and 10 is `latest`**,
  so stopping at 9 would have migrated onto a line already scheduled to expire.
  - `.eslintrc.cjs` and `.eslintignore` are both gone, replaced by
    `eslint.config.mjs`. Every rule and every explanatory comment moved across
    verbatim; the comments are the valuable part of that file.
  - **The measurement that made this safe:** the old config's findings were
    captured as a sorted `file:line rule` list *before* starting, and the new
    config reproduces it **exactly** -- 150 files linted, 36 warnings, 0 errors,
    byte-identical. A matching count alone would not have proved it; a rule that
    silently stops running is the failure mode here, and it looks like success.
  - A clean run still proves nothing about rules that no longer fire, so each
    load-bearing rule was deliberately broken and confirmed to error:
    `no-misused-promises` (the `async will-quit` bug class), `await-thenable`,
    `no-floating-promises`, both directions of the `no-restricted-imports`
    process boundary, and `react-hooks/rules-of-hooks`.
  - **`eslint-plugin-react` has no ESLint 10 release** (7.37.5 caps its peer
    range at `^9.7`), and on 10 it really does crash:
    `contextOrFilename.getFilename is not a function`. It is *only* the version
    **detection** path -- `settings.react.version: 'detect'` -- so pinning the
    version explicitly avoids it entirely and the rules run normally. That is
    why `settings.react.version` is a literal and must stay one until the plugin
    ships 10 support; `'detect'` is the tempting-looking change that breaks the
    whole lint run.
  - Three traps, recorded in `CLAUDE.md` §2 because each one presents as "the
    migration broke everything": `.eslintignore` is no longer read, `--ext` no
    longer exists (so `.js` files enter scope for the first time), and
    `@typescript-eslint/no-var-requires` was **renamed** to `no-require-imports`
    -- a disable comment naming the old rule had quietly stopped applying.
  - **`eslint-plugin-react-hooks` 4 -> 7** (v4 has no flat config at all). v7's
    recommended set is the React Compiler one and reports **16 new findings**
    across the renderer -- `set-state-in-effect` x14, `purity`, `refs`. They are
    not adopted here: this commit is a config migration, and those are renderer
    refactors in code that has no tests. Only the two classic rules are enabled.
    **Adopted in full once the smoke harness below existed** -- see the
    `react-hooks` item after it.
- [x] **A renderer smoke-test harness** (2026-09-30). A second Vitest project
  in jsdom with Testing Library: every tab mounts and shows its view, a session
  pushed from main reaches the screen, and the session card's finish paths are
  pinned -- including the DONE! the card used to request a second time. The
  `window.electronAPI` mock is typed as the whole `IElectronAPI` and
  type-checked by `tsconfig.renderer-tests.json`, so adding a bridge method
  without teaching the mock fails `pnpm typecheck`; that was checked by doing
  it. The items below were blocked on this.
- [x] **The full `react-hooks` rule set** (2026-09-30). `recommended-latest`
  replaces the two classic rules, and its 16 findings are fixed, none
  suppressed: `set-state-in-effect` x14, `purity`, `refs`. Two of the fixes
  were real bugs the rule had found: the end-of-day dialog stayed "Day
  Complete!" when reopened, and the task picker threw the user back to step 1
  when a sync landed mid-choice. Both modals now mount afresh on each opening.
  The history view also stopped trusting answer order and stopped spinning
  forever on a failed read. Each is pinned by a renderer test that fails on
  the old code.
- [x] **React 18 -> 19** (2026-09-30), with `lucide-react` 0.359 -> 1.48 in the
  same change, because 0.359 capped its React peer at 18 -- the same shape as
  the better-sqlite3 / Electron pairing in `CLAUDE.md` §2. No security
  advisory; done for its own sake once the smoke harness could see a
  regression. Nothing in the renderer used what React 19 removed, and every
  icon it imports still exists in lucide 1.x, so the only code change is the
  literal React version in the lint config. Typecheck, lint, the renderer
  tests (no React warnings on stderr) and a production build all pass.
  lucide is 1.48 rather than 1.49 because 1.49 was younger than pnpm's
  minimum release age; see `CLAUDE.md` §2.
- [x] **Bundle audit** (2026-09-30). Measured on a packaged `--dir` build. The
  app inside the installer went from a **45.7 MB app.asar plus 27 MB unpacked
  to 1.4 MB plus 3.9 MB**. The build-target question it was opened for turned
  out to be worth nothing; the packaging was worth nearly everything:
  - **Runtime `dependencies` held what Vite had already bundled.**
    electron-builder packs every `dependencies` entry, so lucide-react
    (22.5 MB of source), react-dom, React and the fonts shipped beside the
    bundle containing them -- 39 MB of a 42 MB asar. They are devDependencies
    now; `dependencies` is exactly what main loads at runtime
    (`better-sqlite3`, `ws`), held equal to the Vite externals by
    `runtime-dependencies.test.ts`.
  - **Three dependencies were dead.** `@busy-app/busy-lib` was never imported
    (it and protobufjs came to 4.3 MB), and `bindings` / `file-uri-to-path`
    were better-sqlite3 11's loader, unused since 13.
  - **better-sqlite3 shipped its SQLite sources and every platform's binary.**
    It loads one N-API prebuild; `deps/`, `src/`, the macOS and Linux prebuilds
    and `node-addon-api` are excluded in electron-builder.json.
  - **Stale compiled files shipped.** main and preload build with
    `emptyOutDir: false` for the dev watchers, so 56 files from July --
    including the deleted updater and a Notion provider -- sat in `dist/` and
    went into every installer. `build` now deletes `dist/` first.
  - Source maps (1 MB, loaded by nothing at runtime; main is unminified anyway)
    are excluded from the package, `public/` is no longer copied into main and
    preload, and the fonts ship woff2 only (-208 kB of `.woff` Chromium never
    reads).
  - **Targets:** `node18` -> `node24` for main and preload, `chrome152` for the
    renderer, and `electron 44.0` for autoprefixer, all in `build-targets.ts`
    and tied to the Electron major by a test. The JS output is byte-identical;
    the CSS lost 1.2 kB of prefixes. Correct rather than smaller.
  - The renderer's own JS was already healthy: 430 kB, react-dom most of it,
    lucide tree-shaken to 41 kB for 57 icons.
  - **Chromium's UI translations** (2026-10-01): 49 MB across 55 `.pak` files
    for an app whose interface is English. Only `en-US` ships now
    (`electronLanguages`), which took the installed app from 384 MB to 336 MB
    and the installer from 103.2 MB to 95.2 MB. The catch, measured with a
    probe under `--lang=fr`: Chromium's locale then falls back to en-US
    everywhere, and `toLocaleTimeString()` follows it, so a French Windows
    read `2:05:33 PM`. Times are formatted in Windows' regional format instead
    (`app.getSystemLocale()`, `formatClockTime`); the formatting data is ICU's
    and ships whole. That also fixed the maintainer's own machine, English
    Windows with a Belgian regional format, which had shown 12-hour times.
- [x] **Six Dependabot alerts** (2026-10-15). Three patched by overrides:
  shell-quote, source-map-js, and postcss-selector-parser -- the one override
  across a major, kept because the renderer's CSS built byte-identical on
  6.1.4 and 7.1.6. Three have no fixed release and stay open, each reachable
  only at build time with input from this repository: braces (Tailwind 3's
  globbing), http-cache-semantics and sprintf-js (electron-builder's
  `@electron/get`). They are recorded beside the overrides.
- [x] **Nine more advisories** (2026-10-22): Electron 44.9.3 for its
  WebHID/WebUSB permission check, Vite 8.3.5 for six in its dev server and
  `launch-editor`, and follow-redirects 1.16.1 by override, under `wait-on`. The three above still have no fixed release;
  `pnpm audit` now calls http-cache-semantics 4.3.0 patched, but a diff of
  the two releases shows max-stale handled as before.
- [x] **Fifteen advisories** (2026-11-02), Dependabot's and `pnpm audit`'s, by
  overrides within their majors: undici on three majors, fast-uri,
  follow-redirects, joi and the zod 4 under the lint rules. Two stay open:
  zod 3, which ships in the Stream Deck plugin through `@elgato/utils` and
  has no fixed 3.x, and minimatch, fixed only in 11 while its users ask for
  3, 5, 9 and 10.
- [x] **minimatch** (2026-11-17): ESLint 10.15 moved to 11; an override
  takes typescript-eslint 8.71, electron-builder's `app-builder-lib` and its
  `@electron/universal` across from 10 and 9. 3 and 5 are outside the
  advisory's range. typescript-eslint 8.74 asks for 11 itself (2026-12-02);
  the 10 line stays for `app-builder-lib`, still on ^10 in 26.18.
- [x] **ws and cross-spawn** (2026-12-02): ws 8.23.1 in the app and, by
  override, in the plugin's bundle (plugin 0.6.6); cross-spawn 7.1.2 under
  ESLint, by override within 7.
- [x] **The three that ship** (2027-01-01): ws 8.23.4, js-yaml 4.3.3 and
  semver 7.8.6, in 2.2.0.
- [x] **tar 8 under electron-builder, and the last seven** (2027-01-01). tar
  8 was first thought to break electron-builder 26. It keeps the one call a
  Windows build makes, `extract({ file, cwd, strip })`: the toolchain archives
  unpack to the same files, and a package builds from an empty cache. Forced
  by override until electron-builder asks for 8. With it: axios 1.23,
  parse5 8.1, minimatch 11.0.31, postcss-selector-parser 7.2,
  http-cache-semantics 4.3 and semver 5.7.3, all build or test tools.
- [ ] **zod 3 in the Stream Deck plugin.** Leaves when `@elgato/utils` moves
  to zod 4; its input is the Stream Deck app on the same machine.
- [ ] **Tailwind 3 -> 4.** It drops postcss-selector-parser and the
  chokidar/micromatch chain that carries braces, so it retires one override
  and one open alert. A renderer change of its own, measured the same way:
  the CSS before and after, and the renderer tests.

## Deferred findings

Carried forward deliberately, with the reason. This is not a backlog of things
nobody got to.

| Finding | Status | Why it is deferred |
| :--- | :--- | :--- |
| F-11 — credentials in plaintext, `http` scheme default | Closed | `sanitizeDomain` assumes TLS for a bare host, so a Basic-header API key no longer goes out in clear text; `SecretStore` encrypts it at rest through `safeStorage`, upgrading existing plaintext on first read. What is left is not this finding: the settings form still receives the decrypted key over IPC because it displays it. |
| F-12 residue — no `fetch` timeouts in the provider layer | Closed | `provider-http.ts` gives every provider request a timeout, so a hung OpenProject can no longer stall a sync pass indefinitely. Saving credentials still does not await its sync, which is now a choice about UI responsiveness rather than a hedge against an unbounded request. |
| F-12 residue — `getTasks` hardcodes `assignee = "me"` | Closed | Now the `op_task_scope` setting: assigned to me (the default, unchanged behaviour), everything open, or a custom v3 filter array. The scope vocabulary is shared so Jira reuses it rather than inventing a second one. |
| F-18 — updater | Deleted, not implemented | The stub claimed to check for updates and did not. Deleting a lie is an improvement; §2 is the real fix. |
| Partial unique index on `active_sessions` | Done | Migration 6 (2026-09-30). The repair path: every open session behind the newest is closed where the next one began, and its time kept as a local worklog marked as recovered, not sent to the provider. |
| Foreign keys on `worklogs` → `tasks` | Done | Migration 5 (2026-09-30). The orphan decision: an archived tombstone per orphaned task, named from the session that logged it, and from then on a task with worklogs is archived rather than deleted. `tasks.project_id` and `worklog_sync_queue.task_id` stay unconstrained on purpose: an archived task outlives its project, and a queued worklog outlives its task until the provider answers 404. |
| Sync idempotency | Documented limitation | `reclaimStaleSyncItems` can re-POST if the app died after OpenProject accepted but before the row was marked `SYNCED`. The v3 API has no idempotency key; the sync id is embedded in the comment so duplicates are greppable. |
| Task description field | Done | Migration 7 (2026-09-30). Jira's ADF and OpenProject's Markdown become one line of plain text, capped at 500 characters. The bar's picker shows the key, then as much description as fits -- the key first, so it is never the part cut off; the app shows it under the title and searches it. |
| Code signing | Not planned | Deliberate, as of 2026-09-09, not a gap. A SmartScreen-satisfying certificate costs money annually and requires identity verification, which is out of proportion to a personal project whose manual install works. Builds stay unsigned and the first-run warning is documented where a user meets it. Note that the old "adding one is two repository secrets" claim no longer holds: new code-signing keys must sit on a hardware token or in a cloud HSM, so CI signing needs a signing service, not a `.pfx` in a secret. |
| Timezone changed between a session's start and its end | Deferred | Every instant is stored in UTC, so no time is lost; only the day a worklog is filed under follows the machine's zone when it ends. Rare, and the split at midnight already files each piece by its own start. |
| The same numeric id on Jira and OpenProject | Deferred | Only one provider is active at a time, and a session records the provider its task came from (migration 9), so time goes to the right one. Prefixing task ids per provider would close it for good, at the cost of a migration of every task and worklog row. |
| macOS / Linux | Out of scope | The notification listener is PowerShell against the Windows Action Center. Porting means a second listener, not a build target. |

---

## Not planned

- Multi-user, teams, or any hosted component.
- Multiple devices from one app instance.
- **Unity Editor support** -- removed on 2026-11-09, the user's decision:
  the Editor package, its telemetry screens, the project linking and the
  wrap-up's scene save. Its routes now answer 404, and its stored priority
  rules are dropped on load. Bringing it back starts from the history
  before that date, and from the traps `CLAUDE.md` recorded with it.
- **Personal days off from OpenProject** -- withdrawn on 2026-11-16, the
  user's decision. OpenProject 17 records a user's own days off
  (`/api/v3/users/{id}/non_working_times`); the working calendar reads the
  instance's holidays only, and a SprintTicker server's `calendar` may
  include the user's leave itself (PROVIDER-API 7.3).
- Becoming a general-purpose BUSY Bar SDK. The device's own API is documented
  by its authors at [github.com/busy-app](https://github.com/busy-app).
