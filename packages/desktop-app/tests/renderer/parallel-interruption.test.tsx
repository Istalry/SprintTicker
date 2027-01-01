import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { MiniBar } from '../../src/renderer/components/MiniBar';
import { LiveAnnouncer } from '../../src/renderer/components/LiveAnnouncer';
import { paletteActions } from '../../src/renderer/utils/palette-actions';
import { DatabaseConnection } from '../../src/main/db/database-connection';
import { SessionRepository } from '../../src/main/db/repositories/session-repository';
import { WorklogRepository } from '../../src/main/db/repositories/worklog-repository';
import { TaskRepository } from '../../src/main/db/repositories/task-repository';
import { ProjectRepository } from '../../src/main/db/repositories/project-repository';
import { TimeTrackingEngine } from '../../src/main/engine/time-tracking-engine';
import { AgentService } from '../../src/main/services/agent-service';
import { DeckActionService } from '../../src/main/services/deck-action-service';
import { ShortcutService } from '../../src/main/services/shortcut-service';
import { TrayManager } from '../../src/main/tray/tray-manager';
import { UndoService } from '../../src/main/services/undo-service';
import { undoableSessionEnding } from '../../src/main/services/undoable-commands';
import { answerWhichWait, setTaskWaits, startAlongside } from '../../src/main/services/open-task-commands';
import { dueReminder } from '../../src/main/services/reminder-service';
import { DEFAULT_PROMPT_DELAYS } from '../../src/shared/flow-settings';
import type { ActiveSessionDTO } from '../../src/shared/dtos';
import { TRACKING_SESSION, installElectronApi } from './electron-api-mock';

vi.mock('electron', () => ({
  app: { isPackaged: false, quit: vi.fn() },
  BrowserWindow: vi.fn(),
  Tray: vi.fn(),
  nativeImage: {},
  // The menu is read as it was built.
  Menu: { buildFromTemplate: (template: unknown) => template }
}));

/**
 * Which tasks an interruption pauses (the mockup approved on 2026-12-30).
 *
 * The real engine, on a database in memory, with the main window and the mini
 * timer both open on it: what one window answers, the other one reads.
 */
const KEYS = { A: 'OP-12', B: 'OP-17', C: 'OP-23' } as const;
type Task = keyof typeof KEYS;
const QUESTION = 'Which tasks should wait?';

/** What the user's buttons wait for after a list changes: 400 ms, passed at once. */
let passed = 0;

function newDesk() {
  vi.useFakeTimers({ toFake: ['Date'] });
  const at = (hours: number, minutes = 0) => { vi.setSystemTime(new Date(2026, 9, 14, hours, minutes)); };
  at(9);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const realNow = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => realNow() + passed);

  const db = new DatabaseConnection(':memory:');
  const projects = new ProjectRepository(db);
  projects.saveProject({ id: 'P', key: 'OP', name: 'Bakery', providerId: 'sprintticker' });
  const tasks = new TaskRepository(db);
  for (const [id, key] of Object.entries(KEYS)) tasks.saveTask({ id, projectId: 'P', key, title: `Title of ${key}`, status: 'todo' });
  const worklogs = new WorklogRepository(db);
  const engine = new TimeTrackingEngine(new SessionRepository(db), worklogs, tasks, undefined, projects);
  const undo = new UndoService();
  const ending = undoableSessionEnding({ db: db.getDb(), undo, engine }, { renderTaskCompletionConfetti: vi.fn(), renderTaskLogged: vi.fn() });

  // The bridge, on the commands its channels call.
  const bridge = installElectronApi({
    getCurrentSession: async () => engine.getCurrentSession(),
    getOpenSessions: async () => engine.getOpenSessions(),
    interrupt: async () => engine.startInterruption(),
    anotherInterruption: async () => engine.anotherInterruption(),
    stopInterruption: async () => { ending.complete(); return engine.getCurrentSession(); },
    answerWhichWait: async (id, keep) => answerWhichWait(engine, id, keep),
    setTaskWaits: async (id, sessionId, waits) => setTaskWaits(engine, id, sessionId, waits)
  });
  engine.subscribe(session => {
    bridge.emit('onSessionUpdated', session);
    bridge.emit('onOpenSessionsUpdated', engine.getOpenSessions());
  });

  const sessionOf = (task: Task) => engine.getOpenSessions().find(s => s.taskId === task)!;
  const settle = () => act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
  const open = () => Object.fromEntries(engine.getOpenSessions().map(s => [s.taskId, s.status]));
  return {
    at, engine, undo, ending, sessionOf, settle, open, bridge,
    /** 9:00: every task runs, `main` the main one. */
    run: (...running: Task[]) => {
      engine.startTask(running[0]);
      for (const task of running.slice(1)) startAlongside(engine, { taskId: task });
      engine.setMainSession(sessionOf(running[0]).sessionId);
    },
    /** What the engine does outside the windows. */
    main: (change: () => unknown) => { act(() => { change(); }); return settle(); },
    minutes: (task: Task) => sessionOf(task).elapsedSeconds / 60,
    dispose: () => {
      undo.dispose();
      engine.dispose();
      db.close();
    }
  };
}

let desk: ReturnType<typeof newDesk> | null = null;

/** Both windows on the same engine: Today, and the mini timer. */
const openToday = async (d: ReturnType<typeof newDesk>) => { const view = render(<App />); await d.settle(); return view; };
const openMini = async (d: ReturnType<typeof newDesk>) => { const view = render(<MiniBar />); await d.settle(); return view; };
const asks = (view: { container: HTMLElement }) => within(view.container).queryByRole('group', { name: QUESTION });
const answers = (view: { container: HTMLElement }) =>
  within(asks(view)!).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent);
const press = async (d: ReturnType<typeof newDesk>, view: { container: HTMLElement }, name: string) => {
  passed += 1000;
  fireEvent.click(within(view.container).getByRole('button', { name }));
  await d.settle();
};
/** The state a window writes beside each open task. */
const states = (view: { container: HTMLElement }) => Object.fromEntries(
  within(within(view.container).queryByRole('region', { name: 'Your tasks' }) ?? within(view.container).getByRole('list', { name: 'Your tasks' })).getAllByRole('listitem').map(row => {
    const text = row.textContent ?? '';
    const running = !/Waiting|Paused/.test(text);
    return [/OP-\d+/.exec(text)![0], running ? 'Running' : /Waiting|Paused/.exec(text)![0]];
  })
);

afterEach(() => {
  cleanup();
  desk?.dispose();
  desk = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Which tasks an interruption pauses', () => {
  it('Interruption_PausesAll_AsksWhichWait_EachAnswerWorks', async () => {
    const all = { A: 'PAUSED', B: 'PAUSED', C: 'PAUSED' };
    /** The answer, as each window writes it, and the tasks after it. */
    const cases = [
      { today: 'None, run alongside', mini: 'None, run alongside', then: { A: 'TRACKING', B: 'TRACKING', C: 'TRACKING' } },
      { today: 'Only OP-12 (main)', mini: 'Only OP-12 (main)', then: { A: 'PAUSED', B: 'TRACKING', C: 'TRACKING' } },
      { today: 'All of them', mini: 'All of them', then: all },
      // Any single task, without answering for the others.
      { today: 'Keep OP-17 running', mini: 'Keep OP-17 running', then: { A: 'PAUSED', B: 'TRACKING', C: 'PAUSED' } }
    ];
    for (const { then, ...answer } of cases) {
      for (const from of ['today', 'mini'] as const) {
        const d = (desk = newDesk());
        d.run('A', 'B', 'C');
        const today = await openToday(d);
        const mini = await openMini(d);
        const window = from === 'today' ? today : mini;

        // It starts at once, and every task waits.
        d.at(10);
        await press(d, window, 'Interrupt');
        expect(d.engine.getCurrentSession()?.interruption).toBeTruthy();
        expect(d.open()).toEqual(all);
        for (const view of [today, mini]) {
          expect(answers(view)).toEqual(['None, run alongside', 'Only OP-12 (main)', 'All of them']);
          expect(states(view)).toEqual({ 'OP-12': 'Waiting', 'OP-17': 'Waiting', 'OP-23': 'Waiting' });
        }

        d.at(10, 5);
        await press(d, window, answer[from]);
        expect(d.open()).toEqual(then);
        const words = Object.fromEntries(Object.entries(then).map(([task, status]) =>
          [KEYS[task as Task], status === 'TRACKING' ? 'Running' : 'Waiting']));
        for (const view of [today, mini]) {
          expect(asks(view)).toBeNull();
          expect(states(view)).toEqual(words);
        }
        // One kept has no minute missing; one that waits stopped at 10:00.
        for (const task of ['A', 'B', 'C'] as const) expect(d.minutes(task)).toBe(then[task] === 'TRACKING' ? 65 : 60);

        // Stop: whoever waited runs again.
        d.at(10, 10);
        await press(d, window, 'Stop');
        expect(d.open()).toEqual({ A: 'TRACKING', B: 'TRACKING', C: 'TRACKING' });

        cleanup();
        d.dispose();
        desk = null;
        vi.restoreAllMocks();
      }
    }

    // The main task was paused already: the one offered is the first that waits, as the list has them.
    for (const from of ['today', 'mini'] as const) {
      const d = (desk = newDesk());
      d.run('A', 'B', 'C');
      d.engine.pauseSession('user', d.sessionOf('A').sessionId);
      const today = await openToday(d);
      const mini = await openMini(d);
      const window = from === 'today' ? today : mini;
      d.at(10);
      await press(d, window, 'Interrupt');
      for (const view of [today, mini]) {
        expect(answers(view)).toEqual(['None, run alongside', 'Only OP-23', 'All of them']);
        expect(states(view)).toEqual({ 'OP-12': 'Paused', 'OP-17': 'Waiting', 'OP-23': 'Waiting' });
        // The user's own pause is theirs: nothing here undoes it.
        expect(within(view.container).queryByRole('button', { name: 'Keep OP-12 running' })).toBeNull();
      }
      await press(d, window, 'Only OP-23');
      expect(d.open()).toEqual({ A: 'PAUSED', B: 'TRACKING', C: 'PAUSED' });

      // A kept task can wait after all, and come back with the others.
      await press(d, window, from === 'today' ? 'Pause OP-17' : 'Pause OP-17 until the interruption stops');
      expect(d.open()).toEqual({ A: 'PAUSED', B: 'PAUSED', C: 'PAUSED' });
      expect(states(window)).toEqual({ 'OP-12': 'Paused', 'OP-17': 'Waiting', 'OP-23': 'Waiting' });
      await press(d, window, 'Stop');
      expect(d.open()).toEqual({ A: 'PAUSED', B: 'TRACKING', C: 'TRACKING' });

      cleanup();
      d.dispose();
      desk = null;
      vi.restoreAllMocks();
    }
  }, 30_000);

  it('WaitQuestion_SharedByBothWindows_AnsweredOnce', async () => {
    let d = (desk = newDesk());
    d.run('A', 'B', 'C');
    render(<LiveAnnouncer />);

    // No window was open. The next ones still show it, and it is said aloud.
    d.at(10);
    await d.main(() => d.engine.startInterruption());
    const first = await openMini(d);
    expect(asks(first)).toBeTruthy();
    first.unmount();
    let mini = await openMini(d);
    const today = await openToday(d);
    expect(asks(mini)).toBeTruthy();
    expect(asks(today)).toBeTruthy();
    // Said by each window that opened: the region empties between two of the same.
    await waitFor(() => expect(screen.getByTestId('live-announcer').textContent).toContain(QUESTION));
    // Asked, never pushed in front: the focus stays where it was.
    expect(document.activeElement).toBe(document.body);

    // Another keeps it open, for the interruption that runs now.
    const before = d.engine.getCurrentSession()!.interruption!.id;
    d.at(10, 5);
    await press(d, today, 'Another');
    const now = d.engine.getCurrentSession()!.interruption!.id;
    expect(now).not.toBe(before);
    expect(asks(mini)).toBeTruthy();
    expect(asks(today)).toBeTruthy();

    // A click meant for the interruption before changes nothing.
    const waiting = { A: 'PAUSED', B: 'PAUSED', C: 'PAUSED' };
    const every = d.engine.getOpenSessions().map(s => s.sessionId);
    await d.main(() => {
      expect(answerWhichWait(d.engine, before, every)).toBe(false);
      expect(setTaskWaits(d.engine, before, every[0], false)).toBe(false);
    });
    expect(d.open()).toEqual(waiting);
    expect(asks(today)).toBeTruthy();

    // Answered in the mini timer, it leaves both; a second answer is late.
    await press(d, mini, 'Only OP-12 (main)');
    expect(asks(mini)).toBeNull();
    expect(asks(today)).toBeNull();
    const answered = { A: 'PAUSED', B: 'TRACKING', C: 'TRACKING' };
    await d.main(() => expect(answerWhichWait(d.engine, now, every)).toBe(false));
    expect(d.open()).toEqual(answered);

    // Not with a window opened later, not with Another, not with Undo.
    mini.unmount();
    mini = await openMini(d);
    expect(asks(mini)).toBeNull();
    await press(d, today, 'Another');
    expect(d.engine.getCurrentSession()?.interruption?.id).not.toBe(now);
    expect(asks(mini)).toBeNull();
    expect(asks(today)).toBeNull();
    d.at(10, 10);
    await press(d, today, 'Stop');
    expect(d.engine.getCurrentSession()?.interruption).toBeUndefined();
    await d.main(() => expect(d.undo.run()).toBe(true));
    expect(d.engine.getCurrentSession()?.interruption).toBeTruthy();
    expect(asks(mini)).toBeNull();
    expect(asks(today)).toBeNull();

    // The interruption stops unanswered: the question goes with it, for good.
    await press(d, today, 'Stop');
    await press(d, today, 'Interrupt');
    expect(asks(mini)).toBeTruthy();
    await press(d, mini, 'Stop');
    expect(asks(mini)).toBeNull();
    await d.main(() => d.undo.run());
    expect(d.engine.getCurrentSession()?.interruption).toBeTruthy();
    expect(asks(mini)).toBeNull();
    expect(asks(today)).toBeNull();

    // "All of them" moves no task, and is an answer like the others.
    await press(d, today, 'Stop');
    await press(d, today, 'Interrupt');
    expect(asks(mini)).toBeTruthy();
    await press(d, today, 'All of them');
    expect(d.open()).toEqual(waiting);
    expect(asks(today)).toBeNull();
    expect(asks(mini)).toBeNull();
    await press(d, mini, 'Another');
    expect(asks(today)).toBeNull();
    expect(asks(mini)).toBeNull();
    cleanup();
    d.dispose();
    vi.restoreAllMocks();

    // One task: nothing to choose between, but it can be kept.
    d = desk = newDesk();
    d.run('A');
    const oneToday = await openToday(d);
    const oneMini = await openMini(d);
    d.at(10);
    await press(d, oneToday, 'Interrupt');
    for (const view of [oneToday, oneMini]) {
      expect(asks(view)).toBeNull();
      expect(within(view.container).getByRole('button', { name: 'Keep OP-12 running' })).toBeTruthy();
    }
    expect(textsOf(d, [oneToday, oneMini]).filter(sayWaits)).not.toEqual([]);
    await press(d, oneMini, 'Keep OP-12 running');
    expect(d.open()).toEqual({ A: 'TRACKING' });
    // No text anywhere says that it waits, nor that Stop goes back to it.
    expect(textsOf(d, [oneToday, oneMini]).filter(sayWaits)).toEqual([]);
    cleanup();
    d.dispose();
    vi.restoreAllMocks();

    // The main task kept, another waits: every text names the one that waits.
    d = desk = newDesk();
    d.run('A', 'B');
    const keptToday = await openToday(d);
    const keptMini = await openMini(d);
    d.at(10);
    await press(d, keptToday, 'Interrupt');
    await press(d, keptToday, 'Keep OP-12 running');
    const named = textsOf(d, [keptToday, keptMini]).filter(sayWaits);
    expect(named.filter(text => text.includes('OP-12'))).toEqual([]);
    expect(named.some(text => text.includes('OP-17'))).toBe(true);
    expect(trayLabels(d)).toContain('Stop, back to OP-17');
    expect(deckSession(d)?.interruption?.backToKey).toBe('OP-17');
  }, 30_000);
});

describe('The tasks of an interruption, at the edges', () => {
  const waitingRow = (n: number, extra: Partial<ActiveSessionDTO> = {}): ActiveSessionDTO => ({
    ...TRACKING_SESSION, sessionId: `S-${n}`, taskId: `T-${n}`, taskKey: `OP-${n}`, taskTitle: `Title of OP-${n}`, status: 'PAUSED', waits: true, ...extra
  });
  const interrupted = (tasks: ActiveSessionDTO[], asks = true): ActiveSessionDTO => ({
    ...TRACKING_SESSION, sessionId: 'int_1', taskId: 'int_1', taskKey: 'MISC-1', taskTitle: 'Interruption 10:30', isAdHoc: true,
    interruption: {
      id: 'int_1', name: null, title: 'Interruption 10:30', startedAtUtc: '2026-10-14T08:30:00.000Z', index: 1, source: 'window',
      interruptedSessionId: tasks[0].sessionId, interruptedTaskKey: tasks[0].taskKey, interruptedTaskTitle: tasks[0].taskTitle, interruptedWasPaused: false,
      waiting: tasks.map(task => ({ sessionId: task.sessionId, taskKey: task.taskKey, name: task.isAdHoc ? task.taskTitle : task.taskKey })),
      asksWhichWait: asks
    }
  });
  const show = async (Window: React.FC, tasks: ActiveSessionDTO[], asks = true) => {
    const bridge = installElectronApi({
      getCurrentSession: vi.fn().mockResolvedValue(interrupted(tasks, asks)),
      getOpenSessions: vi.fn().mockResolvedValue(tasks)
    });
    const view = render(<Window />);
    await screen.findByRole('button', { name: 'Another' });
    return { bridge, view };
  };

  it('SevenTasks_FiveShow_ThenAButton_TheMiniTimerGrowsForTheQuestion', async () => {
    const seven = [1, 2, 3, 4, 5, 6, 7].map(n => waitingRow(n));
    for (const Window of [App, MiniBar]) {
      const { bridge, view } = await show(Window, seven);
      await waitFor(() => expect(Object.keys(states(view))).toHaveLength(5));
      // 56 px, 44 for the question, 40 for each task and 28 for the button.
      if (Window === MiniBar) await waitFor(() => expect(bridge.api.setMiniWindowHeight).toHaveBeenLastCalledWith(56 + 44 + 5 * 40 + 28));
      fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
      expect(Object.keys(states(view))).toHaveLength(7);
      view.unmount();
    }
  });

  it('WorkWithNoTicket_GoesByItsName', async () => {
    // Every such task has the same key: "Only MISC-1" would say nothing.
    const own = waitingRow(1, { taskKey: 'MISC-1', taskTitle: 'Backup files', isAdHoc: true });
    for (const Window of [App, MiniBar]) {
      const { view } = await show(Window, [own, waitingRow(2)]);
      expect(answers(view)[1]).toBe('Only Backup files (main)');
      expect(await screen.findByRole('button', { name: 'Keep Backup files running' })).toBeTruthy();
      view.unmount();
    }
  });

  it('Answer_TheFocusGoesToTheList_ASecondClickHitsNothing', async () => {
    const tasks = [waitingRow(1), waitingRow(2)];
    for (const Window of [App, MiniBar]) {
      const { bridge, view } = await show(Window, tasks);
      await screen.findByRole('button', { name: 'Keep OP-1 running' });
      vi.spyOn(performance, 'now').mockReturnValue(1e7);
      const all = screen.getByRole('button', { name: 'All of them' });
      all.focus();
      fireEvent.click(all);
      await waitFor(() => expect(bridge.api.answerWhichWait).toHaveBeenCalledWith('int_1', []));
      act(() => { bridge.emit('onSessionUpdated', interrupted(tasks, false)); });
      expect(asks(view)).toBeNull();
      expect(document.activeElement?.textContent).toMatch(/Your tasks|OP-1/);
      // The rows moved up under the pointer: the double click's second half.
      fireEvent.click(screen.getByRole('button', { name: 'Keep OP-1 running' }));
      expect(bridge.api.setTaskWaits).not.toHaveBeenCalled();
      vi.mocked(performance.now).mockReturnValue(1e7 + 401);
      fireEvent.click(screen.getByRole('button', { name: 'Keep OP-1 running' }));
      expect(bridge.api.setTaskWaits).toHaveBeenCalledWith('int_1', 'S-1', false);
      vi.mocked(performance.now).mockRestore();
      view.unmount();
    }
  });

  it('KeepRunning_TheSessionIsToldFirst_TheButtonAndItsFocusStay', async () => {
    // Main tells of the session, then of the open tasks: between the two the
    // row was a task the user had paused, its button gone, and the focus with it.
    const tasks = [waitingRow(1), waitingRow(2), waitingRow(3)];
    for (const Window of [App, MiniBar]) {
      const { bridge, view } = await show(Window, tasks, false);
      const button = await screen.findByRole('button', { name: 'Keep OP-2 running' });
      button.focus();
      act(() => { bridge.emit('onSessionUpdated', interrupted([tasks[0], tasks[2]], false)); });
      expect(document.activeElement).toBe(button);
      act(() => { bridge.emit('onOpenSessionsUpdated', [tasks[0], waitingRow(2, { status: 'TRACKING', waits: undefined }), tasks[2]]); });
      expect(document.activeElement).toBe(button);
      expect(button.getAttribute('aria-label')).toMatch(/^Pause OP-2/);
      view.unmount();
    }
  });

  it('InterruptPressedInToday_TheKeyboardGoesOnFromTheAnswers', async () => {
    // Its button went with the task's: the focus would fall back to the page.
    const tasks = [waitingRow(1), waitingRow(2)];
    const running = tasks.map(task => ({ ...task, status: 'TRACKING' as const, waits: undefined }));
    const bridge = installElectronApi({
      getCurrentSession: vi.fn().mockResolvedValue(running[0]),
      getOpenSessions: vi.fn().mockResolvedValue(running),
      interrupt: vi.fn().mockResolvedValue(interrupted(tasks))
    });
    render(<App />);
    // The idle card has an Interrupt too, until the session is read.
    await screen.findByRole('button', { name: 'Pause' });
    // Looked at as the button appears: focused only afterwards, a key pressed in between is lost.
    let focusedAsItAppeared: boolean | null = null;
    const watch = new MutationObserver(() => {
      const shown = document.querySelector('[aria-label="All of them"]');
      if (shown) focusedAsItAppeared ??= document.activeElement === shown;
    });
    watch.observe(document.body, { childList: true, subtree: true });
    fireEvent.click(screen.getByRole('button', { name: 'Interrupt' }));
    const all = await screen.findByRole('button', { name: 'All of them' });
    watch.disconnect();
    expect(focusedAsItAppeared).toBe(true);
    expect(document.activeElement).toBe(all);

    // The next one comes from the bar: the focus is left where it is.
    act(() => { bridge.emit('onSessionUpdated', running[0]); });
    const next = interrupted(tasks);
    act(() => { bridge.emit('onSessionUpdated', { ...next, sessionId: 'int_2', interruption: { ...next.interruption!, id: 'int_2' } }); });
    expect(screen.getByRole('button', { name: 'All of them' })).not.toBe(document.activeElement);
  });

  it('PauseWhileATaskRunsOn_PausesTheInterruption_AndItsRowIsInToday', async () => {
    const tasks = [waitingRow(1), waitingRow(2, { status: 'TRACKING' })];
    const { bridge } = await show(App, tasks, false);
    const entries = screen.getByRole('region', { name: "Today's entries" });
    expect(await within(entries).findByText('OP-2')).toBeTruthy();
    expect(within(entries).queryByText('OP-1')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(bridge.api.pauseSession).toHaveBeenCalledTimes(1));
    expect(bridge.api.actOnSession).not.toHaveBeenCalled();
  });
});

/** A sentence that says a task waits, is paused, or is what Stop goes back to. */
const sayWaits = (text: string): boolean =>
  /\b(tasks?|OP-\d+)\b[^.]{0,30}\b(waits?|waiting|paused)\b|\b(Waiting|Paused) · |(back|come off|holds) (to |on )?(the task|OP-\d+)/i.test(text)
  // What says that none does, and what Pause would do, are no such claim.
  && !/None waits|No task waits|waits from now/.test(text);

const trayLabels = (d: ReturnType<typeof newDesk>): string[] => {
  const tray = new TrayManager({} as never, d.engine, undefined, undefined, vi.fn(), undefined, { stop: vi.fn(), getMode: () => 'WORK' } as never);
  return (tray.buildMenu() as unknown as Array<{ label?: string }>).map(item => item.label ?? '');
};

const deckSession = (d: ReturnType<typeof newDesk>) => {
  const deck = new DeckActionService({
    engine: d.engine,
    renderer: { getScreenIcon: () => null } as never,
    priorityEngine: { getActiveLockEventName: () => null } as never,
    inputDecoder: { getEodConfirmStep: () => 0 } as never,
    openPicker: () => true,
    interrupt: vi.fn()
  });
  return deck.getState().session;
};

/** Every text about the tasks of an interruption: the windows, the tray, the deck, the command line, a shortcut's toast, Ctrl+K and the reminder. */
function textsOf(d: ReturnType<typeof newDesk>, views: Array<{ container: HTMLElement }>): string[] {
  const session = d.engine.getCurrentSession();
  const shown = views.flatMap(({ container }) => [
    ...[...container.querySelectorAll('p, li, button, span, div')].filter(node => !node.querySelector('p, li, div, section, ul, main, button'))
      .map(node => node.textContent ?? ''),
    ...[...container.querySelectorAll('[title], [aria-label]')].flatMap(node => [node.getAttribute('title') ?? '', node.getAttribute('aria-label') ?? ''])
  ]);
  const agent = new AgentService({
    session: () => d.engine.getCurrentSession(), openSessions: () => d.engine.getOpenSessions(), worklogsOn: () => [], worklogsBetween: () => [],
    toPlace: () => [], schedule: () => null, weekChanges: () => null, providerName: () => 'Jira', isWorkingDay: () => true,
    listedTasks: () => [], ownTasks: () => [], projects: () => []
  } as never, {} as never);
  const now = agent.run('now');
  const holds = (now.data as { running: { interruption: { holds: string | null } } }).running.interruption.holds;
  const toasts: string[] = [];
  let pressed: (() => void) | null = null;
  const shortcuts = new ShortcutService({
    shortcuts: { register: (chord: string, run: () => void) => { if (/I$/.test(chord)) pressed = run; return true; }, unregister: vi.fn(), isRegistered: () => false } as never,
    settings: { getSetting: (_key: string, fallback: unknown) => fallback, setSetting: vi.fn() } as never,
    commands: { interrupt: vi.fn(), back: vi.fn(), openPicker: vi.fn(), previous: vi.fn() } as never,
    getCurrentSession: () => session,
    isSeen: () => false,
    toasts: { show: (toast: { title: string; body: string }) => { toasts.push(toast.title, toast.body); return true; } } as never
  });
  shortcuts.start();
  (pressed as (() => void) | null)?.();
  expect(toasts).not.toEqual([]);
  const backTo = deckSession(d)?.interruption?.backToKey;
  const hoursLater = Date.now() + 5 * 3_600_000;
  const reminder = dueReminder(session, null, 0, hoursLater, DEFAULT_PROMPT_DELAYS, () => false, false);
  expect(reminder?.kind).toBe('interruption-running');
  const held = reminder?.heldTaskKey;
  // A sentence at a time: one text may speak of several tasks.
  return [
    ...shown,
    ...trayLabels(d),
    ...(backTo ? [`BACK to ${backTo}`] : []),
    now.text,
    ...(holds ? [`It holds ${holds}`] : []),
    ...toasts,
    ...paletteActions({ session, toPlace: 0, previousKey: null }).map(action => action.label),
    ...(held ? [`Back to ${held}`] : [])
  ].flatMap(text => text.split(/\n|(?<=[.;,]) /));
}
