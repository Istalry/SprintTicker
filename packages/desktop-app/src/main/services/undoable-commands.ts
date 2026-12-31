import type Database from 'better-sqlite3';
import type { TimeTrackingEngine } from '../engine/time-tracking-engine';
import type { DisplayRenderer } from '../hardware/display-renderer';
import type { WorklogRecord, WorklogRepository } from '../db/repositories/worklog-repository';
import type { WorklogCorrectionService } from './worklog-correction-service';
import { RestorePoint, RowScope } from '../db/restore-point';
import { UndoService } from './undo-service';
import { completeSession, SessionEnding } from './session-commands';
import type { ActiveSessionDTO } from '../../shared/dtos';
import { undoLabel } from '../../shared/words';
import { formatHoursAndMinutes } from '../../shared/time-format';
import { ManualWorklogDTO, WorklogCorrectionDTO, WorklogSplitDTO, WorklogTarget } from '../../shared/worklog-correction';
import { createId, IdPrefix } from '../db/id-generator';

/** What an undoable command reaches. */
export interface UndoableDeps {
  db: Database.Database;
  undo: UndoService;
  engine: Pick<TimeTrackingEngine, 'getCurrentSession' | 'getOpenSessions' | 'stopSession' | 'discardSession' | 'resumeAfterUndo'> &
    Partial<Pick<TimeTrackingEngine, 'isInterrupted'>>;
}

/** Every session open now: the interruption's view, when one runs, and the sessions themselves. */
function openIds(engine: Pick<TimeTrackingEngine, 'getCurrentSession' | 'getOpenSessions'>): string[] {
  const ids = engine.getOpenSessions().map(session => session.sessionId);
  const current = engine.getCurrentSession();
  return current && !ids.includes(current.sessionId) ? [current.sessionId, ...ids] : ids;
}

/** The session a command addresses: the current one -- main, or the interruption -- unless it names another. */
function addressed(deps: UndoableDeps, sessionId?: string): ActiveSessionDTO | null {
  const current = deps.engine.getCurrentSession();
  if (!sessionId || current?.sessionId === sessionId) return current;
  return deps.engine.getOpenSessions().find(session => session.sessionId === sessionId) ?? null;
}

/**
 * Makes a held Stop, Discard or End my day final once a session starts that
 * its undo did not leave open: undoing it then would put a session back
 * under work the user has moved on to.
 *
 * The tasks running beside the one stopped are not new ones, nor is the task
 * an interruption held, which its Stop resumes (2026-11-16). The engine's
 * listeners hear every tick of theirs, so without that a Stop would be final
 * within a second whenever another task runs.
 */
export function finalizeUndoOnStart(
  engine: Pick<TimeTrackingEngine, 'subscribe' | 'getCurrentSession' | 'getOpenSessions'>,
  undo: UndoService
): () => void {
  return engine.subscribe(() => {
    const kind = undo.currentKind();
    if (kind !== 'stop' && kind !== 'discard' && kind !== 'end-day') return;
    const left = undo.currentLeavesOpen();
    if (openIds(engine).some(id => !left.includes(id))) undo.commitPending();
  });
}

/**
 * The rows a session's end writes: the session, its task, its worklogs and
 * their sends -- and, for an interruption, its fragment (whose id is the
 * session id of its view).
 */
function sessionScopes(sessionId: string, taskId: string): RowScope[] {
  return [
    { table: 'interruptions', where: 'id = ?', params: [sessionId] },
    { table: 'active_sessions', where: 'id = ?', params: [sessionId] },
    { table: 'tasks', where: 'id = ?', params: [taskId] },
    { table: 'worklogs', where: 'session_id = ?', params: [sessionId] },
    {
      table: 'worklog_sync_queue',
      where: 'worklog_id IN (SELECT id FROM worklogs WHERE session_id = ?)',
      params: [sessionId]
    }
  ];
}

/**
 * The sessions an interruption held, which its end now resumes (2026-11-16):
 * Undo puts them back paused for the interruption, as they were. One kept
 * running is left out: the end changes nothing of it, and what the user did
 * with it since is theirs.
 */
function heldScopes(deps: UndoableDeps, ended: ActiveSessionDTO): RowScope[] {
  if (!ended.interruption) return [];
  return deps.engine.getOpenSessions().filter(open => open.status === 'PAUSED').flatMap((held): RowScope[] => [
    { table: 'active_sessions', where: 'id = ?', params: [held.sessionId] },
    { table: 'paused_intervals', where: 'session_id = ?', params: [held.sessionId] }
  ]);
}

/** The rows a change to one worklog touches: it, its sends, and the tasks it moves between. */
/**
 * New work of the user's own, named before it exists so the restore point
 * covers what it adds: the task's id -- `own_` in a project of theirs, ad-hoc
 * without -- and the project, which the action may make too.
 */
function ownWorkTarget(deps: WorklogEditDeps, target: { ownTitle?: string; ownProject?: string }): { taskId: string; scopes: RowScope[] } {
  const project = target.ownTitle?.trim() ? target.ownProject?.trim() : undefined;
  if (!project) return { taskId: createId(IdPrefix.ADHOC_TASK), scopes: [] };
  const projectId = deps.ownProjectIdFor?.(project);
  return {
    taskId: createId(IdPrefix.OWN_TASK),
    scopes: projectId ? [{ table: 'projects', where: 'id = ?', params: [projectId] }] : []
  };
}

function worklogScopes(worklogId: string, taskIds: readonly string[]): RowScope[] {
  return [
    { table: 'tasks', where: `id IN (${taskIds.map(() => '?').join(', ')})`, params: taskIds },
    { table: 'worklogs', where: 'id = ?', params: [worklogId] },
    { table: 'worklog_sync_queue', where: 'worklog_id = ?', params: [worklogId] }
  ];
}

/**
 * Puts a session back and has the engine take it up -- refused once a
 * session is open that the action did not leave open: the user has moved on,
 * perhaps on the same task, which has one open session at most.
 *
 * `leftOpen` are the tasks still running beside it, and the ones an
 * interruption's end resumed, which the restore point puts back paused for
 * it. `mainId` is the session put back when it was the main one.
 */
function reopen(deps: UndoableDeps, point: RestorePoint, leftOpen: readonly string[], mainId?: string): boolean {
  if (openIds(deps.engine).some(id => !leftOpen.includes(id))) return false;
  if (!point.restore()) return false;
  deps.engine.resumeAfterUndo(mainId);
  return true;
}

/** The session's id when it is the main one of several, which its undo makes it again. */
function mainIdOf(deps: UndoableDeps, session: ActiveSessionDTO): string | undefined {
  return deps.engine.getOpenSessions()[0]?.sessionId === session.sessionId ? session.sessionId : undefined;
}

/**
 * Stop (or Done) as the window's, the deck's: logs the session, holds its
 * sends and its Done transition, and offers Undo. Undo reopens the session
 * as it was -- same id, pauses kept, the timer running on -- and the main
 * one again when it was. `sessionId` stops another open task than the main.
 */
export function stopUndoably(
  deps: UndoableDeps,
  renderer: Pick<DisplayRenderer, 'renderTaskCompletionConfetti' | 'renderTaskLogged'>,
  comment?: string,
  markDone?: boolean,
  sessionId?: string
): { success: boolean; loggedSeconds: number } {
  const active = addressed(deps, sessionId);
  if (!active) return { success: false, loggedSeconds: 0 };
  const mainId = mainIdOf(deps, active);
  const point = RestorePoint.capture(deps.db, [
    ...sessionScopes(active.sessionId, active.taskId),
    ...heldScopes(deps, active)
  ]);
  const held: Array<() => void> = [];
  const result = completeSession(
    {
      stopSession: (c, d) =>
        deps.engine.stopSession(c, d, { holdRemote: send => held.push(send), ...(sessionId ? { sessionId } : {}) }),
      isInterrupted: () => Boolean(active.interruption)
    },
    renderer,
    comment,
    markDone
  );
  if (!result.success) return result;
  point.seal();
  const leavesOpen = openIds(deps.engine);
  const fragment = active.interruption;
  deps.undo.offer({
    kind: 'stop',
    // A fragment waits to be placed; work kept here queues nothing.
    outcome: fragment ? 'to-place' : point.queuesSends() ? 'sent' : 'kept',
    label: fragment
      ? undoLabel('stop', fragment.title, formatHoursAndMinutes(active.elapsedSeconds))
      : undoLabel(markDone ? 'done' : 'stop', active.taskKey, formatHoursAndMinutes(result.loggedSeconds)),
    undo: () => reopen(deps, point, leavesOpen, mainId),
    commit: () => held.forEach(send => send()),
    leavesOpen,
    ...(fragment?.interruptedSessionId ? { resumes: fragment.interruptedSessionId } : {})
  });
  return result;
}

/** Discard, held: nothing was written, and Undo brings the session back. */
export function discardUndoably(deps: UndoableDeps, sessionId?: string): { success: boolean; discardedSeconds: number } {
  const active = addressed(deps, sessionId);
  if (!active) return { success: false, discardedSeconds: 0 };
  const mainId = mainIdOf(deps, active);
  const point = RestorePoint.capture(deps.db, [
    ...sessionScopes(active.sessionId, active.taskId),
    ...heldScopes(deps, active)
  ]);
  const result = deps.engine.discardSession(sessionId);
  if (!result.success) return result;
  point.seal();
  const leavesOpen = openIds(deps.engine);
  const fragment = active.interruption;
  deps.undo.offer({
    kind: 'discard',
    outcome: 'nothing',
    label: undoLabel('discard', fragment ? fragment.title : active.taskKey, formatHoursAndMinutes(result.discardedSeconds)),
    undo: () => reopen(deps, point, leavesOpen, mainId),
    leavesOpen,
    ...(fragment?.interruptedSessionId ? { resumes: fragment.interruptedSessionId } : {})
  });
  return result;
}

/** What the worklog edits reach, besides the undo. */
export interface WorklogEditDeps extends Pick<UndoableDeps, 'db' | 'undo'> {
  worklogs: Pick<WorklogRepository, 'getWorklogById'>;
  corrections: Pick<WorklogCorrectionService, 'correct' | 'reassign' | 'remove' | 'add' | 'split' | 'keepOff'>;
  /** The id the user's own project of this name has, or would be made under. */
  ownProjectIdFor?: (name: string) => string;
  /** Called after an undo put rows back, so the window reads them again. */
  onRestored: () => void;
}

function offerWorklogUndo(
  deps: WorklogEditDeps,
  point: RestorePoint,
  kind: 'correct' | 'move' | 'delete' | 'add' | 'split' | 'keep-off',
  label: string
): void {
  point.seal();
  deps.undo.offer({
    kind,
    label,
    outcome: point.queuesSends() ? 'sent' : 'kept',
    undo: () => {
      if (!point.restore()) return false;
      deps.onRestored();
      return true;
    }
  });
}

function worklogOrThrow(deps: WorklogEditDeps, worklogId: string): WorklogRecord {
  const worklog = deps.worklogs.getWorklogById(worklogId);
  // The service throws its own refusal for an unknown worklog.
  return worklog ?? ({ id: worklogId, taskId: '', durationSeconds: 0 } as WorklogRecord);
}

/** A correction, held, with Undo putting the worklog and its sends back. */
export function correctUndoably(deps: WorklogEditDeps, worklogId: string, correction: WorklogCorrectionDTO): WorklogRecord {
  const before = worklogOrThrow(deps, worklogId);
  const point = RestorePoint.capture(deps.db, worklogScopes(worklogId, [before.taskId]));
  const corrected = deps.corrections.correct(worklogId, correction);
  offerWorklogUndo(deps, point, 'correct', undoLabel('correct', corrected.taskKey ?? corrected.taskId, formatHoursAndMinutes(corrected.durationSeconds)));
  return corrected;
}

/** A move to another task, held: Undo puts it back on the task it left, its ad-hoc task too. */
export function moveUndoably(deps: WorklogEditDeps, worklogId: string, target: WorklogTarget): WorklogRecord {
  const before = worklogOrThrow(deps, worklogId);
  // New own work is named before it exists, so Undo takes it away again.
  const own = ownWorkTarget(deps, typeof target === 'string' ? {} : target);
  const point = RestorePoint.capture(deps.db, [
    ...worklogScopes(worklogId, [before.taskId, typeof target === 'string' ? target : own.taskId]),
    ...own.scopes
  ]);
  const moved = deps.corrections.reassign(worklogId, target, own.taskId);
  offerWorklogUndo(deps, point, 'move', undoLabel('move', moved.taskKey ?? moved.taskId, formatHoursAndMinutes(moved.durationSeconds)));
  return moved;
}

/** A refused entry kept off its provider (P11c): Undo puts its refused send back. */
export function keepOffUndoably(deps: WorklogEditDeps, worklogId: string): WorklogRecord {
  const before = worklogOrThrow(deps, worklogId);
  const point = RestorePoint.capture(deps.db, worklogScopes(worklogId, [before.taskId]));
  const kept = deps.corrections.keepOff(worklogId);
  offerWorklogUndo(deps, point, 'keep-off', undoLabel('keep-off', kept.taskKey ?? kept.taskId, formatHoursAndMinutes(kept.durationSeconds)));
  return kept;
}

/** Time added by hand, held: Undo takes the entry and its send away again. */
export function addUndoably(deps: WorklogEditDeps, entry: ManualWorklogDTO): WorklogRecord {
  // Named before it exists, so the restore point covers the rows it adds.
  const worklogId = createId(IdPrefix.WORKLOG);
  const own = ownWorkTarget(deps, entry);
  const point = RestorePoint.capture(deps.db, [
    ...worklogScopes(worklogId, [entry.ownTitle?.trim() ? own.taskId : entry.taskId]),
    ...own.scopes
  ]);
  const added = deps.corrections.add(entry, worklogId, own.taskId);
  offerWorklogUndo(deps, point, 'add', undoLabel('add', added.taskKey ?? added.taskId, formatHoursAndMinutes(added.durationSeconds)));
  return added;
}

/** A split in two, held: Undo puts the entry back whole and takes the second piece away, with their sends. */
export function splitUndoably(deps: WorklogEditDeps, worklogId: string, split: WorklogSplitDTO): { first: WorklogRecord; second: WorklogRecord } {
  const before = worklogOrThrow(deps, worklogId);
  // Named before they exist, so the restore point covers the rows they add:
  // the second entry, and the own work it may go on, which Undo takes away.
  const secondId = createId(IdPrefix.WORKLOG);
  const own = ownWorkTarget(deps, split);
  const targetId = split.ownTitle?.trim() ? own.taskId : split.taskId ?? own.taskId;
  const point = RestorePoint.capture(deps.db, [
    ...worklogScopes(worklogId, [before.taskId, targetId]),
    ...worklogScopes(secondId, [targetId]).slice(1),
    ...own.scopes
  ]);
  const pieces = deps.corrections.split(worklogId, split, secondId, own.taskId);
  offerWorklogUndo(deps, point, 'split', undoLabel('split', before.taskKey ?? before.taskId, formatHoursAndMinutes(before.durationSeconds)));
  return pieces;
}

/** A deletion, held: Undo brings the worklog back with its sends. */
export function deleteUndoably(deps: WorklogEditDeps, worklogId: string): void {
  const before = worklogOrThrow(deps, worklogId);
  const point = RestorePoint.capture(deps.db, worklogScopes(worklogId, [before.taskId]));
  deps.corrections.remove(worklogId);
  offerWorklogUndo(deps, point, 'delete', undoLabel('delete', before.taskKey ?? before.taskId, formatHoursAndMinutes(before.durationSeconds)));
}

/**
 * End my day (S17, P10a), held: `stopForWrapUp` ends the interruption and
 * every open session, paused ones too, and Undo reopens them all as they were. `onCommit` runs
 * once Undo has passed -- the optional shutdown waits for it -- and `onUndo`
 * when it is used, to cancel that shutdown. Offered even when nothing was
 * running, so the shutdown has the same ten seconds to be taken back.
 */
export function endDayUndoably(
  deps: UndoableDeps,
  stopForWrapUp: () => void,
  hooks: { onCommit?: () => void; onUndo?: () => void } = {}
): void {
  const active = deps.engine.getCurrentSession();
  const point = RestorePoint.capture(deps.db, [
    ...(active?.interruption ? sessionScopes(active.sessionId, active.taskId) : []),
    ...deps.engine.getOpenSessions().flatMap(session => sessionScopes(session.sessionId, session.taskId))
  ]);
  stopForWrapUp();
  point.seal();
  const leavesOpen = openIds(deps.engine);
  deps.undo.offer({
    kind: 'end-day',
    outcome: point.queuesSends() ? 'sent' : 'kept',
    label: undoLabel('end-day', ''),
    undo: () => {
      hooks.onUndo?.();
      return active ? reopen(deps, point, leavesOpen) : true;
    },
    leavesOpen,
    commit: () => hooks.onCommit?.()
  });
}

/** Stop, Done and Discard with Undo: what main hands the window and the deck. */
export function undoableSessionEnding(
  deps: UndoableDeps,
  renderer: Pick<DisplayRenderer, 'renderTaskCompletionConfetti' | 'renderTaskLogged'>
): SessionEnding {
  return {
    complete: (comment, markDone, sessionId) => stopUndoably(deps, renderer, comment, markDone, sessionId),
    discard: sessionId => discardUndoably(deps, sessionId)
  };
}
