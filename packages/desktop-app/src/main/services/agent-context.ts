import { ActiveSessionDTO, ProjectDTO, ScheduleSettingsDTO, TaskDTO, UndoStateDTO, UserMode, WeekChangeDTO, WorklogDTO } from '../../shared/dtos';
import { AgentAnswer, AgentDuration, AgentErrorCode } from '../../shared/agent-protocol';
import type { LunchHours } from '../../shared/schedule-defaults';
import { closedWeekWarning, isInClosedWeek } from '../../shared/closed-week';
import { localDateKey } from '../../shared/local-date';
import { formatHoursAndMinutes } from '../../shared/time-format';
import { InterruptionToPlaceDTO } from '../../shared/interruption';
import { OwnWork } from '../../shared/own-work';
import { ManualWorklogDTO, WorklogCorrectionDTO } from '../../shared/worklog-correction';

/*
 * What the agent's commands share: the sources they read, the window's own
 * commands they call, and how an answer is worded. `AgentService` runs the
 * commands; each group beyond the timer has a file of its own.
 */

/** An answer the agent cannot have: its code says why, its message what to do. */
export class AgentRefusal extends Error {
  constructor(public readonly code: AgentErrorCode, message: string) {
    super(message);
    this.name = 'AgentRefusal';
  }
}

/** What the agent's answers read: what the window reads, through main's own readers. */
export interface AgentReadSources {
  session(): ActiveSessionDTO | null;
  /** Every task open, the main one first; during an interruption, those beside it. */
  openSessions(): ActiveSessionDTO[];
  worklogsOn(dateKey: string): WorklogDTO[];
  worklogsBetween(fromKey: string, toKey: string): WorklogDTO[];
  toPlace(): InterruptionToPlaceDTO[];
  /** The working hours, for Check my week's gaps; null leaves them out. */
  schedule(): ScheduleSettingsDTO | null;
  /** Changes made after the week of `monday` closed; null for a week still open. */
  weekChanges(monday: string): WeekChangeDTO[] | null;
  /** The active provider's name, as the window says it: "Jira". */
  providerName(): string;
  isWorkingDay(dateKey: string): boolean;
  /** Every task the lists hold, and the user's own work. */
  listedTasks(): TaskDTO[];
  ownTasks(): TaskDTO[];
  projects(): ProjectDTO[];
  now?(): Date;
}

/**
 * What the agent shares with the window's own handlers: each does the work
 * and tells the window about it, so neither side has a copy to forget.
 */
export interface AgentDesk {
  /** The Monday of the last week closed, or null: a change there asks first (`isInClosedWeek`). */
  lastWeekClosed?(): string | null;
  interruptions?: {
    /** Starts one, as a click does: every running task waits. */
    start(): void;
    rename(id: string, name: string): void;
    /** "Keep running" and "Pause" on one task. False when nothing changed. */
    setWaits(interruptionId: string, sessionId: string, waits: boolean): boolean;
    place(id: string, taskId: string): void;
    keepOff(id: string): void;
    discard(id: string): boolean;
  };
  day?: {
    mode(): UserMode;
    chooseMode(mode: UserMode): void;
    lunchHours(): LunchHours;
    /** The keys of the tasks the stand-up's end starts again; null when it is not being timed. */
    standupReturns(): string[] | null;
    joinStandup(): void;
    /** End my day, without the computer: nothing here can shut it down. */
    end(): void;
  };
  /** Tries the failed sends again; `refused` is how many never can be. */
  sendAgain?(): { requeued: number; refused: number };
  /** The window's edits of an entry, each with Undo. */
  entries?: {
    /** The entries a code names: one, unless it is unknown or shared. */
    find(code: string): WorklogDTO[];
    add(entry: ManualWorklogDTO): WorklogDTO;
    correct(id: string, correction: WorklogCorrectionDTO): WorklogDTO;
    move(id: string, taskId: string): WorklogDTO;
    split(id: string, split: { atUtc: string; taskId: string }): { first: WorklogDTO; second: WorklogDTO };
    remove(id: string): void;
    /** Whether the provider has this entry and cannot change it from here. */
    providerKeeps(id: string): boolean;
  };
  undo?: {
    /** The action that can still be undone, or null. */
    current(): UndoStateDTO | null;
    run(): boolean;
  };
}

/**
 * What the agent's writes call: the commands a click, a bar press or a deck
 * key reach, never a rule of the agent's own (AGENT-INTERFACE.md §6).
 */
export interface AgentActions extends AgentDesk {
  /** `engine.startTask`: a switch when a task runs, as the window's picker. */
  startTask(taskId: string, title: string): void;
  /** Starts it and stops nothing; one already open goes on, as the main task. */
  startAlongside(taskId: string): void;
  /** Work of the user's own, as the picker starts it. */
  startOwn(work: OwnWork): void;
  /** The task that work would take up: the same name in the same project. */
  findOwn(work: OwnWork): TaskDTO | null;
  makeMain(sessionId: string): void;
  isInterrupted(): boolean;
  /**
   * The window's Stop, Done and Discard, with Undo: `SessionEnding`. Named
   * here rather than imported so the agent's client, whose tests load this
   * file, does not type-check the engine and the driver behind it.
   */
  ending: {
    complete(comment?: string, markDone?: boolean, sessionId?: string): { success: boolean; loggedSeconds: number };
    discard(sessionId?: string): { success: boolean; discardedSeconds: number };
  };
  /** Without a session, the pause button's; with one, that task alone. */
  pause(sessionId?: string): void;
  resume(sessionId?: string): void;
}

/** What a group of commands is given by `AgentService`: how it reads, acts and answers. */
export interface AgentContext {
  readonly sources: AgentReadSources;
  /** @throws AgentRefusal when nothing can be changed from here. */
  actions(): AgentActions;
  answer<T>(text: string, data: T): AgentAnswer<T>;
  describeNow(): string;
  nowData(): object;
  /** The open task of that key or id, never another one. */
  openTask(name: string): ActiveSessionDTO;
  findTask(name: string): TaskDTO;
  resolveDay(name: string): string;
}

/** What every undoable change says after it. */
export const UNDO_THEN_SENT = 'The user can undo it in SprintTicker for ten seconds; after that it is sent.';
export const UNDO_ONLY = 'The user can undo it in SprintTicker for ten seconds.';
export const STAYS_HERE = `${UNDO_ONLY} It stays in SprintTicker.`;
export const ASK_THEN_CONFIRM = 'Ask the user, then call again with confirmed.';

/**
 * What becomes of the time a change just logged: sent once Undo has passed,
 * or kept here -- the user's own work, or too short for the provider. Read
 * from the offer itself, as the Undo bar does.
 */
export function afterUndo(actions: AgentActions): string {
  const outcome = actions.undo?.current()?.outcome ?? 'sent';
  return outcome === 'sent' ? UNDO_THEN_SENT : STAYS_HERE;
}

/** One group of `AgentActions`, or the refusal an app without it gives. */
export function need<T>(part: T | undefined): T {
  if (!part) throw new AgentRefusal('refused', 'SprintTicker cannot do this from here.');
  return part;
}

/**
 * Time in a week already closed changes only once the user said yes, as the
 * window warns first (2026-11-09): its timesheet may be in.
 */
export function askForClosedWeek(context: AgentContext, confirmed: boolean, ...startsUtc: string[]): void {
  const closed = context.actions().lastWeekClosed?.() ?? null;
  if (confirmed || !startsUtc.some(start => isInClosedWeek(start, closed))) return;
  throw new AgentRefusal('needs-confirmation', `${closedWeekWarning(context.sources.providerName())} ${ASK_THEN_CONFIRM}`);
}

/** The random part an id ends with (`createId`), and how much of it names a row. */
const RANDOM_PART = /_([0-9a-f]{8})-[0-9a-f-]+$/;
const CODE_CHARS = 6;

/**
 * The short code that names a row in an answer: the start of its id's random
 * part -- never its timestamp, which rows of one minute share, nor a place in
 * a list, which the next change moves. An id of another form is its own code.
 */
export function codeOf(id: string): string {
  return RANDOM_PART.exec(id)?.[1].slice(0, CODE_CHARS) ?? id;
}

/** Whether what was typed names that row: its code, or its whole id. */
export function isCodeOf(typed: string, id: string): boolean {
  return typed === id || typed.toLowerCase() === codeOf(id).toLowerCase();
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function duration(seconds: number): AgentDuration {
  return { seconds, text: formatHoursAndMinutes(seconds) };
}

export function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** `14:05`, local. */
export function clock(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `2026-11-12T14:05:00+01:00`: local, with its offset (AGENT-INTERFACE.md §4). */
export function localIso(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return `${localDateKey(date)}T${clock(date)}:${pad(date.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function dayAndClock(utc: string): string {
  const date = new Date(utc);
  return `${localDateKey(date)} ${clock(date)}`;
}
