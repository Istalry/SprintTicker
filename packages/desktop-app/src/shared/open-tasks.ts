import type { Span } from './day-gaps';
import type { ActiveSessionDTO } from './dtos';
import { isAdHocSession } from './interruption';
import type { OwnWork } from './own-work';

/**
 * Several tasks timed at once, as the windows show them and act on them.
 * Shared so the main window and the mini timer list the same tasks in the
 * same order, and main checks the actions they may ask for.
 */

/** How many open tasks a window shows before "Show N more", the main one counted. */
export const OPEN_TASKS_SHOWN = 5;

/** What a button beside an open task does to it. */
export const SESSION_ACTIONS = ['pause', 'resume', 'main', 'stop', 'done', 'discard'] as const;
export type SessionAction = (typeof SESSION_ACTIONS)[number];

export const isSessionAction = (value: unknown): value is SessionAction =>
  (SESSION_ACTIONS as readonly unknown[]).includes(value);

/** What came of it. */
export interface SessionActionResultDTO {
  /** False when that task was no longer open: nothing was done, to it or to another. */
  success: boolean;
  /** The time logged by a stop, or thrown away by a discard; 0 otherwise. */
  seconds: number;
}

/** A task to start alongside: a listed one, or work of the user's own. */
export interface StartAlongsideDTO {
  taskId?: string;
  own?: OwnWork;
}

/** What a sentence calls an open task: its key, or its title where the key is every such task's. */
export function openTaskName(session: ActiveSessionDTO): string {
  return isAdHocSession(session) ? session.taskTitle : session.taskKey;
}

const runningFirst = (tasks: readonly ActiveSessionDTO[]): ActiveSessionDTO[] =>
  [...tasks.filter(s => s.status === 'TRACKING'), ...tasks.filter(s => s.status !== 'TRACKING')];

/**
 * The open tasks beside the one shown, the running ones first and then the
 * paused ones, each group in the order main gives them. During an
 * interruption, the ones kept running beside it: the ones it holds are not
 * timed, and come back with its end.
 */
export function openTasksBeside(shown: ActiveSessionDTO | null, open: readonly ActiveSessionDTO[]): ActiveSessionDTO[] {
  if (!shown) return [];
  if (shown.interruption) return open.filter(session => session.status === 'TRACKING');
  return runningFirst(open.filter(session => session.sessionId !== shown.sessionId));
}

/**
 * The time every open task covers, and the interruption that runs: none of it
 * is a gap in the day. All of them, the ones an interruption holds too: read
 * from the one shown alone, a morning timed on the task beside it was "not
 * timed". A task beside ends at its pause.
 */
export function openSpans(shown: ActiveSessionDTO | null, open: readonly ActiveSessionDTO[], nowMs: number): Span[] {
  const beside = open.filter(session => session.sessionId !== shown?.sessionId);
  return [
    ...(shown ? [{ startMs: Date.parse(shown.startTimeUtc), endMs: nowMs }] : []),
    ...beside.map(session => ({
      startMs: Date.parse(session.startTimeUtc),
      endMs: session.status === 'PAUSED' && session.lastPauseStartUtc ? Date.parse(session.lastPauseStartUtc) : nowMs
    }))
  ];
}

/** An open task during an interruption: held by it, kept running, or paused by the user before it. */
export type DuringInterruption = 'waiting' | 'running' | 'paused';
export interface TaskDuringInterruption {
  task: ActiveSessionDTO;
  is: DuringInterruption;
}

function whatItDoes(task: ActiveSessionDTO): TaskDuringInterruption {
  return { task, is: task.status === 'TRACKING' ? 'running' : task.waits ? 'waiting' : 'paused' };
}

/**
 * Every open task while an interruption runs, the main one first and the ones
 * the user had paused last. Empty without one. Not the running ones first: a
 * row must stay where it is when its button is pressed, or the next click
 * lands on another task and the keyboard loses its place.
 */
export function tasksDuringInterruption(shown: ActiveSessionDTO | null, open: readonly ActiveSessionDTO[]): TaskDuringInterruption[] {
  if (!shown?.interruption) return [];
  const [main, ...others] = open.map(whatItDoes);
  return main ? [main, ...others.filter(row => row.is !== 'paused'), ...others.filter(row => row.is === 'paused')] : [];
}
