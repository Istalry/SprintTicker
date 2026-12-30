import type { ActiveSessionDTO } from './dtos';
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

/**
 * The open tasks beside the main one, the running ones first and then the
 * paused ones, each group in the order main gives them. None during an
 * interruption: the ones it holds come back with it.
 */
export function openTasksBeside(main: ActiveSessionDTO | null, open: readonly ActiveSessionDTO[]): ActiveSessionDTO[] {
  if (!main || main.interruption) return [];
  const others = open.filter(session => session.sessionId !== main.sessionId);
  return [...others.filter(s => s.status === 'TRACKING'), ...others.filter(s => s.status !== 'TRACKING')];
}
