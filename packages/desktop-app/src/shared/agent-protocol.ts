/**
 * What an AI agent may ask SprintTicker, and how it is answered
 * (`Documentation/AGENT-INTERFACE.md`).
 *
 * The one file the agent's client (`packages/agent-cli`: the command-line
 * tool and the MCP server) imports, as the Stream Deck plugin imports
 * `deck-protocol.ts` alone: a message shape kept in two places would drift
 * with nothing failing. So nothing here imports anything, and every rule --
 * which day "yesterday" is, the totals, the words of an answer -- stays in
 * the app; the client forwards and prints.
 */

/** Raised when an answer's shape changes: the client names the version it reads. */
export const AGENT_PROTOCOL_VERSION = 1;

/** Each command is a POST to this prefix and its name: `/api/v1/agent/day`. */
export const AGENT_API_PREFIX = '/api/v1/agent/';

/** The local API's port, as `LOCAL_API_PORT` in `deck-protocol.ts`; repeated so the client imports this file alone. */
export const AGENT_DEFAULT_PORT = 39123;

/** Where the client reads the token: its environment, set by the agent's configuration. */
export const AGENT_TOKEN_ENV = 'SPRINTTICKER_TOKEN';

/** Moves the client to another port: the checks that run a second app beside the user's. */
export const AGENT_PORT_ENV = 'SPRINTTICKER_PORT';

/** The words a day can be named by, besides `YYYY-MM-DD`; resolved in the app, on its clock. */
export const AGENT_DAY_WORDS = ['today', 'yesterday', 'last-working-day'] as const;

/** The words a week can be named by, besides any of its days. */
export const AGENT_WEEK_WORDS = ['this-week', 'last-week'] as const;

export type AgentParamType = 'string' | 'boolean';

export interface AgentParamSpec {
  type: AgentParamType;
  description: string;
  required?: boolean;
  /** Given by its name only, `--task MG-12`: loose words on the command line are never read as it. */
  named?: boolean;
  /** What its value is, where its name does not say: `--from <time>`. */
  value?: string;
}

export interface AgentCommandSpec {
  /** The route and the command-line verb: `day`. */
  name: string;
  /** The MCP tool: `get_day`. */
  tool: string;
  /** What it answers or does, for the tool's description and `--help`. */
  description: string;
  /** Changes something: an MCP host shows it as such, and asks the user before calling it. */
  writes: boolean;
  /** Loses or ends something for good once Undo has passed: an MCP host may ask the user more firmly. */
  destructive?: boolean;
  /** Named parameters, in the order the command line takes them positionally. */
  params: Record<string, AgentParamSpec>;
}

const DAY_PARAM: AgentParamSpec = {
  type: 'string',
  description: `The day: ${AGENT_DAY_WORDS.join(', ')}, or YYYY-MM-DD. Today when left out.`
};
const WEEK_PARAM: AgentParamSpec = {
  type: 'string',
  description: `The week: ${AGENT_WEEK_WORDS.join(', ')}, or any of its days (${AGENT_DAY_WORDS.join(', ')}, YYYY-MM-DD). This week when left out.`
};

const OPEN_TASK_PARAM: AgentParamSpec = {
  type: 'string',
  named: true,
  description: 'Which open task: its key (MG-12), or its id when two share the key. Needed when several tasks are open: without it nothing changes, and they are listed. During an interruption, leave it out to act on the interruption.'
};

const INTERRUPTION_PARAM: AgentParamSpec = {
  type: 'string',
  named: true,
  value: 'code',
  description: 'Which interruption that waits to be placed: its code, from get_to_place. Needed when several wait, or while one runs: without it nothing changes, and they are listed.'
};

const ENTRY_PARAM: AgentParamSpec = {
  type: 'string',
  required: true,
  description: 'The entry: its code, from get_day with codes.'
};

const CLOCK_PARAM: Pick<AgentParamSpec, 'type' | 'named' | 'value'> = { type: 'string', named: true, value: 'time' };

/** What a command that loses time, or ends something, waits for: the user's own yes. */
const confirmedParam = (what: string): AgentParamSpec => ({
  type: 'boolean',
  description: `True once the user said yes to ${what}. Without it nothing changes, and the answer says what would.`
});

/** Every command, in the order `--help` and `tools/list` show them. */
export const AGENT_COMMANDS: readonly AgentCommandSpec[] = [
  {
    name: 'now',
    tool: 'get_running',
    description: 'What is being timed now: each task open, running or paused, its time so far, which one is the main task, and an interruption with what it holds.',
    writes: false,
    params: {}
  },
  {
    name: 'day',
    tool: 'get_day',
    description: "One day's time entries in the order worked, the day's total, each task's share, and whether they reached the provider (Jira, OpenProject...). Use it for \"what did I do yesterday?\".",
    writes: false,
    params: {
      day: DAY_PARAM,
      codes: { type: 'boolean', description: 'True to show beside each entry the code that names it, for correct, move, split and delete.' }
    }
  },
  {
    name: 'week',
    tool: 'get_week',
    description: 'A week as a timesheet: time per day, per project and per task, what the provider holds, and interruptions still to place.',
    writes: false,
    params: { week: WEEK_PARAM }
  },
  {
    name: 'check',
    tool: 'check_week',
    description: "Check my week: everything in a week to look at -- interruptions to place, entries not sent or refused, untracked gaps in working hours, overlaps, and changes made after the week closed.",
    writes: false,
    params: { week: WEEK_PARAM }
  },
  {
    name: 'to-place',
    tool: 'get_to_place',
    description: 'Interruptions that ended and wait to be placed on a task, or kept off the provider, each with the code that names it.',
    writes: false,
    params: {}
  },
  {
    name: 'tasks',
    tool: 'find_tasks',
    description: "Finds tasks by key or by words of their title, the user's own work included. Use it to get a task's key before starting it.",
    writes: false,
    params: { search: { type: 'string', description: 'A key (MG-12) or words of the title.', required: true } }
  },
  {
    name: 'start',
    tool: 'start_task',
    description: 'Starts timing a task, by its key (MG-12) or its id from find_tasks. With a task running, switches to it: the main task stops and its time is logged. With alongside, nothing stops and the tasks are timed together: use it only when the user asked for both at once. Refused during an interruption. The user can undo a stop in SprintTicker for ten seconds.',
    writes: true,
    params: {
      task: { type: 'string', description: 'The task\'s key, or its id when several tasks share the key (the user\'s own work).', required: true },
      alongside: { type: 'boolean', description: 'True to keep every running task running, and time this one beside them.' }
    }
  },
  {
    name: 'stop',
    tool: 'stop_task',
    description: 'Stops the task being timed and logs its time, which is sent to the provider after ten seconds the user can undo in SprintTicker. During an interruption, ends the interruption and takes up again the tasks it paused.',
    writes: true,
    params: {
      note: { type: 'string', description: 'The entry\'s note, shown at the provider. Left out, SprintTicker writes its own.' },
      task: OPEN_TASK_PARAM
    }
  },
  {
    name: 'done',
    tool: 'mark_done',
    description: 'Stops the task being timed, logs its time, and marks the task done at the provider (Jira, OpenProject). Ask the user first, then call it with confirmed: without it, nothing happens.',
    writes: true,
    params: { confirmed: { type: 'boolean', description: 'True once the user said yes to marking the task done.' }, task: OPEN_TASK_PARAM }
  },
  {
    name: 'pause',
    tool: 'pause_task',
    description: 'Pauses the task being timed; nothing is logged.',
    writes: true,
    params: { task: OPEN_TASK_PARAM }
  },
  {
    name: 'resume',
    tool: 'resume_task',
    description: 'Resumes the paused task.',
    writes: true,
    params: { task: OPEN_TASK_PARAM }
  },
  {
    name: 'main',
    tool: 'make_main_task',
    description: 'Makes an open task the main one: the task the BUSY Bar shows. Every task keeps its time, and a paused one stays paused. Refused during an interruption.',
    writes: true,
    params: { task: { type: 'string', description: 'The open task: its key (MG-12), or its id when two share the key.', required: true } }
  },
  {
    name: 'start-own',
    tool: 'start_own_work',
    description: "Starts work of the user's own, which is in no list of Jira or OpenProject: its time stays in SprintTicker. The same name in the same project is the same task. With a task running, switches to it: the main task stops and its time is logged. Refused during an interruption.",
    writes: true,
    params: {
      name: { type: 'string', description: 'What the work is called.', required: true },
      project: { type: 'string', named: true, description: "A project of the user's own, made when none has that name. Left out, it is their own work with no project." },
      note: { type: 'string', named: true, description: "The entry's note, kept until the work stops." }
    }
  },
  {
    name: 'discard',
    tool: 'discard_running',
    description: 'Stops the task being timed, or the interruption, and throws its time away: nothing is logged or sent. Ask the user first, then call it with confirmed: without it, nothing happens and the answer says how much time would be lost. Can be undone for ten seconds.',
    writes: true,
    destructive: true,
    params: {
      confirmed: confirmedParam('losing the time'),
      task: OPEN_TASK_PARAM,
      interruption: { ...INTERRUPTION_PARAM, description: 'An interruption that waits to be placed, by its code from get_to_place. Left out, it is never one of those: the command acts on what is timed now.' }
    }
  },
  {
    name: 'interrupt',
    tool: 'start_interruption',
    description: 'Starts an interruption now, such as a call: every running task waits, and goes on when it is stopped (stop_task). Its time waits to be placed on a task. Refused while another interruption runs.',
    writes: true,
    params: { name: { type: 'string', description: 'What it is about: "Call with Marc". Left out, it gets a name with its time.' } }
  },
  {
    name: 'name',
    tool: 'name_interruption',
    description: 'Names the interruption that runs, or one that waits to be placed.',
    writes: true,
    params: {
      name: { type: 'string', description: 'What it is about: "Call with Marc".', required: true },
      interruption: { ...INTERRUPTION_PARAM, description: 'One that waits to be placed, by its code from get_to_place. Left out, it is the one that runs, or the only one that waits.' }
    }
  },
  {
    name: 'keeps',
    tool: 'keep_running',
    description: 'During an interruption, lets a task that waits run through it, counted from its beginning. A task the user had paused before stays paused.',
    writes: true,
    params: { task: { type: 'string', description: 'The open task: its key (MG-12), or its id.', required: true } }
  },
  {
    name: 'waits',
    tool: 'make_wait',
    description: 'During an interruption, pauses a task that runs through it, until the interruption ends.',
    writes: true,
    params: { task: { type: 'string', description: 'The open task: its key (MG-12), or its id.', required: true } }
  },
  {
    name: 'place',
    tool: 'place_interruption',
    description: 'Logs an interruption that waits to be placed on a task; it is sent to the provider after ten seconds the user can undo. Refused on a task that ran through it and has those minutes already.',
    writes: true,
    params: {
      task: { type: 'string', description: 'The task its time goes to: its key (MG-12), or its id from find_tasks.', required: true },
      interruption: INTERRUPTION_PARAM,
      confirmed: confirmedParam('changing a week already closed')
    }
  },
  {
    name: 'keep-off',
    tool: 'keep_interruption_off',
    description: 'Keeps an interruption that waits to be placed in SprintTicker, as work of the user\'s own: its time is never sent. It cannot be undone.',
    writes: true,
    params: { interruption: INTERRUPTION_PARAM }
  },
  {
    name: 'add-time',
    tool: 'add_time',
    description: 'Adds time nobody timed, as an entry on a task, sent to the provider after ten seconds the user can undo. Asks first, by a refusal, when the entry overlaps another or its week is closed.',
    writes: true,
    params: {
      task: { type: 'string', description: 'The task: its key (MG-12), or its id from find_tasks.', required: true },
      from: { ...CLOCK_PARAM, required: true, description: 'When it starts, as the clock shows it: 09:30.' },
      to: { ...CLOCK_PARAM, required: true, description: 'When it ends, the same day: 10:45, or 24:00 for midnight.' },
      day: { ...DAY_PARAM, named: true },
      note: { type: 'string', named: true, description: "The entry's note, shown at the provider." },
      confirmed: confirmedParam('the overlap or the closed week the answer named')
    }
  },
  {
    name: 'correct',
    tool: 'correct_entry',
    description: 'Changes the start, the end or the note of an entry, and keeps what is not given. One already sent is corrected at the provider too, after ten seconds the user can undo. Asks first, by a refusal, when it would overlap another or its week is closed.',
    writes: true,
    params: {
      code: ENTRY_PARAM,
      from: { ...CLOCK_PARAM, description: 'The new start, on the same day: 09:30. Left out, it stays.' },
      to: { ...CLOCK_PARAM, description: 'The new end, on the same day: 10:45. Left out, it stays.' },
      note: { type: 'string', named: true, description: 'The new note. Left out, it stays.' },
      confirmed: confirmedParam('the overlap or the closed week the answer named')
    }
  },
  {
    name: 'move',
    tool: 'move_entry',
    description: 'Moves an entry to another task: at the provider it is deleted from the first and made on the second, after ten seconds the user can undo.',
    writes: true,
    params: {
      code: ENTRY_PARAM,
      task: { type: 'string', description: 'The task it goes to: its key (MG-12), or its id from find_tasks.', required: true },
      confirmed: confirmedParam('the overlap or the closed week the answer named')
    }
  },
  {
    name: 'split',
    tool: 'split_entry',
    description: 'Cuts an entry in two at a time: what comes after goes to another task, for a switch the user forgot. Can be undone for ten seconds.',
    writes: true,
    params: {
      code: ENTRY_PARAM,
      at: { type: 'string', value: 'time', description: 'Where to cut, as the clock shows it: 10:30.', required: true },
      task: { type: 'string', description: 'The task the time after it goes to: its key (MG-12), or its id from find_tasks.', required: true },
      confirmed: confirmedParam('the overlap or the closed week the answer named')
    }
  },
  {
    name: 'delete',
    tool: 'delete_entry',
    description: 'Deletes an entry, here and at the provider. Ask the user first, then call it with confirmed: without it, nothing happens and the answer shows the entry. Can be undone for ten seconds.',
    writes: true,
    destructive: true,
    params: { code: ENTRY_PARAM, confirmed: confirmedParam('deleting this entry') }
  },
  {
    name: 'lunch',
    tool: 'start_lunch',
    description: "Starts the user's lunch: every running task is paused, and an interruption or the stand-up ends. Outside the lunch hours SprintTicker ends it again by itself.",
    writes: true,
    params: {}
  },
  {
    name: 'away',
    tool: 'go_away',
    description: 'Says the user is away from the desk. It pauses nothing: what runs goes on.',
    writes: true,
    params: {}
  },
  {
    name: 'back',
    tool: 'come_back',
    description: 'Ends lunch or away. What lunch paused stays paused until it is resumed (resume_task); the answer names it.',
    writes: true,
    params: {}
  },
  {
    name: 'stand-up',
    tool: 'join_stand_up',
    description: 'Times the daily stand-up. The tasks that run are stopped and logged, and start again when it is stopped (stop_task). Refused during an interruption.',
    writes: true,
    params: {}
  },
  {
    name: 'end-day',
    tool: 'end_day',
    description: "Ends the user's day: stops and logs every open task. Ask the user first, then call it with confirmed: without it, nothing happens and the answer lists what it would stop. Can be undone for ten seconds; it never shuts the computer down.",
    writes: true,
    params: { confirmed: confirmedParam('ending the day') }
  },
  {
    name: 'send-again',
    tool: 'send_again',
    description: 'Tries again to send the entries that failed to reach the provider. One the provider refused for good is not sent again: move it to another task.',
    writes: true,
    params: {}
  },
  {
    name: 'undo',
    tool: 'undo_last',
    description: 'Takes back the last action that can be undone, made here or in the window, within ten seconds of it: a stop, a task marked done, a discard, a correction. The answer names it. Use it only when the user asked to take something back.',
    writes: true,
    params: {}
  }
];

/** The command named `name`, by its verb or its MCP tool; undefined for neither. */
export function agentCommand(name: string): AgentCommandSpec | undefined {
  return AGENT_COMMANDS.find(c => c.name === name || c.tool === name);
}

/** A request's body: the command's parameters by name. */
export type AgentRequest = Record<string, string | boolean | undefined>;

/** An answer: the text written for a reader, and the same answer as data. */
export interface AgentAnswer<T = unknown> {
  protocol: number;
  /** When the app read it, local with its offset. */
  readAt: string;
  /** What to show or say: the window's own words and figures. */
  text: string;
  data: T;
}

export type AgentErrorCode =
  | 'off'
  | 'unauthorized'
  | 'invalid-request'
  | 'not-found'
  | 'refused'
  | 'needs-confirmation';

export interface AgentError {
  protocol: number;
  error: AgentErrorCode;
  message: string;
}

/** A duration as both the agent and a reader need it: no adding up left to do. */
export interface AgentDuration {
  seconds: number;
  /** `1h 05m`, as the window writes it. */
  text: string;
}
