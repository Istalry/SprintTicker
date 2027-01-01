import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DatabaseConnection } from '../src/main/db/database-connection';
import { SessionRepository } from '../src/main/db/repositories/session-repository';
import { WorklogRepository } from '../src/main/db/repositories/worklog-repository';
import { TaskRepository } from '../src/main/db/repositories/task-repository';
import { ProjectRepository } from '../src/main/db/repositories/project-repository';
import { TimeTrackingEngine } from '../src/main/engine/time-tracking-engine';
import { UndoService } from '../src/main/services/undo-service';
import { undoableSessionEnding } from '../src/main/services/undoable-commands';
import { startAlongside } from '../src/main/services/open-task-commands';
import { AgentRefusal, AgentService } from '../src/main/services/agent-service';
import { agentActions } from '../src/main/services/agent-actions';
import { AGENT_PROTOCOL_VERSION, AgentAnswer, AgentRequest } from '../src/shared/agent-protocol';
import { END_THE_INTERRUPTION_FIRST } from '../src/shared/interruption';
import { formatHoursAndMinutes } from '../src/shared/time-format';
import { twoTotals } from '../src/shared/words';
import type { ProviderManager } from '../src/main/providers/provider-manager';
import { normalizeScheduleSettings } from '../src/shared/schedule-defaults';
import type { ProjectDTO, ScheduleSettingsDTO, TaskDTO } from '../src/shared/dtos';
import { EXIT, runCli } from '../../agent-cli/src/cli';

/**
 * Several tasks at once from the command line and an AI agent: what is typed,
 * through the client's own parsing, to the real engine. Only the local server
 * between the two is left out; `agent-cli.test.ts` covers it.
 */
describe('Several tasks from the command line', () => {
  const time = (hour: number, minute = 0) => new Date(2026, 10, 24, hour, minute);
  const at = (hour: number, minute = 0) => { vi.setSystemTime(time(hour, minute)); };
  const TASKS: TaskDTO[] = [['A', 'MG-12', 'Export the week'], ['B', 'MG-13', 'Fix the glow'], ['C', 'MG-14', 'Write the notes']]
    .map(([id, key, title]) => ({ id, projectId: 'P', key, title, status: 'todo' }));

  let dbConn: DatabaseConnection;
  let worklogs: WorklogRepository;
  let engine: TimeTrackingEngine;
  let undo: UndoService;
  let agent: AgentService;
  let moved: string[];
  let schedule: ScheduleSettingsDTO | null;

  const open = () => Object.fromEntries(engine.getOpenSessions().map(s => [s.taskId, s.status]));
  const main = () => engine.getOpenSessions()[0]?.taskId;
  const logged = () => worklogs.getTodaysWorklogs().map(w => [w.taskId, w.durationSeconds / 60, w.comment]).reverse();
  const refusal = (request: () => unknown): AgentRefusal => {
    try {
      request();
    } catch (err) {
      return err as AgentRefusal;
    }
    throw new Error('Nothing was refused.');
  };

  /** `sprintticker <argv>`: what it prints, and how it ends. */
  const type = async (...argv: string[]): Promise<{ code: number; text: string }> => {
    const said: string[] = [];
    const io = { out: (text: string) => { said.push(text); }, err: (text: string) => { said.push(text); } };
    const code = await runCli(argv, { port: 0, token: '' }, io, async (command, request) => {
      try {
        return { ok: true, answer: agent.run(command, request) };
      } catch (err) {
        if (!(err instanceof AgentRefusal)) throw err;
        return { ok: false, failure: { kind: 'refused', error: { protocol: AGENT_PROTOCOL_VERSION, error: err.code, message: err.message } } };
      }
    });
    return { code, text: said.join('\n') };
  };
  const ok = (text: unknown) => ({ code: EXIT.OK, text });
  const refused = (text: unknown) => ({ code: EXIT.REFUSED, text });

  /** A from 9:00, B alongside from 9:10 and the main task; it is 9:30. */
  const twoRun = () => {
    at(9);
    engine.startTask('A');
    at(9, 10);
    startAlongside(engine, { taskId: 'B' });
    at(9, 30);
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    at(9);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    dbConn = new DatabaseConnection(':memory:');
    worklogs = new WorklogRepository(dbConn);
    const tasks = new TaskRepository(dbConn);
    const projects = new ProjectRepository(dbConn);
    projects.saveProject({ id: 'P', key: 'MG', name: 'Mango', providerId: 'jira' } as ProjectDTO);
    for (const task of TASKS) tasks.saveTask(task);
    moved = [];
    schedule = null;
    const remote = { providerId: 'jira', providerName: 'Jira', minimumLoggableSeconds: 60, findWorklog: async () => null };
    const manager = {
      getActiveProvider: () => remote,
      getProvider: () => remote,
      updateTaskStatus: async () => true,
      updateTaskStatusFor: async (_p: string, taskId: string, status: string) => { moved.push(`${taskId}:${status}`); return true; },
      logTimeForProvider: async () => ({ success: true, remoteWorklogId: 'r' })
    } as unknown as ProviderManager;
    engine = new TimeTrackingEngine(new SessionRepository(dbConn), worklogs, tasks, manager, projects);
    undo = new UndoService();
    agent = new AgentService({
      session: () => engine.getCurrentSession(),
      openSessions: () => engine.getOpenSessions(),
      worklogsOn: day => worklogs.getWorklogsByDate(day),
      worklogsBetween: (from, to) => worklogs.getWorklogsBetween(from, to),
      toPlace: () => engine.getInterruptionsToPlace(),
      schedule: () => schedule,
      weekChanges: () => null,
      providerName: () => 'Jira',
      isWorkingDay: () => true,
      listedTasks: () => tasks.getAllListed(),
      ownTasks: () => tasks.getOwnListed(),
      projects: () => projects.getAllProjects()
    }, agentActions(engine, undoableSessionEnding({ db: dbConn.getDb(), undo, engine }, { renderTaskCompletionConfetti: vi.fn(), renderTaskLogged: vi.fn() })));
  });

  afterEach(() => {
    undo.dispose();
    engine.dispose();
    dbConn.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('Start_Alongside_KeepsTheOthers', async () => {
    at(9);
    engine.startTask('A');
    at(9, 30);

    expect(await type('start', 'MG-13', '--alongside')).toEqual(ok(
      '2 tasks are open, 2 running:\n'
      + '- MG-13 Fix the glow (main task) is running: 0s so far since 09:30.\n'
      + '- MG-12 Export the week is running: 30m so far since 09:00.'
    ));
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
    expect(logged()).toEqual([]);

    // An option read wrong would stop a task the user wanted to keep.
    for (const alongside of ['yes', 'true', 'false']) {
      expect(refusal(() => agent.run('start', { task: 'MG-14', alongside }))).toMatchObject({ code: 'invalid-request' });
    }
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });

    // Without it, a switch: the main task stops, and only that one.
    at(9, 40);
    expect(await type('start', 'MG-14')).toEqual(ok(expect.stringMatching(/^Stopped MG-13 Fix the glow after 10m, logged\. 2 tasks are open/)));
    expect(open()).toEqual({ A: 'TRACKING', C: 'TRACKING' });
    expect(logged().map(([task, minutes]) => [task, minutes])).toEqual([['B', 10]]);

    engine.startInterruption();
    expect(await type('start', 'MG-13', '--alongside')).toEqual(refused(END_THE_INTERRUPTION_FIRST));
  });

  it('Now_ListsEveryTask_NamesTheMainOne', async () => {
    twoRun();
    engine.pauseSession('user', engine.getOpenSessions()[1].sessionId);
    at(9, 40);

    expect((await type('now')).text).toBe(
      '2 tasks are open, 1 running:\n'
      + '- MG-13 Fix the glow (main task) is running: 30m so far since 09:10.\n'
      + '- MG-12 Export the week is paused: 30m so far since 09:00.'
    );
    expect(agent.run('now').data).toMatchObject({
      running: { taskKey: 'MG-13' },
      openTasks: [
        { taskKey: 'MG-13', state: 'running', seconds: 1800, main: true },
        { taskKey: 'MG-12', state: 'paused', seconds: 1800, main: false }
      ]
    });

    // An interruption: what it is, then the tasks, one kept running said so.
    const interruption = engine.startInterruption();
    engine.keepRunning(interruption.interruption!.id, [engine.getOpenSessions()[0].sessionId]);
    at(9, 45);
    expect((await type('now')).text).toBe(
      'An interruption, "Interruption 09:40", is running: 5m so far since 09:40. 2 tasks are open, 1 running:\n'
      + '- MG-13 Fix the glow (main task) is running: 35m so far since 09:10.\n'
      + '- MG-12 Export the week is paused: 30m so far since 09:00.'
    );
  });

  it('Now_OneTaskKeptRunning_IsNotSaidPaused', async () => {
    at(9);
    engine.startTask('A');
    at(9, 30);
    const interruption = engine.startInterruption();
    expect((await type('now')).text).toMatch(/It holds MG-12 Export the week, paused\.$/);

    engine.keepRunning(interruption.interruption!.id, [engine.getOpenSessions()[0].sessionId]);

    expect((await type('now')).text).toMatch(/1 task is open, 1 running:\n- MG-12 Export the week \(main task\) is running/);
  });

  it('StopByKey_StopsOnlyThatTask', async () => {
    twoRun();
    startAlongside(engine, { taskId: 'C' });

    expect(await type('pause', '--task', 'mg-13')).toEqual(ok(expect.stringContaining('MG-13 Fix the glow is paused')));
    expect(open()).toEqual({ A: 'TRACKING', B: 'PAUSED', C: 'TRACKING' });
    expect(await type('pause', '--task', 'MG-13')).toEqual(refused('MG-13 is paused already.'));
    expect(await type('resume', '--task', 'MG-12')).toEqual(refused('MG-12 is not paused.'));
    expect(await type('resume', '--task', 'MG-13')).toEqual(ok(expect.stringContaining('MG-13 Fix the glow is running')));
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'TRACKING' });

    at(9, 40);
    const stopped = await type('stop', '--task', 'MG-12', 'Pairing', 'with', 'Rin');
    expect(stopped).toEqual(ok(expect.stringMatching(/^Stopped MG-12 Export the week: 40m logged\..*2 tasks are open, 2 running:\n- MG-14/s)));
    expect(open()).toEqual({ B: 'TRACKING', C: 'TRACKING' });
    expect(logged()).toEqual([['A', 40, 'Pairing with Rin']]);

    // Done asks about the task named, then finishes that one.
    expect(await type('done', '--task', 'MG-13')).toEqual(refused(expect.stringMatching(/^Marking MG-13 done changes it at Jira/)));
    expect(open()).toEqual({ B: 'TRACKING', C: 'TRACKING' });
    expect(await type('done', '--task', 'MG-13', '--confirmed')).toEqual(ok(expect.stringMatching(/^Done: MG-13 Fix the glow, 30m logged\./)));
    expect(open()).toEqual({ C: 'TRACKING' });

    // Without --task, a stop's words are its note, a key among them or not.
    at(9, 50);
    expect(await type('stop', 'MG-12', 'was', 'wrong')).toMatchObject({ code: EXIT.OK });
    expect(logged().at(-1)).toEqual(['C', 20, 'MG-12 was wrong']);
  });

  it('ResumeByKey_AfterABreak_BringsBackThatTaskAlone', async () => {
    twoRun();
    for (const { sessionId } of engine.getOpenSessions()) engine.pauseSession('lunch', sessionId);
    expect(main()).toBe('B');

    await type('resume', '--task', 'MG-13');

    expect(open()).toEqual({ A: 'PAUSED', B: 'TRACKING' });
  });

  it('ByKey_DuringAnInterruption_ActsOnThatTask_NeverOnTheInterruption', async () => {
    twoRun();
    engine.startInterruption();
    at(9, 40);

    expect(await type('resume', '--task', 'MG-12')).toEqual(refused(END_THE_INTERRUPTION_FIRST));
    expect(await type('pause', '--task', 'MG-12')).toEqual(refused('MG-12 is paused already.'));
    expect(await type('stop', '--task', 'MG-12')).toEqual(ok(expect.stringMatching(/^Stopped MG-12 Export the week: 30m logged\..*An interruption/s)));
    expect(engine.isInterrupted()).toBe(true);
    expect(open()).toEqual({ B: 'PAUSED' });

    await type('stop');
    expect(open()).toEqual({ B: 'TRACKING' });
  });

  it('Stop_AnInterruptionWithANote_SaysTheNoteWasNotKept', async () => {
    twoRun();
    engine.startInterruption();
    at(9, 40);

    expect(await type('stop', 'Call', 'about', 'delivery')).toEqual(ok(expect.stringMatching(
      /^Ended the interruption "Interruption 09:30" after 10m: it waits to be placed\. The note was not kept: an interruption has none\. Name it in SprintTicker\. 2 tasks are open, 2 running/
    )));

    // Without a note, nothing is said of one.
    engine.startInterruption();
    expect((await type('stop')).text).not.toContain('note');
  });

  it('Check_SeveralOpen_TheTimeOfEachIsNoGap', async () => {
    schedule = normalizeScheduleSettings({});
    const gaps = async () => (await type('check')).text.split('\n').filter(line => /Tuesday|working hours|gap/.test(line));
    at(9);
    engine.startTask('A');
    at(12);
    startAlongside(engine, { taskId: 'B' });

    // B is the main task, timed for no time yet: A covers the morning.
    expect((await gaps()).join()).not.toContain('Tuesday');

    // Held by an interruption, they still do.
    engine.startInterruption();
    at(12, 5);
    expect((await gaps()).join()).not.toContain('Tuesday');
  });

  it('Stop_SeveralRunning_NoName_AsksWhich', async () => {
    twoRun();
    const which = 'Several tasks are open, so nothing changed: say which one, with --task <key>.\n'
      + '- MG-13 Fix the glow (main task) is running: 20m so far since 09:10.\n'
      + '- MG-12 Export the week is running: 30m so far since 09:00.';
    const before = open();

    for (const command of [['stop'], ['stop', 'MG-12'], ['done'], ['done', '--confirmed'], ['pause'], ['resume']]) {
      expect(await type(...command)).toEqual(refused(which));
    }
    // A name that is not one of them never falls through to another task.
    expect(await type('stop', '--task', 'MG-14')).toEqual(refused(expect.stringMatching(/^MG-14 is not being timed, so nothing changed\. 2 tasks are open/)));
    expect(await type('stop', '--task', ' ')).toEqual(refused(expect.stringMatching(/^--task needs a task/)));
    expect([open(), logged()]).toEqual([before, []]);

    // One of the two paused: two to choose from all the same.
    engine.pauseSession('user', engine.getOpenSessions()[1].sessionId);
    expect(await type('stop')).toEqual(refused(expect.stringMatching(/say which one/)));
    expect(await type('resume')).toEqual(refused(expect.stringMatching(/say which one/)));

    // With one task left, a wrong or an empty name is refused as well.
    await type('stop', '--task', 'MG-12');
    expect((await type('stop', '--task', 'MG-12')).code).toBe(EXIT.REFUSED);
    expect((await type('stop', '--task', '')).code).toBe(EXIT.REFUSED);
    expect(open()).toEqual({ B: 'TRACKING' });
  });

  it('Stop_OneTaskOrInterruption_NeedsNoName', async () => {
    at(9);
    engine.startTask('A');
    at(9, 20);
    expect(await type('pause')).toEqual(ok(expect.stringMatching(/^MG-12 Export the week is paused/)));
    expect(await type('resume')).toEqual(ok(expect.stringMatching(/^MG-12 Export the week is running/)));
    expect(await type('stop')).toEqual(ok('Stopped MG-12 Export the week: 20m logged. The user can undo it in SprintTicker for ten seconds; after that it is sent.'));
    expect(open()).toEqual({});

    twoRun();
    startAlongside(engine, { taskId: 'C' });
    engine.pauseSession('user', engine.getOpenSessions()[0].sessionId);
    engine.startInterruption();
    at(9, 40);
    expect(await type('pause')).toEqual(ok(expect.stringMatching(/^An interruption, "Interruption 09:30", is paused.*3 tasks are open, none running/)));
    expect(await type('resume')).toEqual(ok(expect.stringMatching(/^An interruption, "Interruption 09:30", is running/)));
    expect(await type('done', '--confirmed')).toEqual(refused(expect.stringMatching(/no task to mark done/)));
    expect(open()).toEqual({ A: 'PAUSED', B: 'PAUSED', C: 'PAUSED' });

    const ended = await type('stop');

    expect(ended).toEqual(ok(expect.stringMatching(/^Ended the interruption "Interruption 09:30" after 10m: it waits to be placed\. 3 tasks are open, 2 running:/)));
    // The one the user had paused before stays so.
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'PAUSED' });
  });

  it('StartAlongside_AlreadyRunning_SaysSo', async () => {
    twoRun();
    const ids = engine.getOpenSessions().map(s => s.sessionId).sort();

    expect(await type('start', 'MG-12', '--alongside')).toEqual(ok(expect.stringMatching(
      /^MG-12 Export the week is already being timed: no second timer\. 2 tasks are open, 2 running:\n- MG-12 Export the week \(main task\) is running: 30m/
    )));
    expect(engine.getOpenSessions().map(s => s.sessionId).sort()).toEqual(ids);

    // Paused, it goes on: the same timer again.
    await type('pause', '--task', 'MG-13');
    at(9, 40);
    expect(await type('start', 'MG-13', '--alongside')).toEqual(ok(expect.stringMatching(
      /^MG-13 Fix the glow was paused: the same timer goes on\. 2 tasks are open, 2 running:\n- MG-13 Fix the glow \(main task\) is running: 20m/
    )));
    expect(engine.getOpenSessions().map(s => s.sessionId).sort()).toEqual(ids);
    expect(logged()).toEqual([]);
  });

  it('Day_Alongside_SameFiguresAsTheWindow', async () => {
    // A 9:00-10:00 and B 9:10-10:00 logged; C alone since 10:00, D of the user's own beside it since 10:10.
    twoRun();
    at(10);
    await type('stop', '--task', 'MG-12');
    await type('stop', '--task', 'MG-13');
    const note = twoTotals(60 * 60, 110 * 60, formatHoursAndMinutes)!.note;

    const day = agent.run('day', {});
    expect(day.text).toContain(`1h 00m work time and 1h 50m on tasks, over 2 tasks, 2 entries (2 waiting). ${note}`);
    expect(day.data).toMatchObject({ total: { seconds: 3600 }, onTasks: { seconds: 6600 } });

    const week = agent.run('week', {});
    expect(week.text).toContain(`1h 00m work time and 1h 50m on tasks; Jira holds 0s. ${note}`);
    expect(week.text).toContain('- Tuesday 2026-11-24: 1h 00m');
    expect(week.data).toMatchObject({ total: { seconds: 3600 }, onTasks: { seconds: 6600 } });
    expect(agent.run('check', {}).text).toMatch(/: 1h 00m work time\. /);

    // Today, with what runs now: what Today shows, so nobody adds it up.
    engine.startTask('C');
    at(10, 10);
    startAlongside(engine, { own: { title: 'Call with Marc' } });
    at(10, 30);
    expect(agent.run('day', {}).text).toContain('With what runs now, today is 1h 30m work time and 2h 40m on tasks.');
    expect(agent.run('day', {}).data).toMatchObject({ total: { seconds: 3600 }, withRunning: { total: { seconds: 5400 }, onTasks: { seconds: 9600 } } });
  });

  it('Day_AnOverlapByMistake_KeepsOneFigure', () => {
    at(9);
    engine.startTask('A');
    at(10);
    engine.stopSession();
    worklogs.saveWorklog({ ...worklogs.getTodaysWorklogs()[0], id: 'w2', sessionId: 'other', taskId: 'B', startedAtUtc: time(9, 30).toISOString() });
    at(11);

    const day = agent.run('day', {});

    expect(day.text).toContain('1h 30m logged over 2 tasks');
    expect(day.data).toMatchObject({ total: { seconds: 5400 }, onTasks: null });
    expect(agent.run('week', {}).text).toContain('1h 30m logged; Jira holds');
  });

  it('OldClient_OneTask_StillWorks', () => {
    // What 2.1.0's command sends, and reads: no `task`, no `alongside`.
    const send = (command: string, request: AgentRequest = {}): AgentAnswer => agent.run(command, request);
    expect(AGENT_PROTOCOL_VERSION).toBe(1);

    expect(send('start', { task: 'MG-12' }).data).toMatchObject({ stopped: null, running: { taskKey: 'MG-12', state: 'running' } });
    at(9, 20);
    expect(send('now')).toMatchObject({
      protocol: 1, text: 'MG-12 Export the week is running: 20m so far since 09:00.', data: { running: { taskKey: 'MG-12', seconds: 1200 } }
    });
    expect(send('pause').data).toMatchObject({ running: { state: 'paused' } });
    expect(send('resume').data).toMatchObject({ running: { state: 'running' } });
    expect(send('start', { task: 'MG-13' }).text).toBe('Stopped MG-12 Export the week after 20m, logged. MG-13 Fix the glow is running: 0s so far since 09:20.');
    at(9, 30);
    expect(send('day').data).toMatchObject({
      total: { seconds: 1200 }, tasks: [{ key: 'MG-12', seconds: 1200 }], entries: [{ taskKey: 'MG-12' }], running: { taskKey: 'MG-13' }
    });
    expect(send('stop', { note: 'All good' }).data).toMatchObject({ stopped: { taskKey: 'MG-13' }, logged: { seconds: 600 }, running: null });
    send('start', { task: 'MG-14' });
    at(9, 40);
    expect(refusal(() => send('done'))).toMatchObject({ code: 'needs-confirmation' });
    expect(send('done', { confirmed: true }).data).toMatchObject({ finished: { taskKey: 'MG-14' }, logged: { seconds: 600 } });

    // With several tasks it is told so, in words it prints, and changes nothing.
    twoRun();
    expect(refusal(() => send('stop'))).toMatchObject({ code: 'invalid-request', message: expect.stringMatching(/say which one/) });
    expect(open()).toEqual({ A: 'TRACKING', B: 'TRACKING' });
  });
});
