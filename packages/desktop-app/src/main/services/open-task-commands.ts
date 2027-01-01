import { ArgumentException, ArgumentNullException, ActiveSessionDTO } from '../../shared/dtos';
import { isSessionAction, SessionAction, SessionActionResultDTO, StartAlongsideDTO } from '../../shared/open-tasks';
import { checkOwnWork } from '../../shared/own-work';
import type { TimeTrackingEngine } from '../engine/time-tracking-engine';
import type { SessionEnding } from './session-commands';

type WaitingEngine = Pick<TimeTrackingEngine, 'answerWhichWait' | 'keepRunning' | 'makeWait'>;
type OpenTaskEngine = Pick<TimeTrackingEngine,
  'getOpenSessions' | 'getCurrentSession' | 'pauseSession' | 'resumeSession' | 'setMainSession' | 'startTask' | 'startOwnWork'>;

/** What was asked of a task that is no longer open: nothing, and the window says so. */
const NOT_OPEN: SessionActionResultDTO = { success: false, seconds: 0 };
const DONE: SessionActionResultDTO = { success: true, seconds: 0 };

/**
 * Acts on the one open task a button names, when several are timed. A task
 * stopped somewhere else since the button was drawn answers `success: false`
 * and nothing changes: the button never falls through to another task. A
 * task already as asked -- paused twice, from two windows -- is a success.
 */
export function actOnSession(engine: OpenTaskEngine, ending: SessionEnding, sessionId: unknown, action: unknown): SessionActionResultDTO {
  if (typeof sessionId !== 'string' || !sessionId) throw new ArgumentNullException('sessionId');
  if (!isSessionAction(action)) throw new ArgumentException(`Not something to do with a task: ${String(action)}.`, 'action');
  const target = engine.getOpenSessions().find(session => session.sessionId === sessionId);
  if (!target) return NOT_OPEN;
  return perform(engine, ending, target, action);
}

function perform(engine: OpenTaskEngine, ending: SessionEnding, target: ActiveSessionDTO, action: SessionAction): SessionActionResultDTO {
  const { sessionId } = target;
  // Named only when it is not the main task: pausing or resuming the main one
  // also settles what a past break still holds, as the bar's button does.
  const named = engine.getCurrentSession()?.sessionId === sessionId ? undefined : sessionId;
  switch (action) {
    case 'pause':
      if (target.status === 'TRACKING') engine.pauseSession('user', named);
      return DONE;
    case 'resume':
      if (target.status === 'PAUSED') engine.resumeSession(undefined, named ? { sessionId: named } : {});
      return DONE;
    case 'main':
      engine.setMainSession(sessionId);
      return DONE;
    case 'stop':
    case 'done': {
      const { success, loggedSeconds } = ending.complete(undefined, action === 'done', sessionId);
      return { success, seconds: loggedSeconds };
    }
    case 'discard': {
      const { success, discardedSeconds } = ending.discard(sessionId);
      return { success, seconds: discardedSeconds };
    }
  }
}

/**
 * "Which tasks should wait?", answered in a window: `keepIds` are the open
 * tasks to keep running, none for "All of them". False when it came too late:
 * the other window answered, or that interruption is over. Nothing changed.
 */
export function answerWhichWait(engine: WaitingEngine, interruptionId: unknown, keepIds: unknown): boolean {
  if (typeof interruptionId !== 'string' || !interruptionId) throw new ArgumentNullException('interruptionId');
  if (!Array.isArray(keepIds) || !keepIds.every((id): id is string => typeof id === 'string' && id !== '')) {
    throw new ArgumentException('The answer needs the tasks to keep running, or none.', 'keepIds');
  }
  return engine.answerWhichWait(interruptionId, keepIds);
}

/** "Keep running" and "Pause" on one task during an interruption. False when it came too late, and nothing changed. */
export function setTaskWaits(engine: WaitingEngine, interruptionId: unknown, sessionId: unknown, waits: unknown): boolean {
  if (typeof interruptionId !== 'string' || !interruptionId) throw new ArgumentNullException('interruptionId');
  if (typeof sessionId !== 'string' || !sessionId) throw new ArgumentNullException('sessionId');
  if (typeof waits !== 'boolean') throw new ArgumentException('A task waits, or it does not.', 'waits');
  return waits ? engine.makeWait(interruptionId, sessionId) : engine.keepRunning(interruptionId, [sessionId]).length > 0;
}

/**
 * Starts a task alongside the open ones, which all go on. It becomes the
 * main one. On a task already open, it goes on -- resumed if it was paused --
 * and becomes the main one.
 */
export function startAlongside(engine: OpenTaskEngine, start: unknown): ActiveSessionDTO {
  const { taskId, own } = (start ?? {}) as { [K in keyof StartAlongsideDTO]: unknown };
  const options = { alongside: true };
  if (typeof taskId === 'string' && taskId) return engine.startTask(taskId, false, undefined, undefined, undefined, options);
  const work = checkOwnWork(own);
  if (!work) throw new ArgumentException('Starting alongside needs a task, or work of your own with a name.', 'start');
  return engine.startOwnWork(work, options);
}
