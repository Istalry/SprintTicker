import { ArgumentException, ArgumentNullException, ActiveSessionDTO } from '../../shared/dtos';
import { isSessionAction, SessionAction, SessionActionResultDTO, StartAlongsideDTO } from '../../shared/open-tasks';
import { checkOwnWork } from '../../shared/own-work';
import type { TimeTrackingEngine } from '../engine/time-tracking-engine';
import type { SessionEnding } from './session-commands';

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
