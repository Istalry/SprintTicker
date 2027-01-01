# CLAUDE.md — working in this repository

The product is **SprintTicker**. "BUSY Bar" is the Flipper FZCO device it
drives, not this project; keep the two apart in anything user-facing.

Guidance for Claude Code and any other AI agent working on BUSY Bar. Read this
before changing code; most of it is knowledge that is expensive to rediscover
and invisible in the source.

## 1. What this is

A pnpm workspace with three packages:

| Package | What it is |
| :--- | :--- |
| `packages/desktop-app` | Electron 44 + React 19 + Vite 8 + Vitest 5 + Tailwind + better-sqlite3 13. Most of the code. |
| `packages/anim-studio` | The animation scene editor (`pnpm studio`): Vite + plain TypeScript, no React, no Electron. A development tool; nothing in it ships. |
| `packages/agent-cli` | The `sprintticker` command and its MCP server (`sprintticker mcp`): how an AI agent asks the running app, over `/api/v1/agent/`. Node 24, bundled by Vite into one file, no dependencies. |
| `packages/streamdeck-plugin` | A plugin for Elgato's Stream Deck app (`io.github.istalry.sprintticker.sdPlugin`): Node 24 + `@elgato/streamdeck` 3, bundled by Vite. Keys that drive the session over the app's WebSocket. Ships on its own, as a `.streamDeckPlugin`. |

The desktop app tracks time against tasks, drives a physical BUSY Bar LED
display over USB, and mirrors Windows notifications onto it.

## 2. Commands

```bash
pnpm dev              # Vite renderer + preload/main watchers + Electron
pnpm dev:mock         # the same, with no hardware attached
pnpm test             # vitest run, the app, the studio, the Stream Deck plugin, the agent client
pnpm test:studio      # the studio's tests only; no native module involved
pnpm test:deck        # the Stream Deck plugin's tests only; no native module either
pnpm test:agent       # the AI agent client's tests, against the app's real routes
pnpm test:coverage    # floor: 92% stmts / 93.5% lines / 90% funcs / 85% branches
                      # a ratchet -- raise it, never lower it to make a run pass
pnpm typecheck        # main, renderer and renderer-test tsconfigs, the studio, the plugin
pnpm lint             # 0 errors expected; renderer floating-promise warnings are known
pnpm package:win      # electron-builder, unsigned
pnpm editor           # pixel editor for 16x16 bitmaps
pnpm studio           # animation studio on http://127.0.0.1:5180
pnpm dryrun:scale     # 20 projects x 50 tasks, 60 days, every screen timed (P15b)
pnpm deck:validate    # build the Stream Deck plugin, run Elgato's validator on it -- in CI
pnpm deck:pack        # build it into dist/*.streamDeckPlugin
pnpm agent:build      # the sprintticker command into packages/agent-cli/dist/
pnpm fonts:build      # compile packages/desktop-app/fonts/*.glyphs into shared/fonts/
pnpm fonts:check      # fail if a generated font is stale -- this runs in CI
pnpm fonts:preview "text"   # print text in every font, in the terminal
pnpm db:check-migration [db]  # migrate a COPY of the real database, report losses
pnpm provider:check --fake    # the Provider API's 16 checks against its fake -- in CI
pnpm mock:provider    # a fake SprintTicker server on :8097, token fake-provider-token
```

**Every push of a `v*` tag builds that release, and a moved tag is a
push.** `build-windows.yml` then replaces the release's files with its own
build (`gh release upload --clobber`), published or not. Moving v1.4.0,
v2.0.0 and v2.0.2 to rewritten history (2026-12-02) rebuilt the first two
releases' files from the same source; v2.0.2's build stopped at the plugin
check and kept the files its users had. A tag is moved only on the user's
word, knowing that its release will be rebuilt. Never re-run an old tag's
build either, for the same reason.

**better-sqlite3 needs no rebuild, for either runtime.** Version 13 is an
N-API addon (`NAPI_VERSION=10`) and ships one binary per platform in
`prebuilds/`; `lib/win32-x64.js` loads `prebuilds/win32-x64.node`
unconditionally. Node 24 (ABI 137, for Vitest) and Electron 44 (ABI 149) load
that same file -- measured on 2026-10-01, by loading it in both on `:memory:`.
N-API is what makes the ABI number irrelevant.

This used to be the worst trap in the repository: `pretest` rebuilt for Node,
`predev` rebuilt for Electron, and a skipped one failed with
`NODE_MODULE_VERSION`. With 13 both rebuilds had become no-ops -- nothing in
the package had changed since the install a month before -- so they are gone.
`runtime-dependencies.test.ts` fails if a future version stops being N-API or
stops shipping the Windows prebuild, which is the day this paragraph needs its
old content back.

`pnpm-workspace.yaml` sets `better-sqlite3: false` under `allowBuilds`. The
package carries a `binding.gyp`, so pnpm runs `node-gyp rebuild` on it when
allowed -- a run that compiles nothing, because the gyp file detects the
prebuild, but that still needed Python and MSVC on a fresh machine. Removing
the entry instead does not work: pnpm then fails the install with
`ERR_PNPM_IGNORED_BUILDS` and writes `set this to true or false` into the file.
For the same reason `electron-builder.json` sets `npmRebuild: false`: its
rebuild ran `node-gyp rebuild --runtime=electron` at every package, built
nothing, and the project files it left in `build/` shipped in
`app.asar.unpacked`. A packaged Electron 44 loads the prebuild as it is
(measured on 2026-10-01 with the packaged exe under `ELECTRON_RUN_AS_NODE`).

The history behind it, still worth knowing: upgrading Electron 30 to 44 made
better-sqlite3 11 fail to *compile* -- hard C++ errors, because V8 had changed
underneath it (`v8::External::Value()` gained an isolate parameter,
`PropertyCallbackInfo::This` was removed). 11 was built against V8 directly;
13 is not, which is why an Electron major no longer implies a better-sqlite3
review, and why Dependabot no longer holds back its majors.

**Lint config is flat config, in `eslint.config.mjs` at the repo root.** ESLint 8
reached end of life; the repository is on ESLint 10 (9 is the `maintenance`
dist-tag). Four things about it are worth knowing before you touch it, because
each presents as "the migration broke everything":

- **`.eslintignore` is not read any more**, and the file is deleted rather than
  left lying around doing nothing. The ignore list lives in the first config
  object. If `scripts/` or `tools/` ever start reporting errors, this is why —
  they are deliberately unlinted, untyped, dependency-free CommonJS.
- **`--ext` no longer exists.** The old invocation was `eslint packages --ext
  .ts,.tsx`, so `.js` was never linted; the config reproduces that by ignoring
  `**/*.js`. Removing that ignore means `postcss.config.js` and
  `tailwind.config.js` enter scope and fail on `module is not defined`.
- **`settings.react.version` must stay a literal, never `'detect'`.**
  `eslint-plugin-react` has no ESLint 10 release, and its version *detection*
  path crashes the entire run with `contextOrFilename.getFilename is not a
  function`. Pinned, the plugin works normally. Revisit when the plugin ships
  ESLint 10 support.
- **`@typescript-eslint/no-var-requires` was renamed `no-require-imports`.** A
  disable comment naming the old rule silently stops suppressing anything.

`eslint-plugin-react-hooks` is on 7 with its full `recommended-latest` set --
the React Compiler rules, not just `rules-of-hooks` and `exhaustive-deps`. The
one that shapes renderer code is **`set-state-in-effect`**, and it is stricter
than it reads: it flags any call in an effect's body to a local function that
sets state, **even when the state is only set after an `await`** -- the
compiler does not model `await`, so an `async` loader called from `useEffect`
is always a finding. State set in a `.then` callback or a subscription
callback is fine. The idioms that came out of fixing its 16 findings:
- A read an effect starts is a promise chain, or a stateless reader whose
  answer is applied in `.then` (`useWorklogs`).
- "Loading" is derived where it can be -- the day read versus the day
  selected -- rather than a flag raised before the request. The derived form
  also drops a late answer for a previous selection.
- A flag that is true only because the bridge is missing is a lazy
  `useState` initialiser, not an `else` branch in the effect.
- A modal that must start clean on every opening mounts its content only when
  open, so `useState` initial values are the reset.

**pnpm refuses versions younger than its minimum release age -- and `pnpm
add` quietly writes an exception for them.** Adding `lucide-react@^1.49.0`
the day 1.49.0 shipped did not fail: pnpm appended `minimumReleaseAgeExclude:
[lucide-react@1.49.0]` to `pnpm-workspace.yaml` and installed it, which is
the supply-chain policy switched off for that package by a side effect. A
later install then rejected the lockfile outright. Check
`git diff pnpm-workspace.yaml` after every `pnpm add`; if the exclusion
appeared, revert it and ask for the newest version old enough instead (1.48.0
there). An exclusion is a decision for the user, not something to keep
because a tool wrote it.

**`dependencies` is what ships, not what the code uses.** electron-builder
packs every `dependencies` entry into app.asar, while Vite has already bundled
everything main and the renderer import except the externals in
`vite.config.electron.ts`. So a package the renderer uses belongs in
**devDependencies**, and `dependencies` is exactly the non-builtin externals --
today `better-sqlite3` and `ws`. `runtime-dependencies.test.ts` holds the two
lists equal: React and lucide in `dependencies` were 39 MB of a 42 MB asar,
and an external missing from `dependencies` would crash only the packaged app
on its first `require`, never `pnpm dev`.

**The build targets are a pair with the Electron version**, like
better-sqlite3. `build-targets.ts` holds Electron's Node and Chromium versions,
read off Electron itself; its test fails when the installed Electron major
moves. Read the new ones with `ELECTRON_RUN_AS_NODE=1 npx electron -p
"JSON.stringify(process.versions)"`. `@types/node` belongs to the same pair:
its major is Electron's Node major, Dependabot is told to ignore its majors,
and raising it is part of the Electron upgrade, never a PR of its own.

**Never name a script `clean`.** pnpm 11 has a built-in `pnpm clean`, which
deletes `node_modules`, and a built-in shadows a script of the same name. The
build's step is `clean:dist`, invoked as `pnpm run clean:dist`. **Nor `pack`**:
`pnpm --filter <plugin> pack` ran pnpm's own and left an npm tarball at the
repository root (2026-10-22), so the plugin's is `pack:plugin`, reached
through the root's `deck:pack`.

**The installer carries the Stream Deck plugin** (P11a, the user's choice,
2026-11-12): the first run's "Install the plugin" opens
`resources/StreamDeck/SprintTicker.streamDeckPlugin`, so `package:win` runs
`pack:plugin` before electron-builder, and `verify:packed` fails a build
without it. The copy is whatever plugin version the app was built with; the
plugin's own release, and its version rule (§3), are unchanged.

**The installer carries the AI agents' command too** (A4, 2026-11-24):
`resources/agent/sprintticker.mjs`, run by `SprintTicker.exe` under
`ELECTRON_RUN_AS_NODE` -- Electron's `RunAsNode` fuse must stay on, or every
agent's setup breaks -- and `sprintticker.cmd` beside it, which finds the
executable two folders up. `package:win` runs `agent:build` first and
`verify:packed` runs both against the app it started. Never offer the
portable build's paths: they are a temporary folder.

**Update and restart installs after the app has gone, and reopens it
itself** (U, 2026-12-10). Four things about it:
- **The feed is one release's folder**, a `generic` provider at
  `releases/download/v<version>`, set just before the download: the
  `github` provider installs whatever is newest *then*, which may not be
  the version the banner named. `IpcHandlerRegistry` installs the version
  the last check found, never one a window sends.
- **The installer starts only after the teardown.** NSIS kills a running
  copy about two seconds after it starts, which would leave the bar
  showing the last frame. So `quitThen` runs the normal will-quit, and the
  helper waits for this process to exit.
- **The installer's own relaunch (`--force-run`) never fired** on our
  assisted installer, and **`powershell.exe` spawned `detached` exits 0 at
  once and runs nothing** (no console). So `update-relaunch.ts` writes a
  script beside the download, `cmd /c start` runs it, and it shows an
  *Installing* window, runs the installer silently, and starts the app
  again with its own switches. Its transcript, `install-update.log`, sits
  beside it. **Administrator rights are asked when the app's folder is not
  writable**, probed by writing a file (`folderNeedsElevation`), never by
  the path: the installer lets the user pick both the folder and "for all
  users", and Node's `access(W_OK)` reads only the read-only attribute.
  The installer finds the folder itself, from the registry's
  `InstallLocation`; a custom folder was measured updating in place.
- **An update installs only if its `latest.yml` is signed with the release
  key** (`update-signature.ts`, Ed25519): checked before the download, and
  the downloaded file held to the SHA-512 it signed. electron-updater's own
  check is the hash from the same release, which an attacker who swaps the
  installer swaps too. **Never change `UPDATE_PUBLIC_KEY`** except in a
  release signed with the old key: every installed copy would refuse
  every update after it. The private key is the user's alone
  (`~/.sprintticker-keys/update-signing.pem` and the `UPDATE_SIGNING_KEY`
  secret); never print it, read it into a log, or commit it.
  `sign-update.js` reads the public key from that one source line, and
  `verify:packed` fails an unsigned build.
- **`--update-feed=<url>` is the test feed**, loopback `http://` only. An
  end-to-end test needs a packed build under another `appId` and
  `productName`, launched through `explorer.exe` (the agent's shell is in
  an MSIX container) with `MOCK_HARDWARE=true` and its own
  `--local-api-port`, or the relaunch collides with the user's app on
  39123. Sign the test feed's `latest.yml` with `sign-update.js sign`.

**Git LFS is mandatory.** `Animations/` and `packages/desktop-app/build/icon.png`
are LFS objects. Cloning without LFS leaves them as ~130-byte pointer files, and
`package:win` will happily build an installer with a broken icon and no
animations.

## 3. Process boundaries

`contextIsolation: true`, `nodeIntegration: false`. The renderer reaches the
main process only through the contextBridge preload.

- **The renderer must never import from `src/main/**` or from `electron`.** Both
  are ESLint errors. Doing so pulls `electron`, `fs` and better-sqlite3 into the
  browser bundle where they cannot work.
- **Main must never import from `src/renderer/**`.** Also an ESLint error.
- Anything genuinely shared goes in `src/shared/`, which must stay free of
  runtime dependencies on either side.
- **The renderer names things; main decides what to open.** A task page is
  opened by task id (`tasks:open-page`): main builds the URL from the
  provider's configured site and opens it only if it is http(s) there
  (`isOpenableTaskPage`). `shell.openExternal` launches any protocol
  handler it is handed, and a key or id is synced data.
- `src/preload/electron-api.d.ts` declares the `window.electronAPI` global. The
  `: IElectronAPI` annotation on the bridge object is load-bearing — it is what
  turns preload/renderer drift into a compile error.

**The animation studio imports from `desktop-app/src/shared/` and nowhere else
in the app.** It reads the app's fonts and `isValidDeviceHost` in place rather
than copying them; main or the renderer would drag Electron, better-sqlite3 or
React into a tool that was split out to stay clear of them. An ESLint error, as
above. Two more things about it that cost time to find:

- **Its server code is loaded by the dev server, never imported by
  `vite.config.ts`.** The config uses `ssrLoadModule('/server/api.ts')`. Import
  it directly and every start prints a wall of warnings: Vite's coming native
  config loader cannot load extensionless TypeScript imports from across the
  workspace. For the same reason the studio imports the app's fonts by relative
  path rather than through an alias.
- **Before making or judging an animation, read
  `packages/anim-studio/STYLE-GUIDE.md`.** It is what the official animations
  measurably do. Only the icon moves, and it moves smoothly. Every action rests
  afterwards, and a loop ends on its first frame. Our art is drawn from
  scratch: the originals are CC-BY-SA, so a traced copy would carry that
  licence.
- **Its device calls go through `scripts/lib/busybar-device.js`**, shared with
  the probe. It is typed on the studio side by `DeviceModule` in
  `server/export.ts`, since `scripts/` is untyped JavaScript; change the two
  together.
- **`seq2anim.py` and `seq2anim_v1.py` are GPL-2.0-or-later, and must stay
  separate processes.** `scripts/busybar-anim-toolchain/` holds the firmware's
  compilers, one per `.anim` format (§4), and is the one part of the
  repository that is not MIT. The studio, the probe and `build-anims.js` call
  them with `execFile`, which keeps the GPL at arm's length. Porting one to
  TypeScript, importing it, or copying the firmware's own TS port would bring
  our code under the GPL. If you change a script, add the change and its date
  to its header: GPL-2.0 requires a modified file to say so.

**The Stream Deck plugin reaches the app over a WebSocket, and a key does
what a click or a press already does.** `DeckActionService` holds no rule of
its own, and must not grow one: ending a session is `completeSession`, shared
with the window's IPC; a prompt is answered through
`InputDecoder.answerQuestion` -- by meaning, never by naming a bar key,
whose meaning moved once (P14b) -- so the wrap-up's two presses and the
stand-up's switch stay in one place; the picker is the tray's (the picker window, P7b). A key with its own copy of a rule
is the duplicated-constant hazard below, with a session at stake. Four more
things about it:
- **`Origin` is the whole defence of the socket.** A browser opens a
  cross-origin WebSocket with no CORS check, so the content-type rule that
  stops a web page's POST does not exist for an upgrade. `WebhookServer`
  refuses any handshake carrying an `Origin` before a handler sees it.
- **The protocol is `shared/deck-protocol.ts`, and nothing else.** The plugin
  is built apart from the app and imports that file alone; a message shape
  kept in two places would drift with nothing failing.
  **The plugin names its protocol in the URL** (`?protocol=2`, P13a), and
  the app speaks that one to that socket: plugin 0.5 names none and refuses
  any hello but 1, so a socket without it gets protocol 1's state
  (`deckStateForProtocol`) and 1's rules. Raising `DECK_PROTOCOL_VERSION`
  means a conversion there for the version before, or every deck of a user
  who updates the app first goes grey.
- **Close the decks before the HTTP server.** An upgraded socket still counts
  as one of the server's connections, so `stop()` would wait on a deck that
  never hangs up.
- **A window opened for the deck must be raised past Windows' foreground
  lock.** The press reaches Stream Deck, not this app, and Windows refuses
  the foreground to a process the user is not using: `focus()` only flashes
  the taskbar while `isFocused()` answers true, so the picker opened behind
  the app in front (Stream Deck Mobile, 2026-10-22). `setAlwaysOnTop` and
  `minimize()` + `restore()` fail the same way; `ForegroundRaiser`
  (`AttachThreadInput` from PowerShell, ~0.8 s then, ~3 s by 2026-11-16) works --
  given time: a 5 s timeout killed slow starts and left the window behind. Measuring it needs
  another app in front that the *user* chose: a process this shell starts
  while the agent's own window has the foreground inherits the right to it,
  and every method then passes. The picker window is raised the same way
  when the deck opens it (`PickerWindowManager.open(mode, { raise: true })`);
  a click on the tray or the mini timer needs no raise, and gets none --
  each raise is a PowerShell process.

**The plugin itself, `packages/streamdeck-plugin`, runs inside Elgato's
app, so nothing here sees it on a deck**, and replayed events passing say
nothing about it: the Unity plugin, removed on 2026-11-09, went unseen by
any editor for weeks while every test passed.
What a key shows and does is two pure functions (`faces.ts`), tested for
every kind and state; `package.test.ts` holds the manifest to the code and
to what the build writes; `pnpm deck:validate` runs Elgato's validator in
CI. Six things about it cost time to find:
- **`imgs/` and `bin/` are build output**, never edited and never tracked.
  The keys' default images are the faces the plugin draws, rendered at
  build time by `src/assets/write-assets.ts`, so the two cannot drift; the
  manifest's plugin icon must be PNG, which `png.ts` writes with
  `node:zlib` rather than adding an image library. The build empties
  `imgs/` first: an image of a removed action would otherwise ship.
- **A pack installs only over an older version.** Stream Deck answers one
  with the installed `Version` "already installed" and keeps running the old
  code, with nothing else saying so (2026-10-22). Raise the version -- the
  manifest's and `package.json`'s, held equal by `package.test.ts` --
  before handing over a pack to try, or use `streamdeck link` while working.
  The version is the plugin's own, never the app's (the user's choice,
  2026-10-22), so no tag raises it: `build-windows.yml` unzips the previous
  release's pack and the new one and refuses the tag when they differ at
  the same version (`scripts/check-deck-release.js`). Pack against pack:
  `streamdeck pack` leaves out `plugin.js.map`, so the built folder never
  matches. A dependency that changes the bundle counts as a change.
- **`bin/package.json` says `"type": "module"`, and is generated too.**
  The bundle is ESM, and without it Stream Deck's Node reads `plugin.js` as
  CommonJS and fails on the first `import`.
- **A key image goes to the SDK as base64 with its type**
  (`svgDataUrl`). It also takes a bare SVG string, but every face carries
  `#` in its colours, which a URL reading of the image takes for a fragment.
  **And `setImage` never animates**: an animated GIF or WebP, or SVG with
  SMIL or CSS animation, shows its first frame (Stream Deck Mobile,
  2026-10-22). Only a manifest state image plays as a GIF, and only on the
  device. A face that moves is the plugin sending frames, which worked at
  about 13 fps: `DeckController.play`, whose frames hold off the state's
  redraws of that key until they end -- so anything that must show at once
  on a playing key, as a question arming it does, stops the one-shot
  first. The Session key's moving icon is frames too, read by the app from
  `Animations/` and sent once as poses: **those frames are opaque black
  around the icon**, an unlit LED on the bar and a dark square on a key, so
  `framePixels` reads pure black as nothing.
- **An answer never depends on how long a key is held** -- the user's
  rule, 2026-10-22. A question (DONE?, DISCARD?) is asked on the same
  key and answered by pressing it again within `CONFIRM_WINDOW_MS`; yes and
  no are separate keys. The one long press is Session's, which opens the
  picker (`hasLongPress`), also the user's choice; that key acts when it
  comes up, every other as it goes down. **DONE always takes two presses**
  (S29, P13): it changes the ticket, and A is also BACK, so a habit learned
  on one must never do the other. The app refuses Done and Discard without
  `confirmed`, so the plugin cannot skip the second press -- in protocol 1
  only where the task left the list, as plugin 0.5 expects -- and a key the
  app asks for anyway arms from that refusal (`needs-confirmation`).
- **A shipped profile is exported, never generated** (P13c): the
  `.streamDeckProfile` format is Stream Deck's own. It lives in the plugin
  folder's `profiles/`, is listed in the manifest's `Profiles` with
  `DontAutoSwitchWhenInstalled`, and `package.test.ts` unzips it to check
  every key is an action the plugin declares and none a hidden one -- an
  action removed would otherwise install as a dead tile.
- **An answer key is the key it stands in for, and an action is hidden,
  never removed.** The layout is the user's (2026-11-09): Session,
  Interrupt, and Answer A/B/C showing whichever answers apply, with one
  meaning per position since 0.6.0 (S29): A says yes (Done, Back, the
  prompt's yes, End stand-up), B stops or waits (Stop, the prompt's no), C
  throws away (Discard), and a key with nothing of its kind is blank --
  never another meaning. `answerKind` is that table, and the face and the
  press are then the stood-for key's own, so no rule is copied. A press within
  `ANSWER_SETTLE_MS` of a change only flashes the key, or the stand-up
  arriving under a finger on DONE joins it. The five fixed actions they replace stay in
  the manifest with `VisibleInActionsList: false`: deleting one turns
  every key a user placed with it into a dead tile.

**An AI agent reaches the app through `/api/v1/agent/`, and its client
holds no rule** (AGENT-INTERFACE.md). The command-line tool and the MCP
server import `shared/agent-protocol.ts` alone and print the `text` the app
wrote: which day "yesterday" is, the totals and a state's words are
`AgentService`'s, from the window's own functions. Four things about it:
- **Never from the database file**, even when the app is closed: an agent's
  shell may see another copy of it (§7), and opening it migrates it.
- **Off until the user turns it on, and behind a token** -- after the
  screening every POST gets, a `Host` naming loopback and this port (DNS
  rebinding), then `Authorization: Bearer`, compared in constant time.
  Never put the token in a URL, a log or a file the agent reads: its
  configuration's `SPRINTTICKER_TOKEN`.
- **A command is a reader until it is a write the window already makes.**
  A read goes through the readers the window's channels use; a write, the
  same commands a click, a bar press or a deck key reach.
- **What a click does and what a command does is one function**,
  `IPCHandlerRegistry.agentDesk`: it does the work and tells the window. A
  new action goes there, never into `AgentService`. **What the window only
  warns about, the agent is refused** until `confirmed` -- a closed week, an
  overlap -- since the user sees no note beside a command. An entry is named
  by the random part of its id (`codeOf`), never by its place or its time.
- **With several tasks open, a command without `task` changes nothing** and
  lists them; never fall back to the main one. Two traps: a named task is
  resumed by its session id, since the engine's plain resume also brings
  back what a break holds; and a new field of an answer must not reuse a
  name -- a day already has `tasks`, so the open ones are `openTasks`.

A duplicated constant is a bug waiting to happen here, not a style question:
main and the renderer have shipped contradictory copies of the notification
defaults and the priority rules, and which one won depended on process start
order. Both now live in `src/shared/`.

**Words and the provider's name are constants of the same kind.** A view,
a service, the bar or the deck never spells a verb, a state or a
provider's name itself: they come from `shared/words.ts` and
`shared/provider-names.ts` (`providerDisplayName`), and the deck's from
`DECK_WORDS` in `deck-protocol.ts`. The window said Discard where the bar
said DROP, and "Jira or OpenProject" to a user who has one of them. A bar
word is measured against its field in its font by `words.test.ts`, so a
word that stops fitting fails there, not on the bar. What the provider can
do is `provider:get-capabilities`; a control it lacks is hidden, never
greyed.

## 4. The BUSY Bar hardware contract

Violating these does not produce a helpful error. Some of them reboot the
device.

- **Colours are `#RRGGBBAA` — exactly 8 hex digits.** Anything else makes the
  *entire* draw call 400, so one bad element takes down the whole frame.
- **Text is printable ASCII only (`0x20`–`0x7E`).** Smart quotes and emoji
  corrupt the display. Use `sanitizeAsciiText`.
- **A solid fill takes exactly one colour; a gradient takes exactly two.**
  Supplying the wrong count **reboots the device**. `formatHardwarePayload`
  normalises this — do not bypass it.
- **The field is `application_name`, not `app_id`.** The latter is a legacy name
  the firmware ignores.
- **Asset filenames must match `^[a-zA-Z0-9._-]+$`** — no paths, no spaces.
  Firmware 1.2.3 does accept a subdirectory in the name and creates it, but the
  strict rule stays: it is valid on every firmware, and nothing here needs a
  subdirectory. Relaxing it would buy nothing and cost compatibility with a bar
  the user has not updated.
- **Draw priority must be ≥ 95** for the app to hold the display.
- **Status codes carry meaning.** `409` is a priority conflict (something else
  owns the display — not a failure), `413` is a payload too large (permanent;
  retrying sends the same bytes), `503` means retry. See
  `classifyDeviceResponse`.
- **RTC timestamps need a UTC offset, not `Z`.** The device applies no
  conversion, so `toISOString()` leaves the bar showing UTC.
- **The device's clock is not this machine's clock.** A real bar measured
  **19 seconds behind** its host. That is invisible today because the app
  renders every time value itself and uploads pixels — but anything that hands
  the device a timestamp and lets *it* do the arithmetic (`CountdownElement` is
  the one that matters) shows a time wrong by the skew, with nothing anywhere
  reporting it. Read `GET /api/time`, take the offset, and apply it; re-read it
  periodically, because drift is what produced the 19 seconds -- the same bar
  read **29.7 seconds** behind three weeks later (2026-09-29), and 9.5 s on 1.3.1 (2026-11-13).
- **`GET /api/screen?display=0` does not return what it says it does.** It
  answers `Content-Type: image/bmp`, and `streaming.yaml` types the body as
  base64 — but on 1.2.3 what arrives is base64-encoded **raw** pixels with no
  BMP header: 4608 characters decoding to 3456 bytes, which is 72 × 16 × 3. The
  channel order is **BGR** (a pure red block reads back `0000ff`) and rows are
  **top-down**, the opposite of BMP's default. Both were measured by drawing a
  known block, because either mistake still yields a plausible-looking image —
  just with the colours swapped or the picture upside down. `decodeFrame` in
  `scripts/busybar-probe.js` handles it and keeps a real BMP path in front for
  the day the endpoint matches its own content type.

**The bar answers on `10.0.4.20` over USB and needs no token there — but that
is a default, not a constant, and the app must never hardcode it.** This file
used to say the opposite, and an audit finding asking for a configurable
address was withdrawn on the strength of it. Both were wrong, for two reasons
that only showed up in use:

- Over Wi-Fi the bar takes a DHCP lease and is somewhere else entirely.
- Windows' inbox CDC-NCM driver can refuse to start the interface — a real
  failure, reproduced on 25H2 with an Intel 700-series xHCI, where the device
  enumerates cleanly and the network child fails with Code 10 /
  `STATUS_DEVICE_HARDWARE_ERROR`. Ten targeted fixes changed nothing, and
  neither did an in-place repair upgrade of Windows — it completed, rebuilt the
  driver store, re-selected the same `usbncm.inf`, and the interface still came
  up Code 10, so do not suggest it again as though it were untried. The working
  recovery is to pass the device through to another network stack and proxy it
  back on a *different* address. A bar reachable only at `10.0.4.21` is still a
  bar.

So the address and token live in `DeviceConfigDTO`, seeded from
`DEFAULT_USB_IP` and `DEFAULT_DEVICE_CONFIG` in `shared/device-constants.ts`.
Read the configured value; never the constant.

Three things that go with it:

- **Validate any host before it reaches a URL.** `isValidDeviceHost` is an
  allow-list of `[A-Za-z0-9.-]`, not a list of forbidden characters — a
  blocklist has to enumerate `/`, `\`, `@`, `:`, `?` and `#` inside a character
  class where several need escaping, and one that goes missing lets a typed
  string silently retarget every device request at another origin. That is not
  hypothetical: the first version of this check lost its backslash to a shell
  heredoc and nothing failed.
- **The token is a secret, and the StateStream URL carries it as a query
  parameter.** Console output is captured verbatim into the diagnostics bundle
  users attach to bug reports, so anything logging that URL must go through
  `redactTokenInUrl`.
- **Changing the address re-dials in place, so socket teardown races.**
  `close()` does not fire `onclose` synchronously; without the `wsGeneration`
  guard a superseded socket's close handler nulls the *live* `wsClient` and
  orphans it, still open against the previous address with nothing able to
  close it. Every socket handler compares its captured generation before acting.

`connectionType` in `DeviceStatusDTO` is derived as "not the default USB
address", which is all the driver can know — HTTP over USB Ethernet and HTTP
over Wi-Fi are indistinguishable from there. A proxied bar therefore reports
`wifi` while physically on USB. The address shown beside it is the true part.

**Check the contract against a real bar after a firmware release**, with
`pnpm probe:busybar`. It reports the firmware version, verifies the calls this
app depends on, and says which newer fields the device accepts. It draws only
under its own `application_name`, sends no `rectangle` elements — a wrong colour
count there reboots the device, and no probe is worth that — and removes what it
drew. Close the app first, or its priority-95 claim turns into 409s that mean
only that the app owns the display. Last run: **firmware 1.3.1, all checks
passing**, the animation check on a `bicycle1` file (2026-11-04, and again for the 2.0 candidate on 2026-11-13). **`--compositing` still removes animations by id**,
the operation that hangs the bar now and then (below): run it knowing that,
and expect to restart the bar. The teardown soak takes the flags that
measured it -- `--rounds <n>`, `--icon <name>`, `--reupload`,
`--close-with-anim`, `--park` and `--swap-in-place` -- and each is a
deliberate risk of a hang too: ask before running one, one at a time.

**The `.anim` format is the firmware's, and the wrong one fails silently.**
The file starts with a signature, and the loader accepts exactly one:
firmware 1.2 reads `bicycle0`, 1.3 reads `bicycle1` (interframe compression,
about four times smaller). A file in the other format is *not refused*: the
upload and the draw both answer 200, and the panel shows the firmware's 9×9
load-error icon where the animation should be -- so the static icon and the
streamed frames that stand in for a refused file never take over. Read from
the firmware's source and its own `test_api_display_draw.py` on 2026-11-04;
and seen on a bar running 1.3.1 the same day: `pnpm probe:busybar` draws the
gear in the other format on every run ("Animation in another format"), and
the panel read back a 9x9 still at (0,0). Four things follow:
- **Every animation ships in every format**: `<name>.anim` (`bicycle0`) and
  `<name>.v1.anim` (`bicycle1`), each compiled by that firmware's own
  compiler (`node scripts/build-anims.js`, or the studio's export).
  `animation-assets.test.ts` checks both exist and carry their signature.
  The name on the device is `<name>.anim` either way.
- **The driver chooses, from the version the bar reported**
  (`getAnimationFormat`, `shared/anim-format.ts`), and its upload guard
  refuses an `.anim` in another format without a request. A version it
  cannot read, or none, means no `.anim` at all -- never the driver's own
  placeholder version, `1.4.2`, which would read as 1.3.
- **A failed ping forgets the format until the next ping reads it**, since
  the outage may be an update; a single unanswered request does not. **A
  changed version means the bar rebooted** (`DisplayLedger.noteRebooted`):
  without that the ledger, keeping old elements as maybe-playing to avoid a
  508, skipped the upload of the new format's file and drew the old one still
  stored under the same name. Found by the simulator before any bar ran 1.3.
- **The rule lives twice**, as `shared/anim-format.ts` for the app and the
  studio and `scripts/lib/anim-formats.js` for the untyped tools;
  `anim-format.test.ts` holds them equal. A firmware that moves the signature
  again needs a third compiler, a third entry in both, and the files
  compiled again -- diff the firmware's `scripts/seq2anim.py` between tags.

It also reads the panel back and writes every frame out as a PNG (`--out <dir>`,
default a temp directory), because the questions worth asking of a *display* are
about layout and a status code cannot answer those. That is how the countdown
element was measured at 17×5px and how `z_index` was shown to genuinely reorder
overlapping elements rather than merely being accepted on a draw. When you add a
check here, prefer one that looks at pixels over one that reads a status code.

The animation check is the clearest case of why. It uploads the **largest real
`.anim` in `Animations/`** — the app's own file, at ~0.3–0.6 MB, not a token —
draws it, and captures the panel twice 700 ms apart. Three outcomes that a
status code cannot tell apart are then distinguishable: the device refused the
file, the device accepted it and drew nothing, and the device is genuinely
animating it. That third one is only provable by two frames differing. The
probe talks to `BUSYBAR_IP` if it is set, so a proxied bar is
`BUSYBAR_IP=10.0.4.21 pnpm probe:busybar`.

- **A draw merges by element id; it does not replace the element set. And
  `px_matrix_img` composites above `hardware_anim` in either order.** These two
  together cost a fortnight. `sendPixelFrame` draws the front matrix as an
  element called `px_matrix_img`, opaque across the whole 72×16 panel. Every
  animated mode in `DisplayRenderer` clears the canvas, hands the front display
  to `AnimationPlayer`, and then transmits that blank canvas — so a full-panel
  **black** image lands on top of the animation and stays there. The upload
  returns 200, the draw returns 200, the log says the device is playing the
  file, and the bar is black. Drawing the animation afterwards does not help;
  only removing the image does, which is why `startHardwareAnimation` removes
  `px_matrix_img` once the scene is down and `transmitFrame` skips the
  hardware send while `isHardwareAnimationActive()`. Measured on firmware 1.2.3
  by replaying both draws against a real bar and reading the panel back. It
  used to call `clearDisplay` for this, which is the next trap.
- **`z_index` decides that stacking, and PNG alpha is respected.** "Either
  order" above is *draw* order. Given `z_index`, an animation element does
  draw above a full-panel opaque image, and below it when the numbers are
  swapped. A transparent pixel in an image shows the animation beneath it. So
  an animated 16×16 icon can play at x=0 beside a text image at x=17, or under
  a full-panel image with a transparent hole, at no HTTP cost per frame.
  Replacing only the text image, which is a merge by id, leaves the icon
  playing. All measured on firmware 1.2.3 with `pnpm probe:busybar
  --compositing` (2026-09-29), which reads the panel back twice for every case.
  That check draws at priority 100 with element timeouts, so it runs with the
  app open.
- **Animated icons use exactly that layering, and three things about it are
  traps.** `px_matrix_img` is drawn at `z_index` 1 with the icon's *static*
  pixels in it; `IconAnimator` draws `icon_anim`, the 16×16 `.anim`, at
  `z_index` 2 over them (`FRONT_LAYER_Z`). Measured on firmware 1.2.4: the icon
  stays on top through any number of frame redraws, and drawing another icon
  under the same id swaps it in place -- 200 swaps in a row (`pnpm
  probe:busybar --teardown-soak --swap-in-place`, 2026-10-07). It is never
  removed by id; see the next rule.
  - **Draw the icon with `drawOverlay`, never `sendDisplayPayload`.** The
    latter bumps `displayVersion`, so a frame whose upload is still in flight
    abandons its draw as `superseded` -- and the icon lands over the
    *previous* screen's text.
  - **Removing an element that is not there answers 400**, not 404, which the
    driver reports as `rejected`. A clear for the idle clock, or another
    application taking the panel, leaves the icon's removal finding nothing.
    Read a 400 on a removal as "already gone" (`isElementAbsent`), or every
    render retries it -- but only a 400: a 500 says nothing about the element.
  - **A removal naming several ids is all or nothing.** The firmware checks
    every id before removing any (`canvas_element_destroy_multi`), so one
    missing id answers 400 and removes *none* of the others. Remove one id per
    request wherever one may already be gone.
  - **The idle clock leaves the icon to its clear** (`leaveToClear`), which
    closes the screen and takes the icon with it at no cost -- and only a
    clear that went through (`'cleared'`) says the icon is gone. One
    overtaken by a newer screen leaves it playing: lunch stopping a task
    drew the sandwich during the clear, and the stopwatch played over it
    for the whole break (real bar, 2026-10-16). Likewise a reset makes the
    icon *unknown*, never "none": a removal that failed while the bar was
    away left it playing when it came back (stress seed 1026). Unknown, the
    next `show(null)` parks it, and the ledger sends nothing when the panel
    is known to hold no icon.
  - **Keep the static icon in the frame.** It is the fallback: when the device
    refuses the `.anim`, or a 409 holds the draw off, the bar shows the icon
    still rather than a hole. The emulator follows the same rule and stops
    animating an icon the device refused.
  - **The animation's first frame must be that static icon, exactly**, or the
    bar jumps when the device takes over. Quantising colours to fit the
    palette broke this for most icons while every document said "pixel for
    pixel"; `animation-assets.test.ts` now compares them. Change the bitmap
    and the scene together.
- **Never remove a playing animation by id: put it to rest.** On firmware
  1.2.4 a `DELETE /api/display/draw` naming an animation that is playing
  hangs the bar now and then -- the HTTP API stops answering and the panel
  freezes on the animation, until someone restarts it. Measured on
  2026-10-07, without the app: the probe froze it on the 30th removal of the
  gear icon and, with the icon uploaded again each round, on the 59th; the
  app froze it after about 13 and 36. The 1.2 KB pause icon survived 100. No
  warning comes first -- uploads stayed flat at ~23 ms right up to it,
  unlike the 09-30 hangs below -- and ten rounds, the soak that once called
  this safe, pass by luck. So `removeDisplayElements` never sends an
  animation's id: it draws the empty animation (`blank-animation.ts`, one
  transparent 16×16 frame, about 80 bytes, compiled by both compilers from
  `Animations/blank_16x16/`, sent in the bar's format) under the same id and
  layer, which is the swap in place measured safe. The element stays listed,
  showing nothing, until the screen closes. The simulator reports any removal
  of an animation by id as `animation-removed-by-id`. **Firmware 1.3.1 does
  not change this**: its `canvas.c`, where removals and screen closes live,
  is identical to 1.2.4's (compared 2026-11-04), and nothing in its log
  mentions either. Keep every workaround until a release says otherwise.
  - **"At rest" must be certain.** After a park whose draw got no answer the
    element may still be playing what it played before, so the next removal
    parks it again rather than skipping it.
- **Never empty the panel to change screens: emptying it closes the device's
  screen, and that can hang the bar.** When the application's element set
  becomes empty -- a full `DELETE /api/display/draw`, or removing the last
  element by id -- firmware 1.2.4 closes its screen (`canvas_screen_close`)
  and reopens it on the next draw. Measured on 2026-09-30 with ten-round
  loops: closing it while an image and an animation share it hung the bar on
  round 3 and round 4 of two runs; removing the animation by id and closing
  *immediately* hung it on round 6 -- which the rule above now reads as the
  removal, not the close. Uploads slowing from ~50 ms to 300-600 ms came
  first every time; then nothing answered, and the bar sometimes rebooted
  itself about 45 s later. An animation alone closed safely ten times then,
  and 100 times in a row on 2026-10-07 (`--teardown-soak --close-with-anim`),
  and so did every loop that never emptied the panel. The app follows the
  second rule everywhere it changes screens:
  - **Scenes go in under the frame and come out under the next one** (make
    before break). `AnimationPlayer` draws `hardware_anim` at
    `FRONT_LAYER_Z.SCENE` (0), below the frame, then removes `px_matrix_img`
    to reveal it. When it ends, the renderer's next frame lands at z 1 over
    the still-playing scene, and only after that frame is `sent` does
    `retireScene` put the scene to rest -- and not even then if the driver
    believes nothing else is on the panel. The next scene is drawn over the
    resting one, under the same id. Scene draws and retirements share that
    id, so they run under a lock: a late retirement would blank the scene
    just drawn, with the frame already gone.
  - **The one deliberate close is `clearDisplay`** -- the idle clock and quit,
    which have to hand the display back. It removes the *images* beside any
    animation, one id per request, waits `ANIMATION_TEARDOWN_SETTLE_MS`
    (500 ms) after the last removal, and closes the screen on the animations
    alone, which it never removes. That is the release `pnpm probe:busybar
    --teardown-soak --park` ran 100 times in a row on firmware 1.2.4
    (2026-10-07), and again on 1.3.1 with its `bicycle1` files, uploads flat
    at 20-60 ms throughout (2026-11-04); it costs about half a second of black between the frame
    leaving and the firmware's clock. A close with no wait after a removal
    has not been measured, so do not shorten the wait without re-running
    that soak -- deliberately, alone. On a panel the driver cannot vouch for
    (the first clear after start, or after an outage) it removes the frame
    whatever it lists, in case a previous run left one beside an icon. A
    draw that lands during the clear makes it `superseded`, and stops its
    removals too, instead of wiping the screen that replaced the one being
    released.
  - **Clears run one at a time.** Three clears one Unity compile end sent in
    the same millisecond hung the bar twice on 2026-10-05: the second found
    the animation the first had removed and closed at once. `clearDisplay`
    queues behind the clear in progress, and one that finds the panel known
    to be empty sends nothing. "Known" means a clear emptied it: a previous
    run may have left a screen this driver never drew, so the first clear
    after start always sends.
  - **After an outage, redraw what is current; never replay.** The driver
    used to resend the frame left pending when the bar came back. On
    2026-10-07 the bar froze on BUILDING 40%, was restarted, and came back
    showing it: the clear for the build's end had failed while it was away,
    and clears are not pending frames. Now any outage -- a failed ping, or
    just a request that got no answer between two good pings -- makes the
    driver forget what the panel holds, drop the pending frame and emit
    `reconnected`, and the renderer draws the screen of whoever holds the
    display, or the user's mode. The same goes for turning no-bar mode off.
    An outage shorter than the ping interval matters: a Lunch scene whose
    upload failed in one streamed PNG frames for the whole break.
    **Forget at the loss, not at the return** (`loseTrackOfDevice`): requests
    answered after the bar came back describe the panel after the outage.
    Forgotten at the ping that saw it back, a clear answered just before was
    lost, and the redraw cleared the empty panel again -- a removal answered
    400 and a second close of a closed screen (stress seed 1670).
  - **The driver is the one guardian of these rules; callers are not.** Every
    display and asset request goes through one queue (`displayQueue`, a
    `SerialQueue`), and each carries a guard that runs at the head of it,
    after every earlier request has answered. A `DisplayLedger` records what
    the panel holds, and from it the guards: skip a removal of an element
    known to be absent, a clear of a panel known to be empty, an upload over
    the `.anim` an element is playing -- or may be playing, after a draw over
    it got no answer; put animations to rest instead of removing them; and
    make anything that could empty the panel -- a clear *or* a removal --
    wait out the settle after the last removal, whoever made it. Four
    components draw (frames, the
    animation player, the icon animator, the idle clock's clear) and none
    sees the others, so a rule kept by callers was kept by luck: the stress
    test found a clear and a scene crossing in flight and closing the screen
    on both, on the stop-a-task path. **A new request that touches the panel
    goes through `queued()`**, and records what it changed before it returns.
  - **A frame on its way is still a frame waiting.** The frame held behind
    one in flight leaves `pendingFrameArgs` for a 35 ms throttle timer, and
    a payload or clear in those 35 ms used to miss it: sent anyway, it took
    the newer `displayVersion` and covered the scene just drawn (stress seed
    1112). The timer checks the version it was scheduled under. **And its
    landing is told** (`frameSent`): its caller was answered `queued`, so
    nothing put the scene under it to rest, and the stand-up's meeting
    table played under the stand-up's session screen (stress seed 2226).
    The renderer retires the scene on that event as on a frame `sent`.
  - **An outage forgets the scene's file, not the scene.** `AnimationPlayer`
    keeps "which `.anim` the device holds" (`sceneOnDevice`, forgotten on
    `reconnected`, so the next scene uploads again) apart from "a scene may
    be on the panel" (`sceneMayBeOnPanel`, kept, so the next frame still
    puts it to rest). One flag for both left the stand-up's meeting table
    playing under the session's frame after a Wi-Fi blip (seed 2153).
  - **The run-up to a hang is recorded, not acted on.** `DisplayHealthMonitor`
    keeps the last ten upload times, the screen closes of the last hour and
    the requests the ledger skipped, in `DeviceStatusDTO.displayHealth` and so
    in every diagnostics bundle; a median above `DEVICE_LATENCY_WARNING_MS`
    (250 ms) logs one warning per episode. Doing something on that signal --
    fewer redraws, no closes -- has not been measured on a bar, and is a
    decision of its own.
  - **An upload over an `.anim` the device is playing answers 508** ("Failed to
    open file for writing"). Restarting the scene that is still on the panel
    therefore draws it from the copy the device holds instead of uploading it
    again, and uploads once more only if that draw is refused. **On firmware
    1.3.1 a few KB over a playing `.anim` reset the connection instead**
    (2026-11-17; the 80-byte empty animation still gets its 508): the
    stopwatch a previous run left playing reset every upload for four
    minutes, each read as an outage and redrawn every 3 s. An `.anim`
    upload's reset is that 508 (`refusalOf`, `isFileInUse`), never an
    outage. A 508 means the device holds the file: the icon is drawn from
    its copy, and putting an animation to rest draws the empty one anyway --
    giving up there left the interruption's bolt over Away's coffee cup,
    the scene left by the previous run resting on the empty animation the
    ledger never knew of.
  - **The probe follows the same rule.** `--compositing` keeps a transparent
    floor element under every case so removing the case never empties the
    panel, and closes once at the end, animations first. It used to clear
    between cases -- a dozen image-plus-animation closes in a row.

**The bar's inputs have one meaning each** (P14b, the user's layout,
revised after trying it): Pause is yes (pause, resume, a question's yes,
dismiss) and **Pause again stops** -- within `BAR_STOP_AGAIN_MS` of the
bar's own pause. An interruption is no exception (2026-11-16, the user's
"an interruption is just a task we did not plan"): the same presses pause
and stop it, and its Stop takes the held task up again. One Pause used to
go back, after a 2 s wait for a second, so the same press meant pause on a
task and end on an interruption. The wheel's click is Interrupt, and no on a question or a
notification; turning is the menu's (P14c). **Back does nothing**: the
user does not want it. Three things measured on the bar (2026-11-12) shape
it:
- **The bar sends no long press.** A two-second hold arrives as a press
  released late (action 2 never came), so the old "hold BACK = done" never
  fired from the device. Design nothing that needs a hold.
- **Each notch of the wheel is one event, delta ±1**, even turned fast
  (about 80-130 ms apart), never merged.
- **On the bar's own screen the firmware takes Back**: with nothing of ours
  drawn (its clock, nothing running) Back leaves the user's clock app.
  With our screen up, Back reaches us alone. Nothing may need Back when
  SprintTicker is not on the panel. **A banner over the clock is not "our
  screen up"** (firmware 1.3.1, 2026-11-16): with nothing running, Back
  during a notification left the clock app *and* took the banner with it,
  and banners sent while the bar sat outside its clock app never showed.
  So Back is unused everywhere, the user's rule, and the Bar controls
  text tells the user to leave it alone.
An answer -- Pause or the click on a question or a notification -- settles
for `BAR_ANSWER_SETTLE_MS` after the panel changes (`msSinceScreenChange`):
a Pause meant to pause must not join a stand-up that came up under it.

**The front display is a rasterised 72×16 PNG.** Every frame is an asset upload
plus a draw — two HTTP requests. Before adding anything that redraws on a timer,
check what actually changes: `transmitFrame` deduplicates by hashing the frame,
and the timer deliberately shows `HH:MM` rather than seconds for this reason.
The seconds are the tracking stopwatch's hand: an animated icon the device
plays, which costs nothing per frame and keeps its own time. Do not "sync" it
to the session by redrawing; that is the per-second traffic this avoids.

**The rear 160×80 display is the firmware's, by choice.** Left alone, firmware
1.2.4 shows there a copy of the front at twice the size under a header, and its
own clock and date when the front is empty. The user chose that over anything
the app would draw (2026-09-30), and the app sends nothing with `display:
'back'` -- a test pins it. An element drawn there *replaces* the mirror, so
anything that draws on the rear is a product decision first. Measured with
`pnpm probe:busybar --rear`, for whoever revisits it:
- **An image draws on the rear**, so the app could rasterise it in its own
  fonts as it does the front. The firmware's text fonts are small there --
  capitals 4 to 10px tall -- which is what the user noticed first.
- **A status column is always drawn over it at x 148-159** (volume, Wi-Fi,
  USB, battery). An application owns 148×80, not 160×80.
- **Colour becomes luminance, 16 greys.** The readback is 4-bit grey, 6400
  bytes, high nibble first: pure red reads 68, green 153, blue 17. The greys
  are distinct on the physical panel.

**Both text rows are proportional, so neither has a character capacity.** Row 0
is set in Sprint 5, row 1 in the condensed Sprint Small. Both are our own fonts,
drawn as ASCII art in `packages/desktop-app/fonts/*.glyphs`. The generator
`tools/glyphs-to-ts.js` compiles them into `shared/fonts/sprint-*.ts`.
- **Edit the sheet, never the generated file**, then run `pnpm fonts:build`.
  `fonts:check` fails CI when the two disagree.
- **The generator refuses a sheet** that is missing a printable ASCII character,
  that draws two characters identically, or that leaves a blank edge column.
  Those rules are the fixes for what the previous row-1 font got wrong: 55
  missing characters that drew as `?`, and `g` identical to `q`.

The running timer is set in a third font, **Sprint Bold 7** (`TIMER_FONT`):
7px, 2px strokes, capitals, digits and some punctuation, **no lowercase**, so
draw nothing in it but a time. It is also the studio's two-line title face.
Its sheet lives in the app's `fonts/` because the app cannot import from the
studio; the studio reads the generated file from `shared/fonts/`, as it does
the row fonts. Bold 9 is the studio's alone and stays there.

`i` advances 2px and `M` advances 6, so anything asking "does this fit" must call
`measureText` / `fitToWidth` in `shared/proportional-text.ts`, **with the font
the text will be drawn in**. The font is a required argument for that reason.
The composer and `PixelCanvas` both take it from `ROW0_FONT` / `ROW1_FONT` in
`shared/fonts/pixel-font.ts`. A one-character disagreement between them
truncates every row twice, and the second cut lands mid-word with no marker.

Constraints a new glyph must keep:
- Digits share one width, in all three fonts, so a running timer does not
  shift.
- Row 1's capitals stay within the ascent: the paused screen draws DONE,
  STOP, DISCARD and INTERRUPT inside 7px highlight bars.
- Row 0's descenders end above y=8, where row 1 starts.

The tests pin all three. `pnpm probe:busybar --font-sheet` shows every glyph on
a real bar, because legibility on the LEDs is not something a unit test can
judge.

## 5. Priority and notifications

The priority engine decides what the display shows. Two rules matter for anyone
changing it:

- **Never hardcode a ranking.** Which events outrank which is the user's
  configuration in the priority panel. In the shipped ordering Lunch and Away sit
  above both notification classes, so notifications correctly do not interrupt a
  break — that is the panel working, not a bug to fix.
- **One event produces exactly one `evaluateRequest`.** Evaluating twice takes
  the display lock twice under different names, and the release then never
  matches the lock actually held. This has already shipped once.
- **And its end produces exactly one render, the engine's.**
  `releaseActiveLock` hands the display back to the user's mode itself
  (`setContextMode`) when it frees the lock it names, and does nothing when
  that lock is not the one held. So a service ending its screen releases and
  stops there: rendering the idle or session screen after the release draws
  twice, and idle, twice is two clears of the device's screen at once (§4).
  The Unity integration (removed 2026-11-09) did exactly that on every
  compile, Play Mode exit and exception end, which also wiped any banner
  that had taken the display in the meantime. It is what hung the bar on 2026-10-05.
- **Who gets the display back is the engine's decision, in one order.**
  Freeing a lock replays a queued alert first; then resumes the most
  important screen a preemption set aside (`_suspended`, redrawn through
  `DisplayRenderer.resumeScreen`); then offers the display to the background
  states (`addBackgroundScreen`); and only then hands it to the mode. Each
  step exists because its absence shipped, with the Unity screens since
  removed: a build under a banner came back as the idle clock with the build
  still running; a compile refused under a banner never drew at all. Releasing a lock that is not held removes it
  from the set-aside list -- that screen ended while covered.
  A screen set aside comes back only in a mode whose rule displays it
  (`displaysNow`): the stand-up prompt, covered by Away, came back in a
  Lunch begun meanwhile and played the meeting table over the break.
  **One exception, by the user's own scores:** a background state ranked
  above everything queued or set aside is offered first, and background
  states are offered highest first, never in the order they registered.
  For a state ranked below the alerts nothing changes; the bar's picker
  (97) is not one, and lost the display to a banner queued under Away.
- **The bar's open picker is a state, not an alert.** It is never queued (each press
  redraws it), so under Away it was refused and then forgotten: open,
  invisible, still taking presses, while Away's end handed the display to
  the clock or Lunch. `InputDecoder` registered it as a background
  screen that redrew itself while open; Desk registers the same. The
  picker went in P14b; the wheel's menu (P14c) is the same kind of state
  and is registered the same way, and so is NOTHING TIMING (P14e, from
  main): asked until answered, never queued -- a queued copy replays after
  the answer -- and let go of only through the reminder's listener.
- **A queued alert comes back only in a mode that shows it**, like a screen
  set aside (`displaysNow`, in `drainQueue` too). A stand-up prompt refused
  under Away was queued; unlocking into Lunch offered the display to the
  bar's menu, and closing the menu replayed the prompt -- the meeting table
  over the break (stress seed 1025).
- **Modes and the tracker are not claims to restore.** The idle clock is the
  user's mode: the idle branch of `renderActiveSession` leaves alone any
  holder but the tracker, and drops the tracker's lock with the session
  (`handBack: false`, since it is itself what handing back draws). Lunch and
  Away are never queued (`queueOnPreempt: false`): a Lunch refused during
  Away replayed when Away ended, holding a Lunch lock back in WORK. A screen
  granted over a lock's looping scene -- Lunch's, Away's, the stand-up
  prompt's meeting table (`LOCK_SCENES`) -- stops it (`endModeSceneFor`), or
  the frame waits behind the scene for good: the picker opened over the
  prompt took presses and never reached the panel. The other way round,
  `setContextMode('WORK')` leaves alone the scene of the lock that holds the
  display: it runs after the release that just gave the display back to it.
- **A one-shot scene ends on the holder's screen**, through
  `grantedScreens`, not on the session: DONE! during Unity's Play Mode
  used to end on the idle clock with Play Mode still holding the lock.
- **A screen that redraws on every press is never queued.** The bar's
  picker (`menuPriority`) had no rule, sat at the default 50 under Lunch, and
  START during lunch opened it invisibly. It has a rule now, above Lunch, and
  passes `queueOnPreempt: false`: a copy queued under Away replayed after the
  user had closed it, holding the display for nothing.
- **A prompt never takes the focus** (redesign P8c). The stand-up, the
  wrap-up, "Back at your desk?" and a session left running used to
  `show()` + `focus()` the dashboard, which came up over whatever the user
  was typing into. A question now goes through a `PromptOutlet`
  (`windows/prompt-outlet.ts`): `send` to every window -- a card on Today, a
  row on the mini timer -- and `announce`, a toast only while the dashboard
  is hidden or minimised, whose click (the user's) opens it. Main keeps the
  question until it is answered (`getCeremonyPrompt`, `getResumePrompt`), so
  a window opened later still shows it. A bar press that answers a prompt
  does not raise the window either; the ones that still do are the wrap-up's
  confirm and a wheel click while timing, which ask for the app. Anything
  new that asks goes through the outlet -- never `show()` or `focus()`.
  **One exception, the user's (2026-11-12, kept 2026-11-16): the Place
  window at a Stop.** The user's Stop on an interruption (`stop-back`)
  takes the held task up again and opens the picker window in
  `place-ended` mode, raised, with the run's fragments still waiting
  (`getRunToPlace`), each named and placed on its own row; Later or Escape
  leaves them on Today. Never on Back, nor on `stopInterruption` (lunch,
  the wrap-up). It answers a press the user just made, which a stand-up
  does not.
- **During an interruption, choosing a task does nothing** (the user's
  choice, 2026-11-12). Main refuses `session:start-task` and
  `interruption:switch` with `END_THE_INTERRUPTION_FIRST`, the picker
  window refuses `start` (`refuses`), the deck answers `no-task` to
  `open-picker` and `start-recent`, and the surfaces hide Switch. Every
  path checks, not only the button: the window's picker, Ctrl+K and a
  picker left open from before all reach `pickTask`.
- **A reminder asks once per occurrence** (P8d). `ReminderService` rides
  the schedule's 30 s check (`onChecked`): nothing timing, still paused?,
  still on it?, still in the stand-up?, each after its `prompt_delays`
  minutes, in working hours only -- the stand-up's time to the wrap-up's,
  on a working day, in WORK. An occurrence is its id (the idle start, the
  pause's start, the fragment, the session): dismissing it is final for
  that one, and it goes by itself when the state it is about ends, at the
  engine's notification rather than the next tick. Its acting answers go
  through the commands every surface uses (resume, Back, Stop's
  `completeSession`), so it holds no rule of its own. Nothing timing is not
  asked while "Back to MG-12?" is; that question gets one toast more
  instead.
- **Lunch pauses; it never stops** (D1, redesign P8b). The
  running session is paused with a `paused_intervals` row of reason `lunch`
  (`away` only on rows from before 2026-11-17), and `lunch_resume` keeps the held session's id
  (`heldSessionId`, `pausedFor`). The morning is not logged at 12:30 but at
  the task's stop, where `splitWork` cuts at the break (`splitPauseMinutes`)
  -- the provider gets the same two entries, to the second. When the break
  ends, "Back at your desk?" asks about that session (Resume / I worked
  through it / Not now); nothing restarts. "I worked through it" is
  `withdrawPause`, which deletes the open pause *row* too, or the split
  would still cut there. **Resume counts from the break's end**
  (`breakEndedAtUtc`, the user's choice, 2026-11-17), stored at the first
  asking so a restart keeps it: lunch's end, or the return when a lock or
  a closed app outlasted it -- never earlier, or time away after lunch
  would be work nobody confirmed. Pause before the mode switch: the paused frame is
  what the scene covers. **Lunch's hour asks before it ends an
  interruption** (S25, P8c2): "Start lunch? It ends 'Call with Marc'" -- a
  `LUNCH` ceremony prompt, in WORK and under Away alike, and unlocking into
  lunch's hour in one goes to WORK with the question, never to LUNCH. Yes
  (`answerLunchQuestion`) ends it and its held task takes Lunch's pause
  (`relabelPause`); Not now is working through lunch for the day; Back is
  too, as any resume during lunch. The mode chip's Lunch is the user's
  choice and ends it unasked. An entry with no held session is a task to *start* again -- the
  stand-up stopped by lunch, or one stored by a version that stopped.
- **Away pauses nothing** (the user's rule, 2026-11-17: "I should be able
  to make me a coffee or go to the toilet without the task being
  paused"). A lock, a sleep or the mode chip's Away changes the mode and
  the bar, never the session: time away the same day is work, as §7 says.
  Back after `prompt_delays.timeAway` minutes (15) with the same task still
  timing, the reminders ask once "Away 23 min. Was it on MG-12?"
  (`onAwayEnded` → `ReminderService.noteAway`, kind `time-away`, in or out
  of working hours). Keeping it is the quiet answer; "Something else…" is
  `interruptionBetween`, which makes the span an ended interruption to
  place. **Never move that time without the user's answer** -- not to a
  pause, not to an interruption. Across midnight the forgotten-session
  check asks instead, and Lunch still pauses a task Away left timing.
- **Lunch never overrides the user.** `ContextScheduleService` listens to the
  engine: a session *going* TRACKING during lunch ends Lunch for the day
  (`lunch_skipped_date`) and drops the stored entry (`lunch_resume`) --
  resuming the paused task is going TRACKING. Its
  own restart runs after the switch to WORK, which is how it is told apart.
  **The engine's listeners hear every tick**, once a second while a session
  runs, so "going TRACKING" means a new session id or a resume, never a
  notification that merely says TRACKING: read that way, the first tick of
  lunch -- the check runs every 30 s -- skipped lunch whenever a task was
  running (found on the real bar, 2026-10-15).
  Anything that restarts a task on the user's behalf checks
  `TaskRepository.isListed` first and asks when it is not. A yes tracks the
  task and takes nothing back: `startTask` neither saves its row -- `saveTask`
  un-archives -- nor sends In Progress for a task archived or seen unlisted,
  and the session reads as unlisted at once, before the next sync.
- **The stand-up's restart waits for the listeners.** `joinStandup` keeps
  the task it stopped (the `set_aside` entry) and restarts it when the
  stand-up's session ends -- which the service learns from inside the engine's
  `notifyListeners`. Starting a task there runs a second notification inside
  the first: every listener after this one is then handed the *ended*
  session, and the IPC registry's render draws the idle clock over the task
  just started. So the restart is a `queueMicrotask`. Anything else that
  starts or stops a session from an engine listener has the same trap.
- **An interruption holds the session; it never stops it** (redesign P6).
  The session open is paused with a `paused_intervals` row of reason
  `interruption`, and the interruption is a fragment in its own table. So
  nothing is logged or sent at Interrupt, Back is ending a pause, and the
  task's total already leaves the fragment out -- never subtract it again.
  While a fragment runs, `getCurrentSession()` answers the fragment as an
  ad-hoc session (`interruption` set), and the engine routes every command
  to it: pause and resume pause it (migration 17: `paused_at_utc`,
  `paused_seconds`, and its time is the span less them), Stop and Done end
  it and resume the held task -- Back, reported `stop-back` --
  a start is a switch. `stopInterruption` leaves the task paused and asks
  "Back to MG-12?": the engine's own end, for lunch, the wrap-up and a
  night away. **An undone Stop puts the held task back to waiting**: the
  restore point holds the held session's rows too, and the action names
  it (`UndoableAction.resumes`), since "another session started" is what
  makes a pending undo final and the task resuming is not another.
  A surface that reads the session works unchanged; one that needs the
  held task reads `interruption.interruptedTaskKey`, never a second
  `getCurrentSession`. Inside the engine, use `sessionView()`.
- **Several sessions can be open; one is the main one** (2026-12-30).
  `getCurrentSession()` is the main task or the running interruption, and a
  command without a session id acts on it. Five things follow:
  - **Anything about "the open session" is asked of every one.** What must
    hold for each -- lunch, the wrap-up, the prune, the forgotten night --
    reads `getOpenSessions()`; reading the current one alone leaves the
    others timing, silently.
  - **"Another session started" is a new id, never a session that is not the
    one expected.** The others tick every second: compared with the current
    one, a Stop was final within a second (`finalizeUndoOnStart`), and lunch
    or the stand-up's end would read a tick as a start.
  - **What a break holds is the reason of its pause** (`getHeldSessions`),
    never "every paused session": a task the user paused stays paused.
    "Not now" must let go of them (`releaseHolds`), or the next start brings
    them back.
  - **An end is told once.** Stopping the main task to start another makes a
    third one the main for an instant: the engine keeps that quiet, or the
    bar draws it.
  - **Away still pauses nothing**, however many run.
  - **A window's button names its session** (`session:act`), never "the
    current one": the main task can change between the render and the click.
    Making an open task the main one is `main`, or `startAlongside`; a plain
    `startTask` on it *stops* the main task.
  - **A paused main task is told nothing each second**, so nothing redraws
    the bar. The windows' other rows move on the engine's `othersTick`; never
    answer that event with a render.
  - **"+1" counts the other tasks *running*** (`countOthersRunning`), and is
    read when a frame is drawn: never render because it changed on
    `othersTick`.
  - **A press names the session it was aimed at** -- the tray's by the id its
    menu was built with, the deck's by `sessionId` -- and a press within
    0.7 s of an open task taking over by itself is ignored, or a second Stop
    ends the next task. A task already open is never offered in Recent or
    Previous: starting it plainly stops the main one.
  - **The next main task ticks under LOGGED and DONE!**; a tick must not end
    the scene (`runningUnderScene`).
  - **Two totals only where tasks ran together on purpose** (`ranTogether`):
    an overlap by mistake keeps one figure and its warning. The words are
    `twoTotals` in `shared/words.ts`, for every screen.
- **During an interruption, a session that is TRACKING was kept running**
  (`keepRunning`, 2026-12-31). So "the tasks the interruption holds" is no
  longer every task that comes back: anything that ends an interruption
  reads the kept ones too, or they are left timing. Three traps:
  - **Pausing a kept one is waiting**: its pause takes the reason
    `interruption`, whatever the caller said, or Stop would leave it paused.
  - **Link one pair, never `linkWithOpen`**: a task that waited shares no
    minute with the interruption, and a real overlap with it must be held.
  - **Ask `checkPlacement` before anything is placed or closed**: the kept
    task has those minutes already, and two entries of one task are held.
- **A window's row is read from one message** (2027-01-01). Main sends the
  session, then the open ones: a row made from both is wrong between the two.
  A task kept running read as paused by the user for an instant, its button
  unmounted, and the keyboard focus fell to the page. So a held task says
  `waits` itself, in `getOpenSessions()`. Two more about "Your tasks":
  - **A row never moves because its button was pressed**: no sorting by
    running there, or the next click lands on another task.
  - **Never name a task as waiting from `interruptedTaskKey`**: it may have
    been kept running. `taskToGoBackTo` is what Stop goes back to.
- **The set-aside is the stand-up's alone now.** `switchSettingAside` puts
  a task aside to come back, and the stand-up restarts it unless it left
  the lists; an entry an interruption of the model before stored still
  asks. A replacement that is itself waited on passes on the first task,
  so the wait is dropped *before* the start's own stop and taken up after
  it. **And the wrap-up ends a session through `stopForWrapUp`**, which
  drops every stored restart first, and ends a running interruption before
  the session it holds: stopped from its IPC handler, a stand-up running at
  wrap-up time brought its task back to run all night (2026-11-09).
- **"Back to MG-12?" comes from `onInterruptionEnded`, not from the session
  ending.** The schedule service asks after `stopInterruption` (a Stop or a Discard resumes the task, so it finds nothing to ask), never while
  it is itself ending one for lunch or the wrap-up (`_endingForLunch`), and
  never for a task paused before the interruption, which Back would leave
  paused. The LOGGED scene does not play for a fragment's stop
  (`completeSession` checks `isInterrupted`): nothing was logged.
- **Lunch pauses under Away.** Lunch never *leaves* Away -- Away
  outranks it -- and that used to mean it never began at all: locked at
  12:30, the session ran on and the break was logged as work. The check at
  lunch pauses the task Away left timing, for lunch, while staying Away, so
  the question after it is lunch's; `exitAwayMode`
  goes straight to LUNCH during the lunch hours (pausing a session the
  machine slept through the start of), never WORK first: WORK and then LUNCH
  at the next check is two renders, and a session started in between reads
  as working through lunch. **AWAY to LUNCH lets go of Away's lock**
  (`setUserMode`), which outranks Lunch: kept, the mode said LUNCH while the
  bar showed the coffee cup. It is dropped, not released -- the mode draws
  next -- and only a background state ranked above the new mode, the bar's
  picker, is offered the display first.
- **Days off silence the entries, never the exits.** The stand-up, entering
  Lunch and the wrap-up ask `WorkingCalendar` first; leaving Lunch and Away
  does not, or a LUNCH mode would outlive its hour into a holiday. The
  holidays are a cache read asynchronously, so a check answers from what the
  last read found: a failed read must keep the previous days, never empty
  them. **A week closes once** (`last_week_closed`), at the wrap-up of its
  last working day or at the next working day's first check -- anything that
  acts on the close (a timesheet submission) hangs off `onWeekEnded` and
  inherits that guarantee rather than keeping its own. Changing time in a
  closed week -- a move, a correction, a deletion -- warns first and never
  refuses (the user's choice, 2026-11-09): `isInClosedWeek` in
  `shared/closed-week.ts`, read by the window.

The app posts toasts of its own (`ProviderEventService`), and two things about
them are traps:

- **The AppUserModelID must equal electron-builder's `appId`.** Windows shows a
  toast for an ID it can tie to a Start-menu shortcut, and the installer writes
  `appId` onto that shortcut. They differed (`com.busybar.desktop`), and a test
  now holds `APP_USER_MODEL_ID` in `app-identity.ts` to the JSON. A packaged
  build with no shortcut at all was measured showing toasts under the right
  name and icon (2026-10-01), so the portable build is fine.
  **Never give another shortcut that ID.** Windows takes the taskbar
  button's icon from a shortcut carrying the window's ID, and `pnpm dev`
  runs under the same ID as the installed app. A Start-menu `Electron.lnk`
  made on 2026-10-02 carried it, pointing at
  `node_modules/.pnpm/electron@44.2.0…/electron.exe`; once Electron moved
  to 44.9.3 its target was gone, and the installed app's taskbar button
  showed a blank page (2026-11-04). Nothing in the repository writes such
  a shortcut, and the installer's already ties the ID to a real exe.
  **It came back**: another `Electron.lnk` with the ID, pointing at
  44.9.3's electron.exe, made on 2026-11-12 at 14:30 during the Stream
  Deck trial, gave the installed app Electron's taskbar icon until it was
  deleted (2026-11-16). Whatever makes it, check the Start menu
  (`Get-StartApps` lists which shortcut owns the ID) after any session
  that ran the app from `node_modules`.
- **"Sending time stopped" is told once per stop, and told late.** The
  worker parks a row on refused credentials (`auth`) silently -- only the
  queue panel showed it -- so `onSendingStopped` fires on the first such row
  per provider, and again only after new credentials or a send that went
  through. It replays a stop to a listener that subscribes afterwards: the
  first queue pass runs from `engine.initialize()`, before main wires
  `ProviderEventService`, and an overnight-expired token is found exactly
  there. The toast ignores `showToasts`, which is about the user's tasks.
- **Our own toasts reach the bar once, from the app -- never through the
  listener.** The listener skips every ID in `OWN_APP_USER_MODEL_IDS`, on the
  database path *and* the WinRT path; the latter used to skip nothing. Let it
  mirror them and each event lands on the bar twice, under two locks.
- **Jira's events are a search, not a feed**, and two things keep it honest.
  The window is relative JQL (`updated >= -Nm`), never a date: JQL reads a
  date in the Jira profile's timezone. And every change authored by the
  user's own account id is dropped -- the app moves statuses for them, and
  each move would otherwise come back as a notification a minute later.

**A mirrored toast's icon comes from the AUMID, and the shell maps it.**
`AppIconResolver` finds an unpackaged app's executable through
`shell:AppsFolder`: `ParseName(<aumid>)` on Windows' own index of Start-menu
apps, then `System.Link.TargetParsingPath`, a few milliseconds. It used to
match shortcut *file names* against tokens of the AUMID, on the belief that a
shortcut's `System.AppUserModel.ID` could not be read from PowerShell -- it
can, through `Shell.Application`'s `ExtendedProperty`. Every app whose
shortcut is named otherwise drew the bell (`Microsoft.PowerToysWin32` is
`PowerToys (Preview).lnk`, `Microsoft.VisualStudioCode` is
`Visual Studio Code.lnk`), and a token inside a word took another app's icon
(`Windows.Defender.SecurityCenter` drew Bitdefender's). The name match is
kept for ids the shell does not list, on whole words only, and never on a
shortcut that declares another AUMID. Two more things about it:
- **Replay real AUMIDs, never invented ones.** The `PrimaryId`s in a copy of
  `%LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db` are what
  the listener sees; `Get-StartApps` lists which of them the shell knows.
- **`app.getFileIcon` on a missing path returns a generic icon, not an
  error.** The script checks the target exists before handing it over;
  without that, a stale shortcut would look resolved.

## 6. Code standards

- **SOLID, and DIP in particular.** Constructors take their dependencies; a
  service that reaches for a singleton cannot be tested. `new
  ProjectRepository()` resolving the `DatabaseConnection` singleton is why the
  test suite once wrote a real database to disk.
- **Fail fast.** Validate arguments at the top and throw `ArgumentNullException`
  / `ArgumentException`.
- **Providers report failure by throwing**, never by returning `[]`. An empty
  array is indistinguishable from "this user has no tasks", and treating one as
  the other deleted local data.
  **And a 200 is not proof the credentials work.** Jira Cloud answers an
  expired or revoked token as an anonymous caller -- searches come back 200
  and empty, only `/myself` says 401 -- so an expired token emptied the
  project list at every sync. `JiraProvider` checks `/myself` before the reads
  the prune depends on. The fake used to 401 everything, which is why no test
  saw it; it now answers like Jira. Found 2026-10-02 on the user's own site.
- **`BusyBarDriver` commands throw too.** Every command (`uploadAsset`,
  `clearDisplay`, `sendDisplayPayload`, `sendPixelFrame`, `injectRemoteKey`,
  and the rest) throws a `DeviceRequestError` whose `kind` says why:
  `disconnected`, `unreachable`, `conflict`, `too_large`, `busy` or `rejected`.
  A bad asset filename is an `ArgumentException`. Two answers that are not
  failures come back as values, and you must read them:
  - `sendDisplayPayload` resolves `'drawn' | 'conflict'`. A `409` means another
    application owns the display, which is the device working as designed.
  - `sendPixelFrame` resolves `'sent' | 'queued' | 'superseded' | 'conflict'`.
    `superseded` means a clear landed mid-upload and **the device is not showing
    this frame**.

  `connect()` and `reconfigure()` still answer a boolean on purpose: they are
  probes, and "the bar is not there" is a normal answer for them. The getters
  answer `null` for "unknown".

  It used to be the other way round, and that shipped the same bug twice. Every
  command answered `Promise<boolean>` and never threw, so `.catch()` was dead
  code for the failure that actually happens and `.then()` ran regardless. The
  animation player chained
  `uploadAsset(...).then(() => sendDisplayPayload(...).catch(...)).catch(...)`,
  which asked the device to draw an asset it had refused to store. The bar went
  blank while the on-screen emulator animated correctly, because the emulator is
  fed by `onFrameCallback` and never touches hardware. Neither handler fired, and
  the log said only that the animation had loaded. The renderer's "forget the
  frame so it is resent" logic sat in the same kind of dead `.catch()`.

  An ignored rejection is a lint error in main (`no-floating-promises`), and
  `.then(` is banned under `src/main/hardware/**`, so this cannot silently come
  back. When a preview and the hardware disagree, still suspect the failure
  path before anything else.
- **No magic numbers.** Constants belong in a named module —
  `render-constants.ts`, `sync-constants.ts`, `priority-defaults.ts`.
- **Never write an empty `catch`.** If a failure is genuinely safe to swallow,
  the comment must say why.
- **Do not delete the working path in the commit that adds the faster one.**
  `9b9f3bd` introduced hardware `.anim` playback and removed frame streaming for
  any animation that had one, in a single change, so the new path had no floor
  under it: when the device refused the file there was nothing left to fall back
  to, and the only visible symptom was a dark bar. Land the new path with the
  old one still reachable on failure; remove the old one later, as its own
  change, once the new one has run against real hardware.
- **No floating promises in main.** An unhandled rejection terminates the
  process on Node 15+; it is an ESLint error there and a warning in the renderer.
- **The window's close hides; only Quit quits** (P12a). Quitting clears
  the bar and closes the deck's socket, so the dashboard's ✕ hides it to
  the tray (`MainWindowCloseGuard`) unless `close_to_tray` is off. The
  guard must never hold a quit: `before-quit` and Windows'
  `query-session-end` / `session-end` set `quitting` first, or the window
  would refuse Windows' shutdown -- End my day's included. Anything that
  ran on the dashboard's `closed` now runs only at a quit.
- **Async Electron lifecycle handlers do not work.** Electron does not await
  `will-quit`, so an `async` handler's teardown after the first `await` never
  runs. Use `preventDefault()` + `app.exit(0)`.
- **The mini timer is always on top only while it keeps saying so.** Set
once at creation, it ended up behind ordinary windows (2.0.0, 2026-11-18):
Windows keeps one band of topmost windows, the last raised in front, and
can drop the flag over a sleep, a lock or a display change. Electron's
levels (`'floating'`) mean nothing there. `MiniWindowManager.reclaimTopSoon`
sets it again and calls `moveTop`, never `focus` -- after a blur, unless a
window of the app's own has the focus (the picker is on top too), and
after a wake, an unlock or a display change.

**Every global shortcut is let go of while a chord is recorded.**
  Windows hands a registered chord to its owner and never to the focused
  window, so recording a chord already in use would run its action instead
  (`ShortcutService.setRecording`, all four chords, P12e). `register`
  answering false is another app holding the chord: Settings says `taken`,
  never on. One chord per action: `set` refuses a chord another shortcut
  of this app holds. The shortcuts' toasts are the app's own, so the
  listener does not mirror them. They are on by default (the redesign's
  decision, 2026-11-09); the old `interrupt_shortcut` key, off by default,
  is carried over once at start and then cleared.
- **A login item is read back, never remembered, and `openAtLogin` is not
  the answer.** Measured on Electron 44 (2026-10-22): `openAtLogin` stayed
  false with the Run value present; `executableWillLaunchAtLogin` is true
  while it exists and false once Windows' Startup apps switch it off.
  `launchItems[].args` reads `[]` while the value carries `--hidden`. And
  any write approves the entry again, undoing that switch-off -- so
  `LaunchAtLoginService.refresh()` rewrites only an entry still enabled.
  Register `PORTABLE_EXECUTABLE_FILE` when it is set (the portable build's
  `execPath` is a temp folder gone by the next login), and nothing from
  `pnpm dev`, whose `execPath` is a bare electron.exe.

**Every overlay is a `useModal`, every ⋯ or ▾ a `useMenu`** (P15a2). The
review found fifteen dialogs that left the focus behind them, and Escape
working only once the user had tabbed in. `useModal(panelRef, onClose)`
moves the focus in, keeps Tab inside, closes on Escape from anywhere --
only the dialog on top -- and gives the focus back; `useMenu` focuses the
first item and does the arrows. Not the native `<dialog>`: jsdom has no
`showModal`. Two things about them:
- **An Escape something inside used is not the dialog's.** A menu listens in
  the capture phase and marks it (`defaultPrevented`); a field that reads
  Escape stops it. Otherwise one Escape closes the menu *and* its dialog.
- **A question that replaces its button takes the focus; a prompt never
  does.** `ConfirmPanel takeFocus` for Stop's Discard… and the like; a
  card main put on Today keeps §5's rule, and is announced
  instead.

**A screen reader hears a question; it never gets the focus** (P15a5).
Every window has one polite live region, `LiveAnnouncer`, mounted in
`main.tsx`; `useAnnounce(key, text)` says `text` once each time `key`
changes. A card main puts on Today, the Undo bar and a setting's "Saved"
go through it: a `role="status"` mounted together with its text is
skipped by most screen readers, and §5 forbids taking the focus to make
them heard. Key it by the prompt, not by its words -- "6 min not timed"
ticks. The pickers are comboboxes: the focus stays in the field and
`aria-activedescendant` names the row the arrows reach, so an option is
never a Tab stop.

**An `sr-only` control needs a positioned parent.** `sr-only` is
`position: absolute`; with no `relative` ancestor near it, the hidden
checkbox of a switch sat where it would be on an unscrolled page, and the
focus a click gave it scrolled the whole document to reach it -- the app
slid up off the window, black below (the 2.0 candidate, 2026-11-13).
`SettingSwitch`'s label is `relative`; jsdom has no layout, so a test
holds the class.

**The window's colours are tokens, and colour means something.** Green is
running, amber is paused or waiting on the user, red is danger; everything
else is grey (`tailwind.config.js`). There is no blue or purple token, and
Tailwind draws nothing for a class it does not know -- no error, no
warning -- which is how `accent-emerald`, `bg-dark-600`, `text-md` and an
`animate-in` with no plugin all shipped unnoticed. Use a defined token, and
grep for the class before trusting it. `font-mono` is for task keys and
times only. **The tokens are measured for contrast** (P15a4): red text is
`accent-red`, a danger button's fill under white text `accent-red-fill`;
a field's edge is `border-field`, the quiet `border-dark` for cards and
dividers only; and no text is faded with `/70` or `opacity-` -- size and
weight make the hierarchy. Each passes WCAG AA on every surface it sits
on, the selection and the tints included; check a new pairing before
using it.
The tray icon is drawn in main from the same tokens (`TRAY_COLOURS` in
`tray/tray-icon.ts`); `tray-icon.test.ts` holds that copy to the config.

**One look per job, and one name** (2.1). A button that dismisses or puts
off -- Cancel, Not now, Later, Remind me -- is `DISMISS_BUTTON`
(`components/button-classes.ts`); never a filled or outlined copy. Putting
time on a task is **↳ Place…** for an interruption, **↳ Move…** for an
entry; a choice of task *inside* a dialog is a field (`border-field`, ▾).
An entry shows its task's key and title, its note apart; a clock time is
`formatHoursMinutes` outside the logs. History's views open with
`HistoryToolbar` and close with one `HistoryHint`. A Settings button that opens
more of its row in place is a `SettingDisclosure` (a chevron, no
ellipsis); **…** means a dialog or a window.
A card that asks has one main answer, filled (`bg-primary`) and last in
its row; a step that cannot go on yet hands the fill to the step that
unblocks it (first run's Test connection). Whose tasks is one component,
`TaskVisibilityToggle`'s pills, in Tasks and the picker alike. The
interruptions to place are Today's and End my day's card; History shows
them as one line (`InterruptionsToPlace summary`).

### Naming

TypeScript uses `PascalCase` types, `camelCase` members, `_camelCase` private
fields.

### Tests

- `MethodName_StateUnderTest_ExpectedBehavior`, e.g.
  `UploadAsset_ValidFile_ReturnsSuccess`.
- **The renderer has its own Vitest project**, in jsdom, under
  `tests/renderer/*.test.tsx`; everything else runs in Node. Its
  `window.electronAPI` is `tests/renderer/electron-api-mock.ts`, typed as the
  whole `IElectronAPI` -- so **a method added to the bridge must be added to
  the mock**, or `pnpm typecheck` fails (`tsconfig.renderer-tests.json`; the
  tests are type-checked nowhere else). That failure is the point: a partial
  mock would let a view call something the bridge no longer has and pass on
  `undefined`. `installElectronApi({ ... })` swaps in other answers for one
  test; `emit` pushes an update the way main would. The views guard their
  bridge calls, so a smoke test does not catch a missing method at runtime --
  the typed mock catches it at compile time. The renderer is still outside
  `coverage.include`.
- **Test the behaviour, not the implementation you just wrote.** A suite that
  asserted a high-priority notification evaluated to priority 95 passed happily
  while the feature was broken end to end, because nothing produces 95.
- Prefer a real collaborator to a stub where it is cheap. Use
  `new DatabaseConnection(':memory:')`, not the singleton -- and not a file
  named by `Date.now()` either. Two suites started in the same millisecond
  opened the same one, and the second failed migrating a schema the first
  had built (`duplicate column name`): the test that failed once in eight
  runs, in two files, until 2026-10-14.
- Tests must not spawn PowerShell against the developer's own machine or leave a
  database behind. **Every service that shells out takes its executor by
  constructor** -- `SystemAutomationService`'s `CommandExecFn`,
  `AppIconResolver`'s runners -- and a test passes a fake. A path override
  is not enough: the Unity injector (removed 2026-11-09) had one and still
  ran `git config --global` for real, *writing* the test's temp file into
  the global config of any machine where `core.excludesfile` was unset.
  The same goes for localhost: anything that calls a local service is
  injected. The wrap-up's Unity scene save POSTed to every Editor open on
  the machine, and its tests used to save the developer's scenes.
- **If the code checks a result, there is a test where that result is the bad
  one.** Every mock in this suite defaults to success, so a failure branch that
  is never mocked false is never executed by anything, and a dead handler looks
  exactly like a working one. The `.anim` regression survived a full green run
  for that reason alone. When you add an `if (!ok)`, add the test that reaches
  it in the same change.
- **A test that drives the display through the real driver runs on
  `FirmwareSimulator`** (`tests/support/firmware-simulator.ts`) and ends with
  `expectClean()`. The simulator answers like firmware 1.2.4 -- merge by id,
  all-or-nothing removals, an empty element set closes the screen, 508 on an
  upload over a playing `.anim` -- or like 1.3.1 (`firmwareVersion`), and
  checks every request against §4: an animation removed by id, the close
  rules that hung the bar, an `.anim` in a format the firmware does not read
  (`animation-unloadable`), colours, ASCII text, fill colour counts, names,
  priority, the rear display. `offline` and `reboot()` take the bar away,
  and `updateFirmware()` brings it back on another version; `visible()` and `isShowing()` leave out the
  animations put to rest, which stay on the panel showing nothing. A test that breaks a rule on purpose
  names it in `allow`; anything else fails with the requests that broke it.
  **A rule measured on the bar goes into the simulator**, so every display test
  starts checking it. `formatTrace()` prints the requests with their status
  and the panel after each, which is how a failure is read.
- **`display-stress.test.ts` plays generated days against the simulator**:
  seeded mixes of banners, the session, the bar's picker, Lunch/Away and the bar
  dropping out or rebooting, some in one tick, over a device with latency,
  through the whole real stack. It is what catches the bugs no single source
  causes -- the 10-05 hang was one, and a Lunch scene streaming frames after
  an outage shorter than a ping was another. A failure prints its seed and
  script; `STRESS_SEED=<seed>` replays it with the device trace, and
  `STRESS_RUNS=2000` runs a longer campaign (about 35 s). Even seeds run on
  firmware 1.2.4 and odd ones on 1.3.1, whose `.anim` format differs.
  Animations are read from disk once before the runs, because under fake
  timers a real file read lands at an arbitrary point of simulated time and a
  seed would not replay. Every run ends by checking the panel against the
  state (`expectSettledScreen`): Lunch has the sandwich and nothing over it,
  an open picker holds the display, idle has an empty panel, and so on.
- **A bug a seed finds becomes a scripted case** in
  `display-handback.test.ts`, on the same `Desk` (`tests/support/desk.ts`).
  A seed shows the bug; only a script keeps it shown once the generator's
  weights change. Check the case fails on the code before the fix.
- **CI's tests see no animation frame.** The PNGs in `Animations/` are Git
  LFS objects and the quality workflow checks out without LFS (its bandwidth
  is the binding quota), so there each is a 130-byte pointer under the right
  name. A test reads names, `meta.json`, the `.anim` or the studio's scene;
  one that must decode real frames skips on a pointer (`FRAMES_PRESENT` in
  `deck-icon-motion.test.ts`) and runs on every machine with LFS, and a
  decoder test takes a copied frame from `tests/fixtures/`. The first tests
  that read the frames passed locally and failed the 1.3.0 push with
  `Not a PNG`.

### Comments

Document **why**, not what. The reader can see what the code does; what they
cannot see is which constraint, bug or hardware quirk forced it. Comments that
restate the code are noise — comments recording a trap are the most valuable
thing in this repository.

## 7. Where the data lives

`%APPDATA%\SprintTicker\sprintticker.db`, for both `pnpm dev` and an installed
build.

They used to differ. Electron derives `userData` from `productName`, falling
back to `name` when it is absent, and only `electron-builder.json` set one --
so development wrote to `%APPDATA%\@busy-app\desktop-app` while the installer
wrote to `%APPDATA%\Antigravity BUSY Bar Companion`. Nobody chose that; it
meant installing the packaged app looked like losing all your history.
`productName` is now set in `packages/desktop-app/package.json` as well, which
is what keeps the two agreeing.

The consequence to be aware of: **development shares the real database.** A
migration you are testing runs against your actual worklogs. Use
`new DatabaseConnection(':memory:')` in tests -- never the singleton -- and copy
the file before trying anything destructive.

**A build that adds a migration is checked on real data before it ships.**
`pnpm db:check-migration` copies the database (with its `-wal`), migrates the
copy, and compares the two sides: no worklog lost except to a recovered
session, no second of tracked time lost, every orphaned task id named, no open
session lost (at most one before version 20), no foreign key broken, no row of the provider queue
lost. The rules are
`src/main/db/migration-check.ts`, tested, and hold any future migration to the
same standard; the script only copies and prints. Migrations 5, 6, 8, 9, 10, 11,
12, 14, 15, 16, 18 and 19 were checked this way. Ask the user to run it from an ordinary terminal and paste
the output -- for the reason below, its answer from an agent's shell describes
a file that may not be theirs.

**A shell inside a packaged app does not see that path directly.** The Claude
desktop app ships as an MSIX package, and processes launched from its integrated
terminal inherit the container's filesystem redirection: a file written to
`%APPDATA%\SprintTicker\` from there also appears under
`%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Roaming\SprintTicker\`.

The practical rule is narrow but worth stating, because a whole afternoon went
into rediscovering it: **do not trust a database inspection performed from an
agent's shell.** During one session that shell reported zero projects while the
running app's own log and UI showed twenty-five, and the contradiction was never
resolved -- entirely plausibly because the two were not looking at the same
physical file. Verify state from an ordinary terminal, or from the app's own
logging, and treat anything an agent reports about this file as a hypothesis.

The same caution applies to *writing*: a backup or restore performed from such a
shell may not land where the installed app will look for it.

So is *launching* the app on its default profile. `pnpm verify:packed` used
to: from an agent's shell it opened the redirected copy, which read as
`database disk image is malformed` with secrets that would not decrypt, and
failed a sound build (2026-11-13). It now runs on a throwaway
`--user-data-dir`, as `capture-app.js` and the dry run do, with
`--local-api-port` on a free port, and ends only the process it started
(`taskkill /T /PID`): it used to `taskkill /IM SprintTicker.exe`, closing
the user's own app at every build. Anything new that starts the app does
the same, and never kills by image name.

**Never `DELETE FROM tasks`.** `worklogs.task_id` is a foreign key (migration
5), so deleting a task with logged time fails -- by design, because the paths
that used to do it left history naming ids nothing could resolve. Tasks leave
through `retireTasks`, which deletes the untouched ones and archives the rest,
and anything listing tasks filters `archived_at_utc IS NULL`. A worklog is
written only after `ensureTaskExists`, because a session's task can vanish
while it runs.

**Time is wall clock; an absence across a change of day is asked about.** A
session's time is now minus its start minus its pauses, so an absence the
same day counts as work -- a meeting away from the desk is work. One across
midnight is not assumed either way: `ForgottenSessionService` pauses the
session at the user's last activity (`pauseSessionAt`) and asks, and nothing
is logged or sent until they answer. Overtime is never interrupted -- input
moves the presence on every minute -- and no time the user has not
confirmed is ever sent. Presence is read *before* it is recorded, at every
check: recorded first, the evidence of the absence is gone.
**A gap spent with the app closed is asked about too** (P10c): at start, a
running session whose last activity was over two hours ago the same day --
a crash, a shutdown -- is paused there and asked (`check({ atStart: true })`,
cause `closed`). Only at start: while the app runs, the same gap is a
meeting. Nothing records when the app closed, so the question names the
last activity, not the close.

**A worklog never spans local midnight.** The providers file a worklog under
the day it began (`started_at_utc`), so a session across midnight is split
when it ends (`splitWork` in `shared/work-split.ts`): a worklog per local day,
and another after any pause of the user's `splitPauseMinutes` (15; 0 never).
Each piece is its own worklog and its own queue row, so its own marker. Four
things to keep:
- **Split at the end, never on a timer.** A midnight timer would move the
  session's start, which the forgotten-session check reads, would send hours
  nobody confirmed, and misses midnight on a machine asleep. Every end goes
  through `finishSession`; split there.
- **The pieces add up to the session's total**, the same number STOP has
  always logged and the LOGGED screen shows. Rounding, and a clock set back
  during a pause (below), are settled on the longest piece. Recompute the
  pieces from the pause rows alone and the jump is lost again.
- **A piece too short for the provider joins its longer neighbour**
  (`mergeShortPieces`), locally too, so the history and the provider hold
  the same entries. Thirty seconds after midnight is otherwise a worklog
  Jira refuses, and that time gone.
- **A pause set retroactively has no row** (`pauseSessionAt`). `stopSession`
  counts it (`pausesUntilNow`); `stopSessionAt` does not, because the end the
  user chose may lie after it.

**A negative pause is the clock set back, and it is right.** Paused at 10:00
and resumed at 09:30 on a corrected clock, the pause measures -30 min -- and
`now - start` is short by those same 30, so the session's total is exact.
Never clamp it to zero: that is what the audit first proposed, and it would
have dropped the jump from every such session. Anything that recomputes time
from the pause rows must count a row resumed before it was paused as negative
(`workedSecondsUntil`); the forgotten-session path did not, and logged 90
minutes of a two-hour session that STOP logged as 120. `splitWork` keeps the
rule by settling its pieces on that total rather than summing pause rows.

**A session's time goes to the provider its task came from**, recorded on
the session when it starts (`active_sessions.provider_id`, migration 9),
never to whichever provider is active when it ends: a Jira issue's numeric
id sent to OpenProject can name a real, different work package. Two values
are not providers. `sprintticker` is a project made in the app, whose time
stays here and which the sync never deletes. `local` is the column's old default, which every OpenProject
project held because that adapter did not name itself -- it means *not
known*, never "made here", and keeps the old rule of the active provider.
An adapter's `getProjects` must set `providerId`. **The one later write is
assigning an ad-hoc session to a task** (`assignSessionToTask`): ad-hoc work
has no provider, so it gets the task's there and keeps it -- the rule's
purpose, never following the active provider, still holds. Nothing else
writes `provider_id` after the start, and a provider task's open session is
never retargeted: that would move logged time between issues.

**End my day's shutdown waits for the undo and the drain** (P10a). It
used to run right after the stop, so the day's sends, held ten seconds for
Undo, went down with the machine, and Undo could not stop it. Now the undo's
commit starts `EndDayShutdown`, which drains the queue for at most 30 s and
then shuts down anyway, entries kept. Never start a shutdown from the stop
itself, and never ticked by default (the user's choice, 2026-11-12): only
the flow setting `shutdown_at_end_of_day`, off unless the user turns it on
(2026-11-16), ticks it -- never 1.4's `shutdownByDefault`, which stays
ignored so an update cannot switch a shutdown on.

**Every user send waits `UNDO_WINDOW_MS`, and only `UndoService` undoes.**
A row the queue takes is written due ten seconds ahead, and the worker is
woken when the hold ends (`dispatchAfterHold`); Undo checks the hold and the
rows themselves (`RestorePoint.isUntouched`) on the same clock, so it never
takes back here what the provider already has. Anything new that sends --
a move to a third provider, a Done transition -- holds too, or Undo lies.
And never hand-write an inverse of an action: the restore point records the
rows, so a rule the action follows is not copied into its undo. A row the
action makes is named before it exists and scoped (the second worklog of a
split, new own work), and the restore defers foreign keys to its commit:
it deletes added rows before rewriting the kept ones, so an entry moved to
new own work still named it when that task was deleted.
An offer says what it comes to (`outcome`, from `RestorePoint.queuesSends`
after `seal`): the Undo bar said "Sent in 7s" for a Discard and for time
kept here (P15a3).

**An overlapping entry is held, never sent.** Of two entries that overlap,
the later one's first send waits until one of them is corrected
(`shared/overlap.ts`, and the same rule in SQL in `getPendingQueueItems`).
Touching is not overlapping, and two pieces of one session never overlap:
`splitWork` settles rounding on the longest piece, which can run a second
into the next. Keep the TypeScript and the SQL equal -- `overlap.test.ts`
and `worked-time.test.ts`, on random days, run both. Three exceptions, each
with its trap:
- **Tasks started alongside each other may overlap, and are all sent.** The
  link is between *sessions* (`session_links`, written at the start by
  `linkWithOpen`), never on an entry: a correction, a split, a move and an
  undo keep `session_id`, so none can lose it. Anything that writes an entry
  of existing work keeps the session id.
- **On one task, linked entries are held like any other** -- and the
  *earlier* is the one held when the later was sent already, or moving it
  there would send the same minutes twice.
- **An entry's end is not its start plus its length**: its pauses are left
  out of the length. They are kept with it (`worklogs.pauses`), and what was
  worked inside a pause, a placed interruption, overlaps nothing. SQL asks
  the shared function (`share_work`, registered by `DatabaseConnection`), so
  that rule has one copy; a raw connection has no such function, and a
  migration must not use it.

**A day's total is its work time, never a sum.** `workTimeSeconds`
(`shared/worked-time.ts`) counts each hour once, whatever ran in it, the open
tasks included (`openWorkOf`). A task, a project and what a provider holds
are sums, so tasks run together add up to more than their day: never compare
the time sent with the work time. A new total of a day calls that function.

**What a start does at the provider runs from the scheduler, never from
`startTask`.** In Progress and taking an unassigned task wait for
`start_side_effects.afterSeconds` of timing (`SideEffectScheduler`, owned by
the engine): "a glance moves nothing". Anything new that a start does to the
task at the provider goes there too, or a start to look at a task moves it
again. The scheduler runs on the engine's tick and checks the session id, so
a stop or switch in between cancels it.

**A refused entry is never requeued** (P11c, migration 16). A permanent 4xx
on a worklog's own POST -- `ProviderRequestError.isRefusal`, so not the
credentials -- sets `refused_at_utc` on the FAILED row, and
`requeueFailedItems` skips it: new credentials used to send it again, to the
same refusal. Only the POST's answer counts: a refused *search* before a
resend says nothing of what an earlier attempt made, and is parked as
before. Because the search found nothing first, a refused send made no
entry, and `madeNoEntry` lets Move retarget it and Delete queue no DELETE.
Anything that resets a row to PENDING must clear `refused_at_utc` too, as
`rewriteUnsentSyncItem` and `retargetUnsentSyncItem` do.

**A row sent before is looked for before it is sent again.** Neither Jira nor
OpenProject takes an idempotency key, so a POST whose answer was lost -- a
timeout, a dropped connection, the app closing mid-request -- may already be
recorded, and posting it again bills the time twice. The worker searches by
the row's marker whenever `send_attempts` (migration 11) says an earlier
attempt was made, and a failed search fails the attempt rather than sending
blind. Never reset `send_attempts`: `retry_count` is the retry *budget* and is
reset on purpose, which is why it could not answer this.

**A correction to a sent worklog goes through the queue, behind its send.**
`WorklogCorrectionService` rewrites the local row and queues an `UPDATE` or
`DELETE` that names the `CREATE` row it corrects (`origin_sync_id`);
`getPendingQueueItems` holds it until that send has arrived. Never call a
provider's `updateWorklog` or `deleteWorklog` from anywhere else: a direct
call runs ahead of a send still in flight and names no entry, and a lost
network loses the correction. Two things keep the entry findable: the
comment of every correction ends with the *original* row's marker, never its
own, and an id the provider did not give is never stored -- the adapters
used to invent one (`jira_wl_<time>`), indistinguishable from a real id.
**A move to another task is a DELETE, then a CREATE** (`reassign`), the
CREATE held behind the DELETE so the time is never on two entries. A moved
worklog keeps the DELETE of its previous entry under its own worklog id, so
two reads must not go by the worklog alone: a worklog's send is the latest
CREATE *for the task it is on* (`getSendOf`), and the unsent corrections a
correction or a deletion drops are those of *that* send (`origin_sync_id`).
By worklog alone, deleting a just-moved worklog dropped the DELETE and left
the old entry at Jira for good. "Never attempted" is `send_attempts`.
**A split's second piece waits for the first's shortening** (P9e): its
`CREATE` names the `UPDATE` in `origin_sync_id`, and the queue holds it
until that row is sent. So `origin_sync_id` on a `CREATE` means "not before
this row" -- never "the send this corrects": anything reading it as a
correction's origin must keep filtering `operation <> 'CREATE'`, as
`getUnsentCorrectionsOf` does.

**Listed is not mine.** The sync keeps the user's open work, every open task
nobody is assigned and a teammate's task in progress (`keptByDefaultScope`),
and each row says whose it is (`tasks.ownership`, migration 12) -- read from
the assignee on the task, never from which query found it: OpenProject needs
three queries for that set, and a custom one says nothing about owners.
Three things follow:
- **"Still the user's" checks the owner.** `isListed` is false for a
  teammate's task, so nothing restarts it unasked, and a session on one reads
  `taskUnlisted` / `reassigned` while the task stays listed. The engine
  re-sends the session when the owner changes, since the sync's unlisted set
  never moves for a task that is still found.
- **Only the user's own task is moved to In Progress.** A teammate's is
  tracked as it is; one nobody has is not moved before it is taken.
- **The adapters need the user's identity** to tell owners apart -- Jira's
  `/myself`, OpenProject's `/api/v3/users/me` -- and throw without it, like
  any read the prune depends on.
- **Taking a task reads before it writes, and never takes it from anyone.**
  Starting an unassigned task assigns it (`assignToMe`, once the session has
  been timed long enough -- the scheduler above) only if the provider still says nobody has it; OpenProject's PATCH
  carries the `lockVersion` read, so a 409 means someone edited it -- read
  again and decide again, once. Measured on a real OpenProject 17.9
  instance on 2026-10-16, race included; Jira has no conditional write and reads just before the PUT. Taken meanwhile, the row is recorded as
  theirs and the session reads `reassigned` with `taskOwnerName`. A failure
  is told and never queued: a retry later acts on a choice the user may have
  dropped.
- **The store lists every owner; the lists filter.** `getTasksByProjectId`
  answers all of them, and each list applies the task visibility
  (`shared/task-visibility.ts`) and the order (`shared/task-order.ts`) --
  the window in the renderer, the bar's picker in main, one rule in shared
  for both. A list that reads tasks without them shows a teammate's work the
  user hid, in an order the bar does not use.

**The sync never retires the task of an open session**, however many are open. A task reassigned,
closed or moved on the provider leaves the user's scope, and the prune used
to retire it mid-session -- deleted, when nothing was logged on it yet -- so
finishing it as done found no row and silently did nothing.
`OfflineSyncWorker.protectTasks` keeps it, and its project, until the session
ends, and `ActiveSessionDTO.taskUnlisted` says it has left the list.
**Only a provider's task is "unlisted"**: ad-hoc work and a project of the
user's own are never in a provider's list (`isNeverListed`). 2.0.2's rc1
protected them as the provider's, and every sync read the running task of
your own as gone from OpenProject. Marking
such a task done asks the user first, in the window and on the bar: their
completion transition would move a task that is no longer theirs. The sync
then asks the provider why (`getTaskStanding`, `taskLeftBecause`) -- at every
sync, since a task reassigned can be closed afterwards -- and a task
*closed* there is finished without asking and **without a transition** --
sending one moved an OpenProject work package out of Closed again. Every
place that decides goes through `finishNeedsConfirmation` in
`shared/task-left.ts`, so the window, the mini timer and the bar cannot
disagree.
**The task being timed is also read once a minute** (P8e2,
`OfflineSyncWorker.checkStanding` from the engine's tick), so "given to
Rin" shows within a minute: the same `getTaskStanding`, which now answers
the owner of an open task too. **That read checks the credentials first**
(Jira's `/myself`, cached): Jira answers an expired token as an anonymous
caller, whose 404 for a private issue would read as `gone` every minute.
Never for ad-hoc work or the app's own projects -- the active-provider
fallback would ask Jira about a local id and read its 404 as `gone`.

**Ad-hoc time is never queued.** It has no ticket on any provider: queued
for the active one, Jira was asked to log time on an issue called
`adhoc_...`, answered 404, and the row ended in the failed queue. It stays
in local history. **Ask `sendDestinationOfTask`, never the project's
provider**: the ADHOC project names none, which reads as "not known" and
falls back to the active provider. It answered an ad-hoc task with Jira
until Split began accepting own work (2026-11-24); it now answers null.

**A SprintTicker server's optional parts are properties, attached from
`/capabilities`** (`CustomServerProvider.applyCapabilities`). The window
reads what a provider can do off its optional methods (`providerCapabilities`),
so a method declared on the class would offer every server's user a control
their server lacks -- and the contract forbids calling an endpoint whose
capability is not listed. Anything new and optional for that provider is
attached there, never written as a method. Its worklog sends are idempotent
on `clientRef`, the queue row's id; the queue still never lets the HTTP layer
repeat a POST.

**OpenProject 17.9 has no `work_package` filter on time entries.** Time can
be logged on a meeting, so an entry belongs to an entity: filter by
`entity_type` + `entity_id`. A real 17.9 instance answered `work_package` 400, which failed
every resend's search there; the fake passed it because it
accepted whatever it was sent. It now refuses it as 17.9 does, and
`timeEntryFilters.mode = 'legacy'` plays an older instance, which the
search falls back to on a 400. Check a new filter or field against a real
instance, not the fake.

**The open session copies its task's key and title, so it follows them.**
`active_sessions` stores both at start, and the bar and the window read them
from there, not from `tasks`. After every committed sync (`onSynced`) the
engine copies them again from the task row and notifies once -- only when
they differ, since every redraw is two requests to the bar. Ad-hoc sessions
are left alone: their name is the user's, and it is the worklog's comment.

## 8. Commit identity

This repository is configured with a **repo-local** author identity:

```
user.name  = Istalry
user.email = 7848814+Istalry@users.noreply.github.com
```

The global `~/.gitconfig` points at a corporate address that has no business on
a personal project, and history was rewritten once already to remove it. That
rewrite does not change `git config`, so the very next commit reintroduced the
old address and had to be amended. If you clone this repository somewhere new,
set the local config before committing.

## 9. Documentation is part of the change

**A change that alters observable behaviour updates its document in the same
commit.** Not afterwards, not in a follow-up: documentation that lags is worse
than none, because a reader trusts it.

Which document depends on what moved:

| You changed | Update |
| :--- | :--- |
| An IPC channel, an HTTP route, `ITaskProvider`, the device contract | `Documentation/API.md` |
| A component's responsibilities, the data model, how a flow works | `Documentation/ARCHITECTURE.md` |
| Anything a user sees, does, or has to troubleshoot | `Documentation/USER-GUIDE.md` |
| A command, a threshold, a requirement, a feature | `README.md` |
| Anything at all worth a release note | `CHANGELOG.md` § Unreleased |
| The plan, or an item finished or abandoned | `ROADMAP.md` |
| A phase of the 2026-11 redesign landed, changed or dropped | `Documentation/REDESIGN-PLAN.md`, its Status table and the phase's text |
| A trap, a constraint, or a rule the next agent must not break | this file |
| What a provider server must offer | `Documentation/PROVIDER-API.md`, **before** the client or the fake server |

**`docs/index.html` is generated — never edit it.** It is the three documents
above rendered into one page for GitHub Pages by `scripts/build-docs.js`:

```bash
pnpm docs:build    # rebuild it after editing any Documentation/*.md
pnpm docs:check    # fail if it is out of date -- this runs in CI
```

It was briefly a hand-maintained second copy, which is the duplicated-constant
hazard from §3 in different clothes: nothing fails when two copies disagree, and
the reader trusts whichever they opened. `docs:check` in CI is what makes the
Markdown the only source in practice rather than in principle.

Two things the generator relies on, so edit the Markdown with them in mind:

- **Callouts are GitHub alert syntax.** `> [!NOTE]` becomes an aside and
  `> [!WARNING]` / `> [!CAUTION]` / `> [!IMPORTANT]` a trap block; a bold first
  line becomes the callout's label. GitHub renders these natively, so the
  Markdown gains a real callout rather than paying a tax for the page. An
  earlier version guessed the severity from keywords in the label and quietly
  filed "Row 0 has no character capacity" as a gentle aside.
- **`<!-- docs-build:svg=architecture -->` swaps the ASCII diagram** that
  follows it for a drawn one. The ASCII block stays because that is what renders
  on GitHub, where there is no stylesheet to hang an SVG off.

**The pictures live once, in `docs/images/`, and are generated.** The README
reaches them as `docs/images/…`; `Documentation/*.md` as `../docs/images/…`,
which GitHub resolves and `build-docs.js` rewrites to `images/…` for the page
Pages serves from `docs/`. Never copy one beside the Markdown -- the
duplicated-constant hazard again, in binary. Four things about them:

- **`pnpm docs:images` makes them**, and a change to a screen remakes its
  picture in the same commit, like any other document. `capture-app.js` runs
  the built app on a throwaway profile under `--mock-hardware`, syncs it from
  a fake OpenProject in the same process serving invented projects (the
  fake's `catalog`; tasks read OP-12, since OpenProject keys them by id --
  the fake Jira cannot serve the app, whose Jira adapter forces https), and
  records the frames the app sends its emulator;
  `make-images.py` renders those, and every scene and icon in `Animations/`,
  as the LED panel. Never capture the real profile: development shares the
  real database (§7), so its pictures would publish the user's own task names.
- **It runs beside the user's SprintTicker, on a port of its own**
  (`--local-api-port`, 39187; `local-api-port.ts`). It used to serve 39123
  and refuse to start while the installed app held it, the real bar and any
  Stream Deck behind it; and whatever posted to that port landed in the
  pictures -- the first run published a real Unity project's console error,
  `Plugins: Failed...`, on the emulator. Nothing posts to 39187. The
  single-instance lock is per profile, so the throwaway one starts beside
  the user's.
- **Not LFS, and on a budget.** `.gitattributes` keeps LFS to `Animations/`
  on purpose. Animated clips are WebP rather than GIF -- the LED bloom made the
  Away scene a megabyte as a GIF, 110 KB as WebP -- and screenshots are
  paletted PNG. `make-images.py` fails on anything over 300 KB.
- **An emoji in a heading moves its GitHub anchor**: `## 🚀 Installation` is
  `#-installation` there. Grep for `](#` and `.md#` when you add or change
  one. The page's own anchors ignore emoji, so `docs/index.html` links do not
  move.

The published Artifact is a third rendering and **cannot be the same file**: the
Artifact runtime injects `<!doctype html><html><head>…<body>` at publish time,
so an Artifact source must not carry those tags and a standalone page must.
Regenerating it means stripping the skeleton off `docs/index.html`.

**Numbers in prose go stale silently, and this repository has already shipped
that.** The README claimed "439 tests across 42 files" and a floor of
78/80/80/68 while `vitest.config.ts` actually enforced 79.5/82/81.5/70.5, and it
listed Jira as roadmap-only for a release that shipped Jira. Nothing failed;
the numbers simply became false. So: when you change a threshold, a test count
or a version, grep the **value you are replacing** across the Markdown before
you finish —

```bash
git grep -n "<the old number>" -- '*.md'
```

Raising the coverage floor, for instance, has to reach `vitest.config.ts`, this
file's command table, the README's quality-gates section and the ROADMAP's
coverage section — four places, and only the first one fails a build when it is
wrong. Treat a figure quoted in two places as the same hazard as a duplicated
constant, because it is one.

Three documents are **deliberately not maintained**, and none should be
"corrected" to match the code:

- `Documentation/design-history/` — the pre-implementation design documents.
  They describe intent, and are kept for provenance. Where they and the code
  disagree, the code is right and the document stays as written.
- `AUDIT.md` — a dated snapshot of one audit. Findings get a **status**
  (fixed, deferred, withdrawn, closed-as-documented); the finding text itself
  stays as it was written, because rewriting the evidence destroys the record of
  what was actually wrong.
- `REVIEW-2026-11.md` — the design review of P15a, kept the same way: a
  finding's status moves (fixed, to fix, decision, listed), its text does not.
  Every screen it judged is re-captured by `capture-app.js --screens <dir>`.

## 10. Reference material

`Documentation/private/` holds BUSY Bar's own OpenAPI specification, example app
and AI teaching pack. It is deliberately untracked: useful locally, not ours to
redistribute.

The specification is **no longer one file**. It lives in the firmware repository,
split per tag and merged by their own `scripts/openapi_merge.py`, so refreshing
it means pulling the directory at the release you care about:

```bash
# every path under applications/services/web_server/openapi/ at that tag
curl -sSf "https://raw.githubusercontent.com/busy-app/busybar-firmware/1.2.3/applications/services/web_server/openapi/assets.yaml"
```

`assets.yaml` is the one that matters here: it carries `/api/display/draw`,
`/api/assets/upload` and the element schemas. Worth knowing before you go
looking, because the older single `BUSY Bar HTTP API Docs.yaml` in this folder
is a merged snapshot and its `info.version` (`25.0.0`) is not a firmware
version — it will not tell you which release it describes.
