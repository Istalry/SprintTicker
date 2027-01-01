# sprintticker, for AI agents

The command and the MCP server through which an AI agent -- Claude Code,
Claude desktop -- asks the running SprintTicker app what the user worked on.
The design is [AGENT-INTERFACE.md](../../Documentation/AGENT-INTERFACE.md);
the routes it calls are in [API.md](../../Documentation/API.md#the-ai-agents-routes).

It reads nothing itself: every command is a POST to the app on
`127.0.0.1:39123`, and the app writes the answer, figures and words
included. With the app closed it says so and exits 3; it never opens the
database file.

## Turning it on

In SprintTicker, **Settings › Data › AI agents**: switch it on, then paste
the line it shows into a terminal for Claude Code, or its entry into
Claude desktop's `claude_desktop_config.json`. Both carry the token, as
`SPRINTTICKER_TOKEN`, and this machine's paths.

The installer carries the bundle as `resources/agent/sprintticker.mjs`,
run by `SprintTicker.exe` under `ELECTRON_RUN_AS_NODE`, and
`sprintticker.cmd` beside it (`launcher/`), so nothing else is installed.

## The command

```bash
sprintticker now
sprintticker day yesterday
sprintticker day last-working-day --json
sprintticker week last-week
sprintticker check
sprintticker to-place
sprintticker tasks lantern glow
sprintticker start MG-12
sprintticker start MG-13 --alongside      # stops nothing
sprintticker stop "Pairing with Rin"
sprintticker stop --task MG-12 "Pairing with Rin"
sprintticker done --confirmed
sprintticker pause
sprintticker interrupt "Call with Marc"
sprintticker place MG-12                  # the interruption that waits
sprintticker day --codes                  # names each entry, for the next four
sprintticker correct 3fa9c1 --to 10:45
sprintticker move 3fa9c1 MG-13
sprintticker split 3fa9c1 10:15 MG-13
sprintticker delete 3fa9c1 --confirmed
sprintticker add-time MG-12 --from 09:00 --to 09:45
sprintticker lunch
sprintticker end-day --confirmed
sprintticker undo
sprintticker --help                       # every command
```

Each command takes its parameters in order, or as `--name value`; `--json`
prints the whole answer. Exit codes: 0 answered, 1 refused (access off, a
wrong token, a day that is not one, a command that needs `--confirmed`,
several tasks open and none named), 2 not understood, 3 SprintTicker not
running.

With several tasks open, `stop`, `done`, `pause` and `resume` need `--task`:
without it they change nothing and list the tasks. The words after `stop`
are always its note, never a task.

`--confirmed` means the user said yes. `done`, `discard`, `delete` and
`end-day` always need it. A correction needs it in a closed week, or when it
makes two entries overlap. Without it nothing changes, and the answer says
what would happen.

## The MCP server

`sprintticker mcp` speaks MCP over stdio: the same commands as tools
(`get_day`, `start_task`, `correct_entry`…, all listed in
[AGENT-INTERFACE.md](../../Documentation/AGENT-INTERFACE.md#3-the-commands)),
each returning the app's text, and its JSON as structured content. The two
that lose time, `discard_running` and `delete_entry`, are marked destructive.
No SDK: newline-delimited JSON-RPC, in `src/mcp.ts`.

## Building and testing

```bash
pnpm agent:build   # dist/sprintticker.mjs, one file, Node 24
pnpm test:agent    # against the app's real local server and agent routes
```

It imports `desktop-app/src/shared/agent-protocol.ts` and nothing else of
the app -- an ESLint error otherwise -- so no rule an answer needs can drift
into it.
