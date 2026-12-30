import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BrowserWindow } from 'electron';
import Database from 'better-sqlite3';
import { DatabaseConnection } from '../src/main/db/database-connection';
import { checkMigration } from '../src/main/db/migration-check';
import { MIGRATIONS, runMigrations } from '../src/main/db/migrations';
import { SessionRepository } from '../src/main/db/repositories/session-repository';
import { WorklogRepository } from '../src/main/db/repositories/worklog-repository';
import { TaskRepository } from '../src/main/db/repositories/task-repository';
import { ProjectRepository } from '../src/main/db/repositories/project-repository';
import { SettingsRepository } from '../src/main/db/repositories/settings-repository';
import { TimeTrackingEngine } from '../src/main/engine/time-tracking-engine';
import { PriorityPreemptionEngine } from '../src/main/services/priority-preemption-engine';
import { ContextScheduleService } from '../src/main/services/context-schedule-service';
import { ForgottenSessionService } from '../src/main/services/forgotten-session-service';
import { PresenceMonitor } from '../src/main/services/presence-monitor';
import { UndoService } from '../src/main/services/undo-service';
import { discardUndoably, endDayUndoably, finalizeUndoOnStart, stopUndoably } from '../src/main/services/undoable-commands';
import type { DisplayRenderer } from '../src/main/hardware/display-renderer';
import type { ProviderManager } from '../src/main/providers/provider-manager';
import type { TaskStanding } from '../src/main/providers/task-provider-interface';
import { IPCChannel } from '../src/shared/ipc-channels';
import { TaskOwnership } from '../src/shared/task-ownership';
import { ProjectDTO, TaskDTO } from '../src/shared/dtos';

/**
 * Several tasks timed at once: one open session per task, one of them the
 * main task, which a command that names none acts on.
 *
 * Real engine, schedule, forgotten-session check, undo and repositories on a
 * database in memory; the clock, the provider and the renderer are faked.
 * What is open is read from the database, never from the engine alone.
 */
describe('Several tasks timed at once', () => {
  const PROJECT: ProjectDTO = { id: 'P', key: 'P', name: 'Project', providerId: 'jira' } as ProjectDTO;
  const task = (id: string): TaskDTO => ({ id, projectId: 'P', key: `${id}-1`, title: `Task ${id}`, status: 'todo' });
  const A = task('A');
  const B = task('B');
  const C = task('C');
  const D = task('D');
  const MINUTE = 60;
  const HOUR = 3600;

  let dbConn: DatabaseConnection;
  let settings: SettingsRepository;
  let tasks: TaskRepository;
  let worklogs: WorklogRepository;
  let engine: TimeTrackingEngine;
  let schedule: ContextScheduleService;
  let undo: UndoService;
  let send: ReturnType<typeof vi.fn>;
  let remoteTasks: TaskDTO[];
  let standings: Record<string, TaskStanding>;
  let moved: string[];
  const renderer = {
    renderTaskCompletionConfetti: vi.fn(), renderTaskLogged: vi.fn(), setContextMode: vi.fn(),
    renderResumePrompt: vi.fn(), renderCeremonyPrompt: vi.fn()
  };

  /** 14 October 2026 is a Wednesday. Lunch is 12:30 to 13:30, the stand-up is never prompted. */
  const at = (hours: number, minutes = 0, day = 14) => vi.setSystemTime(new Date(2026, 9, day, hours, minutes, 0));
  const start = (t: TaskDTO) => engine.startTask(t.id);
  const startAlongside = (t: TaskDTO) => engine.startTask(t.id, false, undefined, undefined, undefined, { alongside: true });
  /** Each open session as the database has it: its task and its status. */
  const open = () => Object.fromEntries(
    (dbConn.getDb().prepare("SELECT task_id AS id, status FROM active_sessions WHERE status <> 'COMPLETED' ORDER BY task_id")
      .all() as Array<{ id: string; status: string }>).map(row => [row.id, row.status])
  );
  const sessionOf = (t: TaskDTO) => engine.getOpenSessions().find(s => s.taskId === t.id)!;
  const elapsed = (t: TaskDTO) => sessionOf(t).elapsedSeconds;
  /** Every entry logged, by task, in the order written. */
  const logged = () =>
    (dbConn.getDb().prepare('SELECT task_id AS id, duration_seconds AS s FROM worklogs ORDER BY rowid').all() as Array<{ id: string; s: number }>)
      .map(row => [row.id, row.s]);
  const remote = {
    providerId: 'jira',
    providerName: 'Jira',
    minimumLoggableSeconds: 60,
    getTaskStanding: async (id: string) => standings[id]
  };
  const newEngine = () => new TimeTrackingEngine(
    new SessionRepository(dbConn), worklogs, tasks, {
      getActiveProvider: () => remote,
      getProvider: () => remote,
      getProjects: async () => [PROJECT],
      getTasks: async () => remoteTasks,
      updateTaskStatus: async (id: string, status: string) => { moved.push(`${id}:${status}`); return true; },
      updateTaskStatusFor: async (_p: string, id: string, status: string) => { moved.push(`${id}:${status}`); return true; },
      logTimeForProvider: () => new Promise(() => undefined)
    } as unknown as ProviderManager,
    new ProjectRepository(dbConn)
  );
  const newSchedule = () => new ContextScheduleService(
    new PriorityPreemptionEngine(settings), settings, engine, renderer as unknown as DisplayRenderer,
    () => ({ isDestroyed: () => false, webContents: { send } }) as unknown as BrowserWindow
  );
  /** How many times "Back?" was asked since the last count. */
  const questions = () => {
    const asked = send.mock.calls.filter(([channel, prompt]) => channel === IPCChannel.ON_RESUME_PROMPT && prompt !== null).length;
    send.mockClear();
    return asked;
  };

  beforeEach(() => {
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
    for (const t of [A, B, C, D]) tasks.saveTask(t);
    worklogs = new WorklogRepository(dbConn);
    remoteTasks = [A, B, C, D];
    standings = {};
    moved = [];
    send = vi.fn();
    engine = newEngine();
    schedule = newSchedule();
    undo = new UndoService();
    // As main wires it: the engine's listeners hear every tick, so a Stop
    // held for Undo meets the tasks still running a second later.
    finalizeUndoOnStart(engine, undo);
  });

  afterEach(() => {
    undo.dispose();
    schedule.dispose();
    engine.dispose();
    dbConn.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('Alongside_EachKeepsItsTime_AndMovesToInProgress', async () => {
    start(A);
    await vi.advanceTimersByTimeAsync(MINUTE * 1000);
    startAlongside(B);
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
    const first = sessionOf(A).sessionId;

    // A start moves its task after two minutes of timing, each on its own clock.
    await vi.advanceTimersByTimeAsync(MINUTE * 1000 + 1000);
    expect(moved).toEqual(['A:in_progress']);
    await vi.advanceTimersByTimeAsync(MINUTE * 1000);
    expect(moved).toEqual(['A:in_progress', 'B:in_progress']);

    // Already running: it goes on, with no second timer and nothing logged.
    at(9, 10);
    expect(startAlongside(A).sessionId).toBe(first);
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
    expect(logged()).toEqual([]);
    expect([elapsed(A), elapsed(B)]).toEqual([10 * MINUTE, 9 * MINUTE]);

    // A pause of one takes nothing off the other.
    engine.pauseSession('user', sessionOf(B).sessionId);
    at(9, 15);
    expect(open()).toEqual({ A: 'TRACKING', B: 'PAUSED' });
    engine.resumeSession(undefined, { sessionId: sessionOf(B).sessionId });
    at(9, 20);
    expect([elapsed(A), elapsed(B)]).toEqual([20 * MINUTE, 14 * MINUTE]);

    engine.stopSession('Over', false, { sessionId: sessionOf(B).sessionId });
    at(9, 30);
    engine.stopSession('Over');
    expect(logged()).toEqual([['B', 14 * MINUTE], ['A', 30 * MINUTE]]);
  });

  it('NormalStart_ReplacesOnlyTheMainTask', () => {
    start(A);
    at(9, 10);
    startAlongside(B);
    at(9, 20);

    // B is the main task, the last one started: it alone makes way.
    start(C);
    expect(open()).toEqual({ A: 'TRACKING', C: 'TRACKING' });
    expect(logged()).toEqual([['B', 10 * MINUTE]]);
    expect(engine.getCurrentSession()?.taskId).toBe('C');

    // The user makes A the main one, and a restart remembers it.
    engine.setMainSession(sessionOf(A).sessionId);
    schedule.dispose();
    engine.dispose();
    engine = newEngine();
    schedule = newSchedule();
    expect(engine.initialize()?.taskId).toBe('A');
    at(9, 30);
    start(D);
    expect(open()).toEqual({ C: 'TRACKING', D: 'TRACKING' });
    expect(logged()).toEqual([['B', 10 * MINUTE], ['A', 30 * MINUTE]]);

    // A normal start of a task already running: it takes over, on the same timer.
    const running = sessionOf(C).sessionId;
    at(9, 40);
    expect(start(C).sessionId).toBe(running);
    expect(open()).toEqual({ C: 'TRACKING' });
    expect(elapsed(C)).toBe(20 * MINUTE);

    // The main task stops: one still running takes its place before a paused one.
    startAlongside(A);
    startAlongside(B);
    engine.pauseSession('user', sessionOf(A).sessionId);
    engine.stopSession('Over');
    expect(engine.getCurrentSession()).toMatchObject({ taskId: 'C', status: 'TRACKING' });
  });

  it('StopOne_WhileOthersRun_UndoBringsItBack', () => {
    const deps = { db: dbConn.getDb(), undo, engine };
    start(A);
    at(9, 10);
    startAlongside(B);
    at(9, 30);
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
    const stopped = sessionOf(A).sessionId;

    stopUndoably(deps, renderer, 'Over', false, stopped);
    expect(open()).toEqual({ B: 'TRACKING' });
    expect(logged()).toEqual([['A', 30 * MINUTE]]);

    // B goes on, one tick a second, and none of them makes the stop final.
    vi.advanceTimersByTime(9_000);
    expect(undo.run()).toBe(true);
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
    expect(sessionOf(A).sessionId).toBe(stopped);
    expect(logged()).toEqual([]);
    expect([elapsed(A), elapsed(B)]).toEqual([30 * MINUTE + 9, 20 * MINUTE + 9]);

    // The main one the same, and it is the main one again.
    stopUndoably(deps, renderer, 'Over');
    expect(engine.getCurrentSession()?.taskId).toBe('A');
    vi.advanceTimersByTime(5_000);
    expect(undo.run()).toBe(true);
    expect(engine.getCurrentSession()).toMatchObject({ taskId: 'B', elapsedSeconds: 20 * MINUTE + 14 });
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });

    // A task started since does make it final: the user has moved on.
    stopUndoably(deps, renderer, 'Over');
    startAlongside(C);
    expect(undo.run()).toBe(false);
    expect(open()).toEqual({ A: 'TRACKING', C: 'TRACKING' });

    // Left alone, it is final after ten seconds.
    stopUndoably(deps, renderer, 'Over');
    vi.advanceTimersByTime(10_000);
    expect(undo.run()).toBe(false);
    expect(open()).toEqual({ A: 'TRACKING' });
  });

  it('EndDay_StopsEveryTask_UndoBringsAllBack', () => {
    const deps = { db: dbConn.getDb(), undo, engine };
    const endDay = () => endDayUndoably(deps, () => schedule.stopForWrapUp());
    start(A);
    startAlongside(B);
    at(9, 10);
    startAlongside(C);
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'TRACKING' });
    engine.pauseSession('user', sessionOf(B).sessionId);
    at(10);

    endDay();
    expect(open()).toEqual({});
    expect(Object.fromEntries(logged())).toEqual({ A: HOUR, B: 10 * MINUTE, C: 50 * MINUTE });
    expect(logged()).toHaveLength(3);

    vi.advanceTimersByTime(9_000);
    expect(undo.run()).toBe(true);
    expect(open()).toEqual({ A: 'TRACKING', B: 'PAUSED', C: 'TRACKING' });
    expect(logged()).toEqual([]);
    expect(engine.getCurrentSession()?.taskId).toBe('C');
    expect([elapsed(A), elapsed(B), elapsed(C)]).toEqual([HOUR + 9, 10 * MINUTE, 50 * MINUTE + 9]);

    // During an interruption: it ends with the tasks it holds, and Undo brings it back with them.
    schedule.interrupt();
    vi.advanceTimersByTime(5 * MINUTE * 1000);
    endDay();
    expect(open()).toEqual({});
    expect(engine.isInterrupted()).toBe(false);
    expect(undo.run()).toBe(true);
    expect(engine.isInterrupted()).toBe(true);
    expect(open()).toEqual({ A: 'PAUSED', B: 'PAUSED', C: 'PAUSED' });
    engine.backFromInterruption();
    expect(open()).toEqual({ A: 'TRACKING', B: 'PAUSED', C: 'TRACKING' });
  });

  it('Breaks_HoldEveryTask_BringBackOnlyThoseThatRan', async () => {
    const held = { A: 'PAUSED', B: 'PAUSED', C: 'PAUSED' };
    const back = { A: 'TRACKING', B: 'TRACKING', C: 'PAUSED' };
    start(A);
    startAlongside(C);
    startAlongside(B);
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'TRACKING' });
    engine.pauseSession('user', sessionOf(C).sessionId);

    // An interruption, and Back.
    at(10);
    schedule.interrupt();
    expect(open()).toEqual(held);
    at(10, 20);
    engine.backFromInterruption();
    expect(open()).toEqual(back);
    expect([elapsed(A), elapsed(B), elapsed(C)]).toEqual([HOUR, HOUR, 0]);

    // One stopped without Back: one question, whose yes brings both back.
    at(11);
    schedule.interrupt();
    engine.stopInterruption();
    expect(open()).toEqual(held);
    expect(questions()).toBe(1);
    schedule.answerResumePrompt(true);
    expect(open()).toEqual(back);

    // Lunch pauses both, and asks once when it is over.
    at(12, 30);
    schedule.evaluateSchedule();
    expect(open()).toEqual(held);
    expect(questions()).toBe(0);
    at(13, 30);
    schedule.evaluateSchedule();
    schedule.evaluateSchedule();
    expect(questions()).toBe(1);
    at(13, 40);
    schedule.answerResumePrompt(true);
    expect(open()).toEqual(back);
    // From lunch's end, not from the answer: each has worked 9:00 to 12:30 less the call, then ten minutes.
    expect([elapsed(A), elapsed(B), elapsed(C)]).toEqual([3 * HOUR + 20 * MINUTE, 3 * HOUR + 20 * MINUTE, 0]);

    // Away pauses nothing.
    schedule.enterAwayMode();
    expect(open()).toEqual(back);
    schedule.exitAwayMode();

    // The stand-up stops both, and starts them again together, unasked.
    at(14);
    schedule.joinStandup();
    expect(Object.values(open()).sort()).toEqual(['PAUSED', 'TRACKING']);
    expect(open().C).toBe('PAUSED');
    at(14, 15);
    engine.stopSession('Stand-up over');
    await Promise.resolve();
    expect(open()).toEqual(back);
    expect([elapsed(A), elapsed(B)]).toEqual([0, 0]);
    expect(engine.getCurrentSession()?.taskId).toBe('B');
    expect(questions()).toBe(0);

    // "Not now" is for both as well, and nothing started later brings them back.
    schedule.interrupt();
    engine.stopInterruption();
    expect(questions()).toBe(1);
    schedule.answerResumePrompt(false);
    startAlongside(D);
    expect(open()).toEqual({ ...held, D: 'TRACKING' });
  });

  it('ForgottenNight_AsksForEachTask_AnswersStaySeparate', () => {
    let lastInput = Date.now();
    const newForgotten = () => new ForgottenSessionService(
      engine, settings, new PresenceMonitor(settings, () => (Date.now() - lastInput) / 1000)
    );
    let forgotten = newForgotten();
    const back = (hours: number, minutes = 0, day = 14) => {
      at(hours, minutes, day);
      lastInput = Date.now();
    };
    back(10);
    start(A);
    back(11);
    startAlongside(B);
    back(12);
    startAlongside(C);
    back(18);
    forgotten.check();

    // The app dies, and is started again the next morning: all three are still open.
    forgotten.dispose();
    schedule.dispose();
    engine.dispose();
    back(9, 0, 15);
    engine = newEngine();
    engine.initialize();
    schedule = newSchedule();
    forgotten = newForgotten();
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'TRACKING' });

    // Each is paused at the last activity, and nothing is logged before its answer.
    forgotten.check({ atStart: true });
    expect(open()).toEqual({ A: 'PAUSED', B: 'PAUSED', C: 'PAUSED' });
    expect([elapsed(A), elapsed(B), elapsed(C)]).toEqual([8 * HOUR, 7 * HOUR, 6 * HOUR]);
    expect(logged()).toEqual([]);

    // The main one first: it stopped at 17:00, and only it.
    const asked = forgotten.getReview()!;
    expect(asked.taskKey).toBe('C-1');
    const at17 = new Date(2026, 9, 14, 17).toISOString();
    expect(forgotten.resolve({ action: 'stop', endUtc: at17, sessionId: asked.sessionId })).toBe(true);
    expect(logged()).toEqual([['C', 5 * HOUR]]);
    expect(open()).toEqual({ A: 'PAUSED', B: 'PAUSED' });

    // The next question. The same answer sent twice does not answer it, and
    // the answer is about B even while A is the main task.
    expect(forgotten.getReview()?.taskKey).toBe('B-1');
    engine.setMainSession(sessionOf(A).sessionId);
    expect(forgotten.resolve({ action: 'stop', endUtc: at17, sessionId: asked.sessionId })).toBe(false);
    // Logged, and started again now: the question about A stays.
    expect(forgotten.resolve({ action: 'restart', endUtc: at17 })).toBe(true);
    expect(logged()).toEqual([['C', 5 * HOUR], ['B', 6 * HOUR]]);
    expect(open()).toEqual({ A: 'PAUSED', B: 'TRACKING' });
    expect(elapsed(B)).toBe(0);
    expect(engine.getCurrentSession()?.taskId).toBe('A');

    // A did run all night.
    expect(forgotten.getReview()?.taskKey).toBe('A-1');
    engine.setMainSession(sessionOf(B).sessionId);
    expect(forgotten.resolve({ action: 'keep' })).toBe(true);
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
    expect(elapsed(A)).toBe(23 * HOUR);
    expect(forgotten.getReview()).toBeNull();
    expect(logged()).toHaveLength(2);
    forgotten.dispose();
  });

  it('Sync_KeepsEveryRunningTask', async () => {
    const sync = () => engine.getSyncWorker().syncTasksAndProjects();
    await sync();
    start(A);
    startAlongside(B);
    startAlongside(C);
    startAlongside(D);
    at(10);

    // Closed, deleted and given away; D alone is still in the list.
    remoteTasks = [D];
    standings = {
      A: { state: 'closed' },
      B: { state: 'gone' },
      C: { state: 'open', ownership: TaskOwnership.OTHER, assigneeName: 'Rin Okada' }
    };
    await sync();
    await sync();

    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'TRACKING', D: 'TRACKING' });
    expect([A, B, C, D].map(t => sessionOf(t).taskLeftBecause)).toEqual(['closed', 'gone', 'reassigned', undefined]);
    expect([A, B, C].map(t => tasks.getTaskById(t.id)?.title)).toEqual([A.title, B.title, C.title]);

    at(11);
    for (const t of [A, B, C]) engine.stopSession('Over', false, { sessionId: sessionOf(t).sessionId });
    expect(logged()).toEqual([['A', 2 * HOUR], ['B', 2 * HOUR], ['C', 2 * HOUR]]);
    expect(open()).toEqual({ D: 'TRACKING' });
    // Kept only while they ran.
    await sync();
    expect([A, B, C, D].map(t => tasks.isListed(t.id))).toEqual([false, false, false, true]);
  });

  describe('the rarer ways through', () => {
    /** A, C paused by the user, and B the main one. */
    const twoRunOnePaused = () => {
      start(A);
      startAlongside(C);
      startAlongside(B);
      engine.pauseSession('user', sessionOf(C).sessionId);
    };
    const lastQuestion = () => schedule.getResumePrompt()?.taskKey;

    it('Alongside_DuringAnInterruption_IsRefused_AndSoIsChoosingTheMainTask', () => {
      start(A);
      startAlongside(B);
      schedule.interrupt();

      expect(() => startAlongside(C)).toThrow(/interruption/i);
      expect(() => engine.setMainSession(sessionOf(A).sessionId)).toThrow(/interruption/i);
      expect(() => engine.resumeSession(undefined, { sessionId: sessionOf(A).sessionId })).toThrow(/interruption/i);
      engine.backFromInterruption();
      expect(() => engine.setMainSession('no-such-session')).toThrow(/no-such-session/);
      expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
    });

    it('MainPaused_TheOthersTimeAndTheirStartGoOn', async () => {
      start(A);
      startAlongside(B);
      const ticks = vi.fn();
      engine.pauseSession();
      engine.on('tick', ticks);

      await vi.advanceTimersByTimeAsync(121_000);

      expect(moved).toEqual(['A:in_progress']);
      // Nothing the main task shows moves, so nothing is redrawn.
      expect(ticks).not.toHaveBeenCalled();
      engine.resumeSession();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(ticks).toHaveBeenCalledTimes(1);
    });

    it('InterruptionMovedEarlier_AndTimeGivenToOne_ComeOffEveryTask', () => {
      start(A);
      startAlongside(B);
      at(10);
      schedule.interrupt();
      engine.moveInterruptionStart(new Date(2026, 9, 14, 9, 50));
      at(10, 20);
      engine.backFromInterruption();
      expect([elapsed(A), elapsed(B)]).toEqual([50 * MINUTE, 50 * MINUTE]);

      at(11);
      engine.interruptionBetween(new Date(2026, 9, 14, 10, 30).toISOString(), new Date(2026, 9, 14, 10, 40).toISOString());
      expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
      expect([elapsed(A), elapsed(B)]).toEqual([80 * MINUTE, 80 * MINUTE]);
    });

    it('Lunch_DuringAnInterruption_AsksOnceForEveryTaskItHeld', () => {
      twoRunOnePaused();
      at(12, 25);
      schedule.interrupt();
      at(12, 30);
      schedule.evaluateSchedule();
      schedule.answerLunchQuestion(true);
      send.mockClear();
      at(13, 30);
      schedule.evaluateSchedule();
      expect(questions()).toBe(1);

      schedule.answerResumePrompt(true);

      expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'PAUSED' });
      expect(elapsed(A)).toBe(205 * MINUTE);
    });

    it('Lunch_WorkedThrough_TakesEveryPauseBack', () => {
      twoRunOnePaused();
      at(12, 30);
      schedule.evaluateSchedule();
      at(13, 30);
      schedule.evaluateSchedule();

      schedule.answerResumePrompt(true, 0, true);

      expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'PAUSED' });
      expect([elapsed(A), elapsed(B)]).toEqual([270 * MINUTE, 270 * MINUTE]);
    });

    it('Lunch_MainPausedBefore_AsksAboutTheOneThatRan', () => {
      start(A);
      startAlongside(B);
      engine.pauseSession();
      at(12, 30);
      schedule.evaluateSchedule();
      at(13, 30);
      schedule.evaluateSchedule();
      expect(lastQuestion()).toBe('A-1');

      schedule.answerResumePrompt(true);

      expect(open()).toEqual({ A: 'TRACKING', B: 'PAUSED' });
      expect(engine.getCurrentSession()?.taskId).toBe('B');
    });

    it('Lunch_TheTaskAskedAboutIsStopped_TheQuestionIsAboutTheOther', () => {
      twoRunOnePaused();
      at(12, 30);
      schedule.evaluateSchedule();
      at(13, 30);
      schedule.evaluateSchedule();
      expect(lastQuestion()).toBe('B-1');

      engine.stopSession('Over');
      expect(lastQuestion()).toBe('A-1');
      schedule.answerResumePrompt(true);

      expect(open()).toEqual({ A: 'TRACKING', C: 'PAUSED' });
    });

    it('Lunch_DuringTheStandup_EveryTaskComesBackAfterOneQuestion', async () => {
      twoRunOnePaused();
      at(12, 15);
      schedule.joinStandup();
      startAlongside(D);
      at(12, 30);
      schedule.evaluateSchedule();
      await Promise.resolve();
      expect(open()).toEqual({ C: 'PAUSED', D: 'PAUSED' });
      send.mockClear();
      at(13, 30);
      schedule.evaluateSchedule();
      expect(questions()).toBe(1);

      schedule.answerResumePrompt(true);

      expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'PAUSED', D: 'TRACKING' });
    });

    it('Standup_OneTaskLeftTheListMeanwhile_TheOtherRestarts_OneQuestionAboutIt', async () => {
      await engine.getSyncWorker().syncTasksAndProjects();
      start(A);
      startAlongside(B);
      schedule.joinStandup();
      remoteTasks = [B, C, D];
      await engine.getSyncWorker().syncTasksAndProjects();
      engine.stopSession('Stand-up over');
      await Promise.resolve();

      expect(open()).toEqual({ B: 'TRACKING' });
      expect(questions()).toBe(1);
      expect(lastQuestion()).toBe('A-1');
      schedule.answerResumePrompt(true);
      expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
    });

    it('Standup_AnotherTaskStartedInItsPlace_NothingComesBack', async () => {
      twoRunOnePaused();
      schedule.joinStandup();

      start(D);
      await Promise.resolve();

      expect(open()).toEqual({ C: 'PAUSED', D: 'TRACKING' });
    });

    it('DiscardOne_WhileOthersRun_UndoBringsItBack', () => {
      start(A);
      startAlongside(B);
      at(9, 30);

      discardUndoably({ db: dbConn.getDb(), undo, engine }, sessionOf(A).sessionId);
      expect(open()).toEqual({ B: 'TRACKING' });
      vi.advanceTimersByTime(3_000);
      expect(undo.run()).toBe(true);

      expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
      expect(elapsed(A)).toBe(30 * MINUTE + 3);
    });

    it('MoveTheMainTasksTimer_TheOthersRunOn', () => {
      start(A);
      startAlongside(B);
      at(9, 30);
      const placed = vi.fn();

      engine.moveSessionTo(D.id, placed);

      expect(placed).toHaveBeenCalledTimes(1);
      expect(placed).toHaveBeenCalledWith(expect.any(String), D.id);
      expect(open()).toEqual({ A: 'TRACKING', D: 'TRACKING' });
      expect(engine.getCurrentSession()?.taskId).toBe('D');
    });

    it('AssignOwnWork_ToATaskAlreadyTimed_IsRefused', () => {
      start(A);
      engine.startTask('', true, 'Call with Marc', undefined, undefined, { alongside: true });

      expect(() => engine.assignSessionToTask(A.id)).toThrow(/A-1/);

      expect(Object.values(open())).toEqual(['TRACKING', 'TRACKING']);
    });
  });

  it('Migration_SeveralOpenTasks_LosesNothing', () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys = ON');
      // As the version before leaves it: one task running, a day's history, one entry not sent yet.
      for (const migration of MIGRATIONS.filter(m => m.version <= 19)) migration.up(db);
      db.pragma('user_version = 19');
      db.prepare("INSERT OR IGNORE INTO projects (id, key, name, created_at_utc) VALUES ('P', 'P', 'Project', '2026-10-14T07:00:00.000Z')").run();
      for (const id of ['A', 'B']) {
        db.prepare("INSERT INTO tasks (id, project_id, key, title, status, created_at_utc) VALUES (?, 'P', ?, 'Task', 'todo', '2026-10-14T07:00:00.000Z')").run(id, `${id}-1`);
      }
      const session = (id: string, taskId: string, status: string, startUtc: string) =>
        db.prepare(
          `INSERT INTO active_sessions (id, project_id, task_id, task_key, task_title, start_time_utc, status, total_paused_seconds)
           VALUES (?, 'P', ?, ?, 'Task', ?, ?, 90)`
        ).run(id, taskId, `${taskId}-1`, startUtc, status);
      session('s1', 'A', 'COMPLETED', '2026-10-14T07:00:00.000Z');
      session('s2', 'A', 'TRACKING', '2026-10-14T08:00:00.000Z');
      db.prepare(
        `INSERT INTO worklogs (id, session_id, task_id, duration_seconds, started_at_utc, comment, created_at_utc)
         VALUES ('w1', 's1', 'A', 3510, '2026-10-14T07:00:00.000Z', 'work', '2026-10-14T08:00:00.000Z')`
      ).run();
      db.prepare(
        `INSERT INTO worklog_sync_queue (id, provider_id, task_id, duration_seconds, started_at_utc, comment, created_at_utc, status, worklog_id)
         VALUES ('q1', 'jira', 'A', 3510, '2026-10-14T07:00:00.000Z', 'work', '2026-10-14T08:00:00.000Z', 'PENDING', 'w1')`
      ).run();
      const rows = () => ['tasks', 'worklogs', 'worklog_sync_queue'].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());
      const openRow = () => db.prepare(
        "SELECT id, task_id, start_time_utc, status, total_paused_seconds FROM active_sessions WHERE status <> 'COMPLETED' ORDER BY id"
      ).all();
      // Migration 21 adds a column to the entries, empty here: nothing else may change.
      const before = rows().map((table, i) => (i === 1 ? table.map(row => ({ ...(row as object), pauses: null })) : table));
      const running = openRow();

      const report = checkMigration(db);

      expect(report.problems).toEqual([]);
      expect(rows()).toEqual(before);
      expect(openRow()).toEqual(running);

      // From here on a second task can be open; the same one twice cannot.
      session('s3', 'B', 'PAUSED', '2026-10-14T09:00:00.000Z');
      expect(() => session('s4', 'B', 'TRACKING', '2026-10-14T10:00:00.000Z')).toThrow(/UNIQUE/);

      // The check accepts both, and says so when an update loses one.
      const later = checkMigration(db);
      expect(later.problems).toEqual([]);
      expect(later.after.openSessions).toBe(2);
      const lossy = checkMigration(db, copy => {
        runMigrations(copy);
        copy.prepare("DELETE FROM active_sessions WHERE id = 's3'").run();
      });
      expect(lossy.problems).toEqual(['Open sessions went from 2 to 1, but only 0 were closed and logged.']);
    } finally {
      db.close();
    }
  });
});
