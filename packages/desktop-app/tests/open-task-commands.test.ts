import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DatabaseConnection } from '../src/main/db/database-connection';
import { SessionRepository } from '../src/main/db/repositories/session-repository';
import { WorklogRepository } from '../src/main/db/repositories/worklog-repository';
import { TaskRepository } from '../src/main/db/repositories/task-repository';
import { ProjectRepository } from '../src/main/db/repositories/project-repository';
import { TimeTrackingEngine } from '../src/main/engine/time-tracking-engine';
import { actOnSession, answerWhichWait, setTaskWaits, startAlongside } from '../src/main/services/open-task-commands';
import { plainSessionEnding } from '../src/main/services/session-commands';
import { openTasksBeside, tasksDuringInterruption } from '../src/shared/open-tasks';
import type { ProjectDTO, TaskDTO } from '../src/shared/dtos';

/** What the buttons beside an open task do, on the real engine: that task alone, or nothing. */
describe('Commands on one of several open tasks', () => {
  const task = (id: string): TaskDTO => ({ id, projectId: 'P', key: `${id}-1`, title: `Task ${id}`, status: 'todo' });
  const MINUTE_MS = 60_000;
  let dbConn: DatabaseConnection;
  let worklogs: WorklogRepository;
  let engine: TimeTrackingEngine;

  const open = () => Object.fromEntries(engine.getOpenSessions().map(s => [s.taskId, s.status]));
  const idOf = (taskId: string) => engine.getOpenSessions().find(s => s.taskId === taskId)!.sessionId;
  const ending = () => plainSessionEnding(engine, { renderTaskCompletionConfetti: vi.fn(), renderTaskLogged: vi.fn() });
  const act = (sessionId: unknown, action: unknown) => actOnSession(engine, ending(), sessionId, action);
  const logged = () => (dbConn.getDb().prepare('SELECT task_id AS id, duration_seconds AS s FROM worklogs ORDER BY rowid').all() as Array<{ id: string; s: number }>)
    .map(row => [row.id, row.s]);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date(2026, 9, 14, 9));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    dbConn = new DatabaseConnection(':memory:');
    const projects = new ProjectRepository(dbConn);
    projects.saveProject({ id: 'P', key: 'P', name: 'Project', providerId: 'sprintticker' } as ProjectDTO);
    const tasks = new TaskRepository(dbConn);
    for (const id of ['A', 'B', 'C']) tasks.saveTask(task(id));
    worklogs = new WorklogRepository(dbConn);
    engine = new TimeTrackingEngine(new SessionRepository(dbConn), worklogs, tasks, undefined, projects);
    engine.startTask('A');
    startAlongside(engine, { taskId: 'B' });
  });

  afterEach(() => {
    engine.dispose();
    dbConn.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('StartAlongside_StopsNothing_AndIsTheMainTask', () => {
    startAlongside(engine, { own: { title: 'Call with Marc' } });

    expect(Object.values(open())).toEqual(['TRACKING', 'TRACKING', 'TRACKING']);
    expect(engine.getCurrentSession()?.taskTitle).toBe('Call with Marc');
    expect(logged()).toEqual([]);
  });

  it('StartAlongside_AnOpenPausedTask_GoesOnAsTheMainOne', () => {
    act(idOf('A'), 'pause');

    startAlongside(engine, { taskId: 'A' });

    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
    expect(engine.getCurrentSession()?.taskId).toBe('A');
  });

  it('StartAlongside_NothingNamed_IsRefused', () => {
    for (const nothing of [null, {}, { taskId: '' }, { taskId: 4 }, { own: { title: ' ' } }]) {
      expect(() => startAlongside(engine, nothing)).toThrow(/needs a task/);
    }
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
  });

  it('Act_EachAction_ReachesItsOwnTaskAlone', () => {
    vi.advanceTimersByTime(10 * MINUTE_MS);

    expect(act(idOf('A'), 'pause')).toEqual({ success: true, seconds: 0 });
    expect(open()).toEqual({ A: 'PAUSED', B: 'TRACKING' });
    // Paused twice, from two windows: as asked, and no error.
    expect(act(idOf('A'), 'pause').success).toBe(true);
    act(idOf('A'), 'resume');
    expect(act(idOf('A'), 'resume').success).toBe(true);
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
    act(idOf('A'), 'main');
    expect(engine.getCurrentSession()?.taskId).toBe('A');
    expect(act(idOf('B'), 'stop')).toEqual({ success: true, seconds: 600 });
    expect(open()).toEqual({ A: 'TRACKING' });
    expect(logged()).toEqual([['B', 600]]);
  });

  it('Act_Discard_KeepsNothingOfThatTask', () => {
    vi.advanceTimersByTime(10 * MINUTE_MS);

    expect(act(idOf('A'), 'discard')).toEqual({ success: true, seconds: 600 });

    expect(open()).toEqual({ B: 'TRACKING' });
    expect(logged()).toEqual([]);
  });

  it('Act_TaskAlreadyStopped_AnswersSo_TheOthersUntouched', () => {
    vi.advanceTimersByTime(10 * MINUTE_MS);
    const gone = idOf('A');
    act(gone, 'stop');

    for (const action of ['pause', 'resume', 'main', 'stop', 'done', 'discard']) {
      expect(act(gone, action), action).toEqual({ success: false, seconds: 0 });
    }

    expect(open()).toEqual({ B: 'TRACKING' });
    expect(logged()).toEqual([['A', 600]]);
  });

  it('Act_NoTaskOrAnUnknownAction_IsRefused', () => {
    expect(() => act('', 'stop')).toThrow();
    expect(() => act(idOf('A'), 'explode')).toThrow(/Not something to do/);
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
  });

  it('OthersTick_MainPaused_EachSecondReachesTheWindows_NotTheBar', () => {
    act(idOf('B'), 'pause');
    const heard: Array<Record<string, number>> = [];
    const redrawn = vi.fn();
    engine.subscribe(redrawn);
    redrawn.mockClear();
    engine.on('othersTick', () => heard.push(Object.fromEntries(engine.getOpenSessions().map(s => [s.taskId, s.elapsedSeconds]))));

    vi.advanceTimersByTime(3000);

    expect(heard).toEqual([{ A: 1, B: 0 }, { A: 2, B: 0 }, { A: 3, B: 0 }]);
    // The bar shows the main task, which is paused: a redraw is two requests.
    expect(redrawn).not.toHaveBeenCalled();
  });

  it('Waits_OneTaskOrTheAnswer_NamedInterruptionOnly', () => {
    engine.startInterruption();
    const id = engine.getCurrentSession()!.interruption!.id;
    for (const bad of [undefined, '', 4]) {
      expect(() => answerWhichWait(engine, bad, [])).toThrow();
      expect(() => setTaskWaits(engine, bad, idOf('A'), true)).toThrow();
      expect(() => setTaskWaits(engine, id, bad, true)).toThrow();
    }
    for (const bad of [undefined, 'A', [4], ['']]) expect(() => answerWhichWait(engine, id, bad)).toThrow(/keep running/);
    expect(() => setTaskWaits(engine, id, idOf('A'), 'yes')).toThrow(/waits/);
    expect(open()).toEqual({ A: 'PAUSED', B: 'PAUSED' });
    // It waits already, or is no open task: nothing to do, and the question stays.
    expect(setTaskWaits(engine, id, idOf('A'), true)).toBe(false);
    expect(setTaskWaits(engine, id, 'no-such-session', false)).toBe(false);
    expect(engine.getCurrentSession()?.interruption?.asksWhichWait).toBe(true);

    expect(setTaskWaits(engine, id, idOf('A'), false)).toBe(true);
    expect(open()).toEqual({ A: 'TRACKING', B: 'PAUSED' });
    expect(answerWhichWait(engine, id, [idOf('B')])).toBe(false);
    expect(setTaskWaits(engine, id, idOf('A'), true)).toBe(true);
    expect(open()).toEqual({ A: 'PAUSED', B: 'PAUSED' });
    engine.backFromInterruption();
    expect(setTaskWaits(engine, id, idOf('A'), true)).toBe(false);
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
  });

  it('During_MainFirst_ThenRunning_EachWithWhatItDoes', () => {
    startAlongside(engine, { taskId: 'C' });
    engine.setMainSession(idOf('A'));
    act(idOf('B'), 'pause');
    expect(tasksDuringInterruption(engine.getCurrentSession(), engine.getOpenSessions())).toEqual([]);
    const { interruption } = engine.startInterruption();
    const during = () => tasksDuringInterruption(engine.getCurrentSession(), engine.getOpenSessions()).map(row => [row.task.taskId, row.is]);

    expect(during()).toEqual([['A', 'waiting'], ['C', 'waiting'], ['B', 'paused']]);
    setTaskWaits(engine, interruption!.id, idOf('C'), false);
    expect(during()).toEqual([['A', 'waiting'], ['C', 'running'], ['B', 'paused']]);
    // Timed beside the interruption: a row in the day's entries and the calendar.
    expect(openTasksBeside(engine.getCurrentSession(), engine.getOpenSessions()).map(s => s.taskId)).toEqual(['C']);
  });

  it('During_ARowStaysInItsPlace_WhenItsButtonIsPressed', () => {
    // Running ones first, the row pressed jumped and took the focus with it.
    startAlongside(engine, { taskId: 'C' });
    const { interruption } = engine.startInterruption();
    const keys = () => tasksDuringInterruption(engine.getCurrentSession(), engine.getOpenSessions()).map(row => row.task.taskId);
    const before = keys();
    for (const id of [...before].reverse()) {
      setTaskWaits(engine, interruption!.id, idOf(id), false);
      expect(keys()).toEqual(before);
    }
    setTaskWaits(engine, interruption!.id, idOf(before[1]), true);
    expect(keys()).toEqual(before);
  });

  it('Beside_RunningFirst_NoneTheInterruptionHolds', () => {
    startAlongside(engine, { taskId: 'C' });
    act(idOf('A'), 'pause');
    const main = engine.getCurrentSession();

    expect(openTasksBeside(main, engine.getOpenSessions()).map(s => s.taskId)).toEqual(['B', 'A']);
    engine.startInterruption();
    expect(openTasksBeside(engine.getCurrentSession(), engine.getOpenSessions())).toEqual([]);
    expect(openTasksBeside(null, [])).toEqual([]);
  });
});
