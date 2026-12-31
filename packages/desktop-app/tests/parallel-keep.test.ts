import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BrowserWindow } from 'electron';
import { DatabaseConnection } from '../src/main/db/database-connection';
import { SessionRepository } from '../src/main/db/repositories/session-repository';
import { WorklogRepository } from '../src/main/db/repositories/worklog-repository';
import { TaskRepository } from '../src/main/db/repositories/task-repository';
import { ProjectRepository } from '../src/main/db/repositories/project-repository';
import { SettingsRepository } from '../src/main/db/repositories/settings-repository';
import { TimeTrackingEngine } from '../src/main/engine/time-tracking-engine';
import { PriorityPreemptionEngine } from '../src/main/services/priority-preemption-engine';
import { ContextScheduleService } from '../src/main/services/context-schedule-service';
import { ForgottenSessionService } from '../src/main/services/forgotten-session-service';
import { InterruptionService } from '../src/main/services/interruption-service';
import { PresenceMonitor } from '../src/main/services/presence-monitor';
import { UndoService } from '../src/main/services/undo-service';
import { discardUndoably, endDayUndoably, finalizeUndoOnStart, stopUndoably } from '../src/main/services/undoable-commands';
import { WorklogCorrectionService } from '../src/main/services/worklog-correction-service';
import type { DisplayRenderer } from '../src/main/hardware/display-renderer';
import type { ProviderManager } from '../src/main/providers/provider-manager';
import { UNDO_WINDOW_MS } from '../src/main/sync/sync-constants';
import { summarizeDay } from '../src/shared/day-summary';
import { IPCChannel } from '../src/shared/ipc-channels';
import { ProjectDTO, TaskDTO } from '../src/shared/dtos';

/**
 * A task the user keeps running during an interruption: no minute lost, none
 * counted twice, and every way the interruption can end finds it.
 *
 * Real engine, schedule, forgotten-session check, undo, corrections and
 * queue on a database in memory. What is open is read from the database, and
 * what is sent is what the queue answers as due once the undo has passed.
 */
describe('A task kept running during an interruption', () => {
  const PROJECT = { id: 'P', key: 'P', name: 'Project', providerId: 'jira' } as ProjectDTO;
  const task = (id: string): TaskDTO => ({ id, projectId: 'P', key: `${id}-1`, title: `Task ${id}`, status: 'todo' });
  const A = task('A');
  const B = task('B');
  const C = task('C');
  const D = task('D');
  const E = task('E');
  const MINUTE = 60;

  let dbConn: DatabaseConnection;
  let settings: SettingsRepository;
  let worklogs: WorklogRepository;
  let tasks: TaskRepository;
  let engine: TimeTrackingEngine;
  let schedule: ContextScheduleService;
  let corrections: WorklogCorrectionService;
  let placing: InterruptionService;
  let undo: UndoService;
  let send: ReturnType<typeof vi.fn>;
  let asked: string[];
  const renderer = {
    renderTaskCompletionConfetti: vi.fn(), renderTaskLogged: vi.fn(), setContextMode: vi.fn(),
    renderResumePrompt: vi.fn(), renderCeremonyPrompt: vi.fn()
  };

  /** 14 October 2026 is a Wednesday. Lunch is 12:30 to 13:30, the stand-up is never prompted. */
  const time = (hours: number, minutes = 0, day = 14) => new Date(2026, 9, day, hours, minutes, 0);
  const at = (hours: number, minutes = 0, day = 14) => vi.setSystemTime(time(hours, minutes, day));
  const start = (t: TaskDTO) => engine.startTask(t.id);
  const startAlongside = (t: TaskDTO) => engine.startTask(t.id, false, undefined, undefined, undefined, { alongside: true });
  const sessionOf = (t: TaskDTO) => engine.getOpenSessions().find(s => s.taskId === t.id)!;
  const minutes = (t: TaskDTO) => sessionOf(t).elapsedSeconds / MINUTE;
  const pause = (t: TaskDTO) => engine.pauseSession('user', sessionOf(t).sessionId);
  const stop = (t: TaskDTO) => engine.stopSession('Over', false, { sessionId: sessionOf(t).sessionId });
  /** Keeps tasks running through the interruption that runs now. */
  const keep = (...kept: TaskDTO[]) =>
    engine.keepRunning(engine.getCurrentSession()!.sessionId, kept.map(t => sessionOf(t).sessionId));
  /** Each open session as the database has it: its task and its status. */
  const open = () => Object.fromEntries(
    (dbConn.getDb().prepare("SELECT task_id AS id, status FROM active_sessions WHERE status <> 'COMPLETED' ORDER BY task_id")
      .all() as Array<{ id: string; status: string }>).map(row => [row.id, row.status])
  );
  /** Every entry of a task, in minutes, in the order written. */
  const logged = () => (dbConn.getDb().prepare('SELECT task_id AS id, duration_seconds AS s FROM worklogs ORDER BY rowid')
    .all() as Array<{ id: string; s: number }>).filter(row => row.id.length === 1).map(row => [row.id, row.s / MINUTE]);
  const day = () => worklogs.getWorklogsByDate('2026-10-14');
  const workTime = () => summarizeDay(day()).totalSeconds / MINUTE;
  /** The new entries due to be sent once Undo has passed. */
  const due = () => worklogs.getPendingQueueItems(new Date(Date.now() + UNDO_WINDOW_MS + 1000).toISOString())
    .filter(row => row.operation === 'CREATE')
    .map(row => [row.taskId, row.durationSeconds / MINUTE])
    .sort();
  const newEngine = () => {
    const remote = {
      providerId: 'jira', providerName: 'Jira', minimumLoggableSeconds: 60,
      findWorklog: vi.fn(), updateWorklog: vi.fn(), deleteWorklog: vi.fn(),
      getTaskStanding: async (id: string) => { asked.push(id); return undefined; }
    };
    const providers = {
      getActiveProvider: () => remote,
      getProvider: () => remote,
      getProjects: async () => [PROJECT],
      getTasks: async () => [A, B, C, D, E],
      updateTaskStatus: async () => true,
      updateTaskStatusFor: async () => true,
      logTimeForProvider: () => new Promise(() => undefined)
    } as unknown as ProviderManager;
    const made = new TimeTrackingEngine(new SessionRepository(dbConn), worklogs, tasks, providers, new ProjectRepository(dbConn));
    corrections = new WorklogCorrectionService(worklogs, providers, () => undefined, () => Date.now(), {
      getTask: id => tasks.getTaskById(id),
      destinationOf: id => made.sendDestinationOfTask(id),
      retireAdHocIfUnused: () => undefined
    });
    placing = new InterruptionService({ engine: made, corrections, getTaskKey: id => tasks.getTaskById(id)?.key ?? null });
    return made;
  };
  const newSchedule = () => new ContextScheduleService(
    new PriorityPreemptionEngine(settings), settings, engine, renderer as unknown as DisplayRenderer,
    () => ({ isDestroyed: () => false, webContents: { send } }) as unknown as BrowserWindow
  );
  /** How many times "Back?" was asked since the last count. */
  const questions = () => {
    const count = send.mock.calls.filter(([channel, prompt]) => channel === IPCChannel.ON_RESUME_PROMPT && prompt !== null).length;
    send.mockClear();
    return count;
  };
  /** From 9:00: A and B run, B the main one, and C was paused by the user. */
  const twoRunOnePaused = () => {
    start(C);
    startAlongside(A);
    startAlongside(B);
    pause(C);
  };

  const setUp = () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    at(9);
    dbConn = new DatabaseConnection(':memory:');
    settings = new SettingsRepository(dbConn);
    settings.setSetting('schedule_settings', {
      enableStandupPrompt: false, lunchStartTime: '12:30', lunchEndTime: '13:30', eodWrapUpTime: '23:00'
    });
    new ProjectRepository(dbConn).saveProject(PROJECT);
    tasks = new TaskRepository(dbConn);
    for (const t of [A, B, C, D, E]) tasks.saveTask(t);
    worklogs = new WorklogRepository(dbConn);
    send = vi.fn();
    asked = [];
    engine = newEngine();
    schedule = newSchedule();
    undo = new UndoService();
    finalizeUndoOnStart(engine, undo);
  };
  const tearDown = () => {
    undo.dispose();
    schedule.dispose();
    engine.dispose();
    dbConn.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  };
  /** The same scenario for each variant, each on a day of its own. */
  const forEach = <T,>(variants: readonly T[], scenario: (variant: T) => void) => variants.forEach((variant, index) => {
    if (index > 0) {
      tearDown();
      setUp();
    }
    scenario(variant);
  });

  beforeEach(setUp);
  afterEach(tearDown);

  it('KeepRunning_LeavesNoGap_PauseAgain', () => {
    twoRunOnePaused();
    startAlongside(D);
    at(10);
    const call = schedule.interrupt().sessionId;
    expect(open()).toEqual({ A: 'PAUSED', B: 'PAUSED', C: 'PAUSED', D: 'PAUSED' });

    // Three minutes in, one of them, then another: neither lost a second.
    at(10, 3);
    expect(keep(A)).toEqual([sessionOf(A).sessionId]);
    expect(open()).toEqual({ A: 'TRACKING', B: 'PAUSED', C: 'PAUSED', D: 'PAUSED' });
    expect([minutes(A), minutes(B), minutes(D)]).toEqual([63, 60, 60]);
    keep(B);
    expect([minutes(A), minutes(B)]).toEqual([63, 63]);

    // A second click, a task the user had paused, an interruption that is not
    // the one running: nothing changes, and nobody is told.
    const told = vi.fn();
    const unsubscribe = engine.subscribe(told);
    expect(keep(A, C)).toEqual([]);
    expect(engine.keepRunning('another-one', [sessionOf(D).sessionId])).toEqual([]);
    expect(engine.keepRunning(call, ['no-session'])).toEqual([]);
    expect(told).not.toHaveBeenCalled();
    unsubscribe();
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'PAUSED', D: 'PAUSED' });

    // Paused again, A waits from then.
    at(10, 10);
    pause(A);
    at(10, 20);
    expect([minutes(A), minutes(B), minutes(D)]).toEqual([70, 80, 60]);

    // The call began at 9:50: D, which waits, gives those minutes; A and B none.
    engine.moveInterruptionStart(time(9, 50));
    expect(engine.getCurrentSession()?.elapsedSeconds).toBe(30 * MINUTE);
    expect([minutes(A), minutes(B), minutes(D)]).toEqual([70, 80, 50]);

    // Kept again, A counts them all, and its time is one entry without a cut.
    keep(A);
    expect(minutes(A)).toBe(80);
    at(10, 40);
    engine.backFromInterruption();
    at(11);
    stop(A);
    stop(B);
    expect(logged()).toEqual([['A', 120], ['B', 120]]);

    // Once the interruption is over, its buttons do nothing.
    schedule.interrupt();
    expect(engine.keepRunning(call, [sessionOf(D).sessionId])).toEqual([]);
    engine.backFromInterruption();
    expect(engine.keepRunning(call, [sessionOf(D).sessionId])).toEqual([]);
  });

  it('KeepSeveral_AtOnce_IsToldOnce', () => {
    twoRunOnePaused();
    const call = schedule.interrupt().sessionId;
    const told = vi.fn();
    engine.subscribe(told);
    expect(engine.keepRunning(call, [sessionOf(A).sessionId, sessionOf(B).sessionId])).toHaveLength(2);
    expect(told).toHaveBeenCalledTimes(1);
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'PAUSED' });
  });

  it('EndInterruption_BringsBackThoseThatWaited_UndoToo', () => {
    forEach(['Stop', 'Discard'] as const, how => {
      const deps = () => ({ db: dbConn.getDb(), undo, engine });
      const end = () => (how === 'Stop' ? stopUndoably(deps(), renderer) : discardUndoably(deps()));
      twoRunOnePaused();
      startAlongside(D);
      const ids = Object.fromEntries([A, B, C, D].map(t => [t.id, sessionOf(t).sessionId]));
      at(10);
      schedule.interrupt();
      keep(A, B);
      at(10, 10);
      pause(B);
      const during = { A: 'TRACKING', B: 'PAUSED', C: 'PAUSED', D: 'PAUSED' };
      expect(open()).toEqual(during);

      // Another call right after: nothing changes for the tasks.
      at(10, 15);
      engine.anotherInterruption();
      expect(open()).toEqual(during);

      at(10, 20);
      expect(end().success).toBe(true);
      expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'PAUSED', D: 'TRACKING' });
      expect([minutes(A), minutes(B), minutes(D)]).toEqual([80, 70, 60]);
      expect(Object.fromEntries([A, B, C, D].map(t => [t.id, sessionOf(t).sessionId]))).toEqual(ids);
      expect(questions()).toBe(0);

      // Undone five seconds later: B and D wait again, and A has gone on.
      vi.advanceTimersByTime(5000);
      expect(undo.run()).toBe(true);
      expect(engine.isInterrupted()).toBe(true);
      expect(open()).toEqual(during);
      expect(sessionOf(A).elapsedSeconds).toBe(80 * MINUTE + 5);

      // A was paused by hand after the end: the undo does not start it again.
      end();
      pause(A);
      expect(undo.run()).toBe(true);
      expect(open()).toEqual({ ...during, A: 'PAUSED' });
      end();
      expect(open()).toMatchObject({ B: 'TRACKING', C: 'PAUSED', D: 'TRACKING' });
    });
  });

  it('KeptTaskAndInterruption_BothSent', () => {
    at(10);
    start(A);
    startAlongside(B);
    at(10, 20);
    const first = schedule.interrupt().sessionId;
    keep(A);
    at(10, 30);
    const second = engine.anotherInterruption().sessionId;
    at(10, 40);
    engine.backFromInterruption();

    // On the task that kept running: refused, and it still waits. With
    // another beside it, none is placed.
    const refusal = 'A-1 already counts these minutes';
    expect(() => placing.place([first], A.id)).toThrow(refusal);
    at(11);
    stop(A);
    stop(B);
    expect(() => placing.place([first], A.id)).toThrow(refusal);
    expect(() => placing.place([second, first], A.id)).toThrow(refusal);
    expect(placing.getToPlace().map(f => f.id)).toEqual([first, second]);
    // B's pause is long enough to cut its time in two entries.
    expect(logged()).toEqual([['A', 60], ['B', 20], ['B', 20]]);

    placing.place([first], C.id);
    placing.place([second], D.id);
    expect(due()).toEqual([['A', 60], ['B', 20], ['B', 20], ['C', 10], ['D', 10]]);
    expect(workTime()).toBe(60);

    // B waited: made to cover the call by hand, the overlap is a real one, and held.
    const { id, startedAtUtc, comment } = day().find(entry => entry.taskId === 'B' && entry.startedAtUtc === time(10).toISOString())!;
    corrections.correct(id, { startedAtUtc, comment: comment ?? '', durationSeconds: 40 * MINUTE });
    expect(due()).toEqual([['A', 60], ['B', 20], ['B', 40]]);
  });

  it('PlaceOnTheTaskThatWaited_OrThatNoLongerHasTheMinutes_IsAccepted', () => {
    at(10);
    start(A);
    startAlongside(B);
    at(10, 20);
    const call = schedule.interrupt().sessionId;
    keep(A);
    at(10, 30);
    const second = engine.anotherInterruption().sessionId;
    pause(A);
    at(10, 40);
    engine.backFromInterruption();
    // A waited through the second one, and B through both.
    placing.place([second], A.id);
    at(11);
    stop(A);
    stop(B);
    // Its time moved to C: there the minutes are, and not on A any more.
    const entry = day().find(log => log.taskId === 'A' && log.durationSeconds === 50 * MINUTE)!;
    corrections.reassign(entry.id, C.id);
    expect(() => placing.place([call], C.id)).toThrow('C-1 already counts these minutes');
    placing.place([call], A.id);
    expect(placing.getToPlace()).toEqual([]);
    expect(due()).toEqual([['A', 10], ['A', 10], ['B', 20], ['B', 20], ['C', 50]]);
  });

  it('TaskChosenWhileItRuns_NeverOneThatKeepsRunning', () => {
    start(A);
    startAlongside(B);
    at(10);
    const call = schedule.interrupt().sessionId;
    // Chosen first, then kept: the choice goes, and the interruption waits.
    engine.chooseTaskForInterruption(A.id);
    keep(A);
    expect(engine.getCurrentSession()?.interruption?.chosenTask).toBeUndefined();
    expect(() => engine.chooseTaskForInterruption(A.id)).toThrow('A-1 already counts these minutes');
    // Given to it at once: refused before anything ends.
    expect(() => engine.assignSessionToTask(A.id)).toThrow('A-1 already counts these minutes');
    expect(engine.getCurrentSession()?.sessionId).toBe(call);
    at(10, 10);
    engine.stopSession();
    expect(placing.getToPlace().map(f => f.id)).toEqual([call]);
  });

  it('KeptTask_LunchStandupEndOfDay', async () => {
    const back = { A: 'TRACKING', B: 'TRACKING', C: 'PAUSED' };
    twoRunOnePaused();
    at(12);
    schedule.interrupt();
    keep(A);

    // Lunch pauses A with B, and one answer brings both back, from lunch's end.
    at(12, 30);
    schedule.evaluateSchedule();
    schedule.answerLunchQuestion(true);
    expect(open()).toEqual({ A: 'PAUSED', B: 'PAUSED', C: 'PAUSED' });
    send.mockClear();
    at(13, 30);
    schedule.evaluateSchedule();
    schedule.evaluateSchedule();
    expect(questions()).toBe(1);
    at(13, 40);
    schedule.answerResumePrompt(true);
    expect(open()).toEqual(back);
    expect([minutes(A), minutes(B)]).toEqual([220, 190]);

    // The stand-up: A until the user joined, B until the interruption, D until its own pause.
    startAlongside(D);
    engine.setMainSession(sessionOf(B).sessionId);
    at(14);
    schedule.interrupt();
    keep(A, D);
    at(14, 12);
    pause(D);
    at(14, 15);
    schedule.joinStandup(time(14, 10));
    const today = logged();
    expect(today.filter(([id]) => id === 'A').reduce((sum, [, m]) => sum + Number(m), 0)).toBe(250);
    expect(today.filter(([id]) => id === 'B').reduce((sum, [, m]) => sum + Number(m), 0)).toBe(210);
    expect(today.filter(([id]) => id === 'D')).toEqual([['D', 30]]);
    at(14, 30);
    engine.stopSession('Stand-up over');
    await Promise.resolve();
    expect(open()).toEqual({ ...back, D: 'TRACKING' });
    expect([minutes(A), minutes(B), minutes(D)]).toEqual([0, 0, 0]);
    expect(questions()).toBe(0);

    // End my day stops and logs them all, and its Undo puts everything back.
    at(17);
    schedule.interrupt();
    keep(A);
    at(17, 30);
    const before = logged().length;
    endDayUndoably({ db: dbConn.getDb(), undo, engine }, () => schedule.stopForWrapUp());
    expect(open()).toEqual({});
    expect(logged().slice(before)).toEqual(expect.arrayContaining([['A', 180], ['B', 150], ['D', 150]]));
    expect(undo.run()).toBe(true);
    expect(open()).toEqual({ A: 'TRACKING', B: 'PAUSED', C: 'PAUSED', D: 'PAUSED' });
    expect(engine.isInterrupted()).toBe(true);
  });

  it('KeepRunning_InLunchsHour_LunchStillAsks', () => {
    twoRunOnePaused();
    at(12, 20);
    schedule.interrupt();

    // A click just before lunch's check, and one while it asks: they say
    // which tasks wait, not that the user works through lunch.
    at(12, 30);
    keep(A);
    at(12, 31);
    schedule.evaluateSchedule();
    expect(schedule.getCeremonyPrompt()).toMatchObject({ type: 'LUNCH' });
    keep(B);
    at(12, 32);
    schedule.evaluateSchedule();
    expect(settings.getSetting(ContextScheduleService.LUNCH_SKIPPED_KEY, null)).toBeNull();
    expect(schedule.answerLunchQuestion(true)).toBe(true);
    expect(open()).toEqual({ A: 'PAUSED', B: 'PAUSED', C: 'PAUSED' });
    expect([minutes(A), minutes(B)]).toEqual([212, 212]);
  });

  it('OneTaskOnly_KeptOrNot_TheStandupBringsItBack', async () => {
    for (const kept of [true, false]) {
      start(A);
      schedule.interrupt();
      if (kept) keep(A);
      schedule.joinStandup();
      engine.stopSession('Stand-up over');
      await Promise.resolve();
      expect(open()).toEqual({ A: 'TRACKING' });
      expect(questions()).toBe(0);
    }
  });

  it('ForgottenNight_AsksAboutTheKeptMainTask', () => {
    forEach(['overnight', 'closed'] as const, cause => {
      let lastInput = Date.now();
      const newForgotten = () => new ForgottenSessionService(
        engine, settings, new PresenceMonitor(settings, () => (Date.now() - lastInput) / 1000)
      );
      const back = (hours: number, minutes = 0, date = 14) => {
        at(hours, minutes, date);
        lastInput = Date.now();
      };
      let forgotten = newForgotten();
      twoRunOnePaused();
      startAlongside(D);
      engine.setMainSession(sessionOf(A).sessionId);
      back(10);
      schedule.interrupt();
      keep(A, D);
      back(10, 30);
      forgotten.check();

      // The app dies during the call; it is opened again hours later.
      forgotten.dispose();
      schedule.dispose();
      engine.dispose();
      if (cause === 'overnight') back(9, 0, 15);
      else back(16);
      engine = newEngine();
      engine.initialize();
      schedule = newSchedule();
      forgotten = newForgotten();
      forgotten.check({ atStart: true });

      // Paused at the last activity, and nothing logged before the answers.
      expect(open()).toEqual({ A: 'PAUSED', B: 'PAUSED', C: 'PAUSED', D: 'PAUSED' });
      expect([minutes(A), minutes(B), minutes(D)]).toEqual([90, 60, 90]);
      expect(logged()).toEqual([]);
      expect(forgotten.getReview()).toMatchObject({ taskKey: 'A-1', cause });
      forgotten.resolve({ action: 'stop', endUtc: time(10, 15).toISOString() });
      expect(forgotten.getReview()?.taskKey).toBe('D-1');
      forgotten.resolve({ action: 'stop', endUtc: time(10, 30).toISOString() });
      expect(forgotten.getReview()).toBeNull();
      expect(logged()).toEqual([['A', 75], ['D', 90]]);
      expect(open()).toEqual({ B: 'PAUSED', C: 'PAUSED' });
      forgotten.dispose();
    });
  });

  it('ProviderCheck_EachMinute_CoversAKeptTask_NotOneThatWaits', async () => {
    start(A);
    startAlongside(B);
    schedule.interrupt();
    keep(A);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set(['A']));
  });
});
