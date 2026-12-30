import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DatabaseConnection } from '../src/main/db/database-connection';
import { SessionRepository } from '../src/main/db/repositories/session-repository';
import { WorklogRepository } from '../src/main/db/repositories/worklog-repository';
import { TaskRepository } from '../src/main/db/repositories/task-repository';
import { ProjectRepository } from '../src/main/db/repositories/project-repository';
import { TimeTrackingEngine } from '../src/main/engine/time-tracking-engine';
import { WorklogCorrectionService } from '../src/main/services/worklog-correction-service';
import { UndoService } from '../src/main/services/undo-service';
import { correctUndoably, moveUndoably, splitUndoably, WorklogEditDeps } from '../src/main/services/undoable-commands';
import type { ProviderManager } from '../src/main/providers/provider-manager';
import { UNDO_WINDOW_MS } from '../src/main/sync/sync-constants';
import { endOfDayFigures, summarizeDay } from '../src/shared/day-summary';
import { findOverlaps } from '../src/shared/overlap';
import { buildWeekSheet } from '../src/shared/week-sheet';
import { ProjectDTO, TaskDTO } from '../src/shared/dtos';

/**
 * Tasks timed together, once they are entries: the day counts each hour
 * once, each task keeps its own time, and what the user ran together is sent
 * while what overlaps by mistake is held.
 *
 * Real engine, corrections, undo and queue on a database in memory. What is
 * sent is what the queue answers as due once the undo window has passed.
 */
describe('Totals of tasks timed together', () => {
  const PROJECT = { id: 'P', key: 'P', name: 'Project', providerId: 'jira' } as ProjectDTO;
  const task = (id: string): TaskDTO => ({ id, projectId: 'P', key: `${id}-1`, title: `Task ${id}`, status: 'todo' });
  const A = task('A');
  const B = task('B');
  const C = task('C');
  const D = task('D');
  const MINUTE = 60;
  const HOUR = 3600;
  const TODAY = '2026-10-14';

  let dbConn: DatabaseConnection;
  let worklogs: WorklogRepository;
  let engine: TimeTrackingEngine;
  let undo: UndoService;
  let edits: WorklogEditDeps;

  const time = (hours: number, minutes = 0, seconds = 0) => new Date(2026, 9, 14, hours, minutes, seconds);
  const at = (hours: number, minutes = 0, seconds = 0) => vi.setSystemTime(time(hours, minutes, seconds));
  const start = (t: TaskDTO) => engine.startTask(t.id);
  const startAlongside = (t: TaskDTO) => engine.startTask(t.id, false, undefined, undefined, undefined, { alongside: true });
  const stop = (t: TaskDTO) => engine.stopSession('Over', false, { sessionId: engine.getOpenSessions().find(s => s.taskId === t.id)!.sessionId });
  const day = () => worklogs.getWorklogsByDate(TODAY);
  const entryOf = (t: TaskDTO) => day().find(entry => entry.taskId === t.id)!;
  /** What each task has, in minutes. */
  const onTasks = () => Object.fromEntries(summarizeDay(day()).tasks.map(share => [share.taskId, share.seconds / MINUTE]).sort());
  /** The day's work time, in minutes. */
  const workTime = () => summarizeDay(day()).totalSeconds / MINUTE;
  const later = () => new Date(Date.now() + UNDO_WINDOW_MS + 1000).toISOString();
  /** The new entries due to be sent once Undo has passed: the task and the minutes, in the order they go. */
  const due = () => worklogs.getPendingQueueItems(later())
    .filter(row => row.operation === 'CREATE')
    .map(row => [row.taskId, row.durationSeconds / MINUTE]);
  /** Sends everything due, as the worker does. */
  const sendAll = () => {
    for (const row of worklogs.getPendingQueueItems(later())) {
      worklogs.claimSyncItem(row.id);
      worklogs.markSyncItemSynced(row.id, `remote-${row.id}`);
    }
  };
  /** A and B from 10:00 to 11:00, together. */
  const anHourTogether = () => {
    at(10);
    start(A);
    startAlongside(B);
    at(11);
    stop(A);
    stop(B);
    expect(onTasks()).toEqual({ A: 60, B: 60 });
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    at(9);
    dbConn = new DatabaseConnection(':memory:');
    new ProjectRepository(dbConn).saveProject(PROJECT);
    const tasks = new TaskRepository(dbConn);
    for (const t of [A, B, C, D]) tasks.saveTask(t);
    worklogs = new WorklogRepository(dbConn);
    const remote = {
      providerId: 'jira', providerName: 'Jira', minimumLoggableSeconds: 60,
      findWorklog: vi.fn(), updateWorklog: vi.fn(), deleteWorklog: vi.fn()
    };
    const providers = {
      getActiveProvider: () => remote,
      getProvider: () => remote,
      getProjects: async () => [PROJECT],
      getTasks: async () => [A, B, C, D],
      updateTaskStatus: async () => true,
      updateTaskStatusFor: async () => true,
      logTimeForProvider: () => new Promise(() => undefined)
    } as unknown as ProviderManager;
    engine = new TimeTrackingEngine(new SessionRepository(dbConn), worklogs, tasks, providers, new ProjectRepository(dbConn));
    undo = new UndoService();
    const corrections = new WorklogCorrectionService(worklogs, providers, () => undefined, () => Date.now(), {
      getTask: id => tasks.getTaskById(id),
      destinationOf: id => engine.sendDestinationOfTask(id),
      retireAdHocIfUnused: () => undefined
    });
    edits = { db: dbConn.getDb(), undo, worklogs, corrections, onRestored: () => undefined };
  });

  afterEach(() => {
    undo.dispose();
    engine.dispose();
    dbConn.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('WorkTime_CountsEachHourOnce_TasksKeepTheirOwn', () => {
    anHourTogether();
    expect(workTime()).toBe(60);

    // Every sum of the day says the same.
    const sheet = buildWeekSheet([TODAY], day());
    expect(sheet.days[0].seconds).toBe(HOUR);
    expect(sheet.total).toBe(HOUR);
    expect(sheet.projects[0]).toMatchObject({ total: 2 * HOUR, perDay: [2 * HOUR] });
    expect(sheet.projects[0].tasks.map(row => row.total)).toEqual([HOUR, HOUR]);
    expect(endOfDayFigures(day(), null, 0).loggedSeconds).toBe(HOUR);
    expect(engine.getLoggedSeconds(TODAY, TODAY)).toBe(HOUR);
    expect(worklogs.getDailySummary(TODAY).totalSeconds).toBe(HOUR);

    // 14:00 to 15:00 and 14:30 to 16:00: two hours more, not two and a half.
    at(14);
    start(C);
    at(14, 30);
    startAlongside(D);
    at(15);
    stop(C);
    at(16);
    stop(D);
    expect(onTasks()).toEqual({ A: 60, B: 60, C: 60, D: 90 });
    expect(workTime()).toBe(180);
  });

  it('ShortInterruption_LosesNoTime_IsNotHeld', () => {
    at(10);
    start(A);
    at(10, 20);
    const call = engine.startInterruption().sessionId;
    at(10, 25);
    engine.backFromInterruption();
    at(11);
    stop(A);
    engine.placeInterruption(call, B.id);

    expect(onTasks()).toEqual({ A: 55, B: 5 });
    expect(workTime()).toBe(60);
    expect(due()).toEqual([['A', 55], ['B', 5]]);
    expect(findOverlaps(day())).toEqual([]);

    // Two tasks held by the call, and a pause that is not a whole second.
    at(14);
    start(C);
    startAlongside(D);
    vi.setSystemTime(time(14, 20).getTime() + 400);
    const second = engine.startInterruption().sessionId;
    vi.setSystemTime(time(14, 25).getTime() + 100);
    const third = engine.anotherInterruption().sessionId;
    vi.setSystemTime(time(14, 30).getTime() + 300);
    engine.backFromInterruption();
    at(15);
    stop(C);
    stop(D);
    engine.placeInterruption(second, B.id);
    engine.placeInterruption(third, A.id);

    expect(Math.round(workTime())).toBe(120);
    expect(due()).toHaveLength(6);
    expect(findOverlaps(day())).toEqual([]);
  });

  it('Alongside_EveryEntryIsSent_WithItsFullTime', () => {
    at(10);
    start(A);
    at(10, 10);
    startAlongside(B);
    at(10, 30);
    // A normal start replaces B, the main task, and A runs on beside C too.
    start(C);
    at(11);
    stop(A);
    at(11, 30);
    stop(C);

    expect(due()).toEqual([['B', 20], ['A', 60], ['C', 60]]);
    expect(day().map(entry => entry.syncState)).toEqual(['pending', 'pending', 'pending']);
    expect(findOverlaps(day())).toEqual([]);
    expect(workTime()).toBe(90);

    // Sent, they are all at the provider: nothing is left behind.
    sendAll();
    expect(day().map(entry => entry.providerSeconds! / MINUTE).sort()).toEqual([20, 60, 60]);
  });

  it('Overlap_NotStartedAlongside_IsStillHeld', () => {
    anHourTogether();
    at(11);
    start(C);
    at(12);
    stop(C);
    start(D);
    at(13);
    stop(D);
    expect(due()).toEqual([['A', 60], ['B', 60], ['C', 60], ['D', 60]]);

    // C now ends inside D, which never ran beside it: D waits, the two started together do not.
    edits.corrections.correct(entryOf(C).id, { durationSeconds: 75 * MINUTE, startedAtUtc: entryOf(C).startedAtUtc, comment: 'Longer' });
    expect(due()).toEqual([['A', 60], ['B', 60], ['C', 75]]);
    expect(entryOf(D)).toMatchObject({ syncState: 'held-overlap', overlapsTaskKey: 'C-1' });
    expect(findOverlaps(day()).map(o => [o.earlier.taskId, o.later.taskId, o.seconds])).toEqual([['C', 'D', 15 * MINUTE]]);

    // Time added by hand over a task that ran beside another is a mistake too.
    edits.corrections.add({ taskId: D.id, durationSeconds: 10 * MINUTE, startedAtUtc: time(10, 30).toISOString(), comment: 'By hand' });
    expect(due()).toEqual([['A', 60], ['B', 60], ['C', 75]]);
  });

  it('MovedToTheSameTask_IsHeld', () => {
    at(10);
    start(A);
    at(10, 15);
    startAlongside(B);
    at(11);
    stop(A);
    stop(B);
    expect(due()).toEqual([['A', 60], ['B', 45]]);

    // Both on A now: the later one waits, and goes once the user has fixed it.
    moveUndoably(edits, entryOf(B).id, A.id);
    expect(due()).toEqual([['A', 60]]);
    const held = day().find(entry => entry.durationSeconds === 45 * MINUTE)!;
    expect(held).toMatchObject({ taskId: 'A', syncState: 'held-overlap', overlapsTaskKey: 'A-1' });
    expect(findOverlaps(day())).toHaveLength(1);
    expect(undo.run()).toBe(true);
    expect(due()).toEqual([['A', 60], ['B', 45]]);

    // Both sent, then the earlier one joins the later one's task: its
    // minutes are there already, so it leaves A and is not sent to B.
    sendAll();
    moveUndoably(edits, entryOf(A).id, B.id);
    sendAll();
    expect(due()).toEqual([]);
    const moved = day().find(entry => entry.durationSeconds === HOUR)!;
    expect(moved).toMatchObject({ taskId: 'B', syncState: 'held-overlap', overlapsTaskKey: 'B-1' });
    expect(moved.providerSeconds).toBeUndefined();
  });

  it('EditedAlongside_StaysLinked_UndoRestores', () => {
    anHourTogether();
    const before = day();

    // Corrected, before it is sent.
    const longer = { durationSeconds: 50 * MINUTE, startedAtUtc: time(10, 5).toISOString(), comment: 'Corrected' };
    correctUndoably(edits, entryOf(B).id, longer);
    expect(due()).toEqual([['A', 60], ['B', 50]]);
    expect(undo.run()).toBe(true);
    expect(day()).toEqual(before);
    expect(due()).toEqual([['A', 60], ['B', 60]]);

    // Split in two: the half that goes to C ran beside A as well.
    splitUndoably(edits, entryOf(B).id, { atUtc: time(10, 40).toISOString(), taskId: C.id });
    expect(due()).toEqual([['A', 60], ['B', 40], ['C', 20]]);
    expect(findOverlaps(day())).toEqual([]);
    expect(workTime()).toBe(60);
    expect(undo.run()).toBe(true);
    expect(day()).toEqual(before);
    expect(due()).toEqual([['A', 60], ['B', 60]]);
  });

  it('SplitAfterAPause_LosesNoTime', () => {
    at(10);
    start(A);
    at(10, 20);
    const call = engine.startInterruption().sessionId;
    at(10, 25);
    engine.backFromInterruption();
    at(11);
    stop(A);
    engine.placeInterruption(call, B.id);

    splitUndoably(edits, entryOf(A).id, { atUtc: time(10, 30).toISOString(), taskId: C.id });
    expect(onTasks()).toEqual({ A: 30, B: 5, C: 25 });
    expect(workTime()).toBe(60);
    expect(undo.run()).toBe(true);
    expect(workTime()).toBe(60);

    // The user worked through the pause: the entry ends when it did, not later.
    correctUndoably(edits, entryOf(A).id, { durationSeconds: HOUR, startedAtUtc: time(10).toISOString(), comment: 'All of it' });
    expect(workTime()).toBe(60);
  });
});
