import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { BrowserWindow, Menu, Tray } from 'electron';
import { DatabaseConnection } from '../src/main/db/database-connection';
import { SessionRepository } from '../src/main/db/repositories/session-repository';
import { WorklogRepository } from '../src/main/db/repositories/worklog-repository';
import { TaskRepository } from '../src/main/db/repositories/task-repository';
import { ProjectRepository } from '../src/main/db/repositories/project-repository';
import { SettingsRepository } from '../src/main/db/repositories/settings-repository';
import { TimeTrackingEngine } from '../src/main/engine/time-tracking-engine';
import { PriorityPreemptionEngine } from '../src/main/services/priority-preemption-engine';
import { ContextScheduleService } from '../src/main/services/context-schedule-service';
import { DeckActionService } from '../src/main/services/deck-action-service';
import { SessionEnding, plainSessionEnding } from '../src/main/services/session-commands';
import { BusyBarDriver } from '../src/main/hardware/busybar-driver';
import { DisplayRenderer } from '../src/main/hardware/display-renderer';
import { InputDecoder } from '../src/main/hardware/input-decoder';
import { loadAnimationSequence } from '../src/main/hardware/animation-sequence';
import { decodePng } from '../src/main/hardware/png-decode';
import { TrayManager } from '../src/main/tray/tray-manager';
import { FRONT_ELEMENT_IDS } from '../src/shared/device-constants';
import { BAR_ANSWER_SETTLE_MS, BAR_MENU_IDLE_MS, TASK_LOGGED_DISPLAY_SECONDS } from '../src/shared/render-constants';
import { PixelFont, ROW0_FONT, ROW1_FONT, TIMER_FONT } from '../src/shared/fonts/pixel-font';
import { glyphFor } from '../src/shared/proportional-text';
import { DeckRequest, deckProtocolOfUrl, deckStateForProtocol, parseDeckRequest } from '../src/shared/deck-protocol';
import { ProjectDTO, TaskDTO } from '../src/shared/dtos';
import { FirmwareSimulator } from './support/firmware-simulator';
import { ANIMATIONS_DIR, advance, random, realTurns } from './support/desk';

// As in display-stress.test.ts: every `.anim` read once, then from memory, so
// a file read never lands at some arbitrary point of simulated time.
vi.mock('../src/main/hardware/animation-sequence', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/main/hardware/animation-sequence')>();
  const loaded = new Map<string, ReturnType<typeof actual.loadAnimationSequence>>();
  return {
    ...actual,
    loadAnimationSequence: (dir: string, name: string) => {
      const key = path.join(dir, name);
      if (!loaded.has(key)) loaded.set(key, actual.loadAnimationSequence(dir, name));
      return loaded.get(key)!;
    }
  };
});

vi.mock('electron', () => ({
  app: { isPackaged: false, quit: vi.fn() },
  powerSaveBlocker: { start: vi.fn().mockReturnValue(1), stop: vi.fn(), isStarted: vi.fn().mockReturnValue(false) },
  Menu: { buildFromTemplate: vi.fn((template: unknown) => template) },
  Tray: vi.fn(function () {
    return { setToolTip: vi.fn(), popUpContextMenu: vi.fn(), setImage: vi.fn(), on: vi.fn(), destroy: vi.fn() };
  }),
  nativeImage: {
    createFromDataURL: vi.fn(() => ({})), createFromPath: vi.fn(() => ({})),
    createFromBuffer: vi.fn(() => ({ addRepresentation: vi.fn() }))
  }
}));

/**
 * Several tasks timed at once, on the bar, the Stream Deck and the tray: the
 * main task, "+1" when another runs, and buttons that reach that task alone.
 *
 * The app's own pieces, wired as main wires them, over a real database in
 * memory and the firmware simulator. What the bar shows is read from the
 * image it was sent, pixel by pixel in the bar's fonts, never from what the
 * renderer says it drew.
 */
describe('Several tasks on the bar, the Stream Deck and the tray', () => {
  const PROJECT = { id: 'P', key: 'SPR', name: 'Sprint', providerId: 'sprintticker' } as ProjectDTO;
  const task = (id: string, over: Partial<TaskDTO> = {}): TaskDTO =>
    ({ id, projectId: 'P', key: `SPR-${id}`, title: `Task ${id}`, status: 'todo', ...over });
  const [A, B, C] = ['1', '2', '3'].map(id => task(id));
  const LONG = task('99', { key: 'PLATFORM-12345', title: 'A very long name that no small screen can hold in one row' });
  const OTHERS = Array.from({ length: 9 }, (_, i) => task(String(20 + i)));

  let db: DatabaseConnection;
  let engine: TimeTrackingEngine;
  let device: FirmwareSimulator;
  let driver: BusyBarDriver;
  let renderer: DisplayRenderer;
  let priority: PriorityPreemptionEngine;
  let decoder: InputDecoder;
  let schedule: ContextScheduleService;
  let deck: DeckActionService;
  let tray: TrayManager;
  let ending: SessionEnding;

  const setUp = async (firmwareVersion = '1.3.1'): Promise<void> => {
    vi.setSystemTime(new Date(2026, 9, 14, 9, 0, 0));
    const next = random(7);
    device = new FirmwareSimulator({
      settleMs: 500, latencyMs: () => 2 + Math.floor(next() * 40), timingToleranceMs: 0, firmwareVersion
    }).install();
    db = new DatabaseConnection(':memory:');
    const settings = new SettingsRepository(db);
    settings.setSetting('schedule_settings', {
      enableStandupPrompt: false, lunchStartTime: '12:30', lunchEndTime: '13:30', eodWrapUpTime: '23:00'
    });
    const projects = new ProjectRepository(db);
    projects.saveProject(PROJECT);
    const tasks = new TaskRepository(db);
    for (const t of [A, B, C, LONG, ...OTHERS]) tasks.saveTask(t);
    engine = new TimeTrackingEngine(new SessionRepository(db), new WorklogRepository(db), tasks, undefined, projects);

    driver = new BusyBarDriver({ ipAddress: '10.0.4.20', forceMock: false });
    driver.startStateStreamListener = () => undefined;
    priority = new PriorityPreemptionEngine(settings);
    renderer = new DisplayRenderer(driver, priority, { animationsDir: ANIMATIONS_DIR });
    priority.setRenderer(renderer);
    renderer.setShowIdleClockFallback(true);
    renderer.setToPlaceSource(() => engine.getToPlaceSummary().count);
    renderer.setOthersRunningSource(() => engine.countOthersRunning());
    ending = plainSessionEnding(engine, renderer);
    decoder = new InputDecoder(driver, engine, priority, renderer);
    decoder.setMenuDeps({ sessionEnding: ending, recentTasks: limit => tasks.getRecent(limit) });
    schedule = new ContextScheduleService(priority, settings, engine, renderer);
    decoder.registerActionHandler(action => schedule.answerFromBar(action));
    deck = new DeckActionService({
      engine, renderer, priorityEngine: priority, inputDecoder: decoder, openPicker: () => true,
      interrupt: () => { schedule.interrupt('deck'); },
      schedule, recentTasks: limit => tasks.getRecent(limit), sessionEnding: ending
    });
    tray = new TrayManager(
      { isDestroyed: () => false } as unknown as BrowserWindow, engine, undefined, undefined,
      () => { schedule.interrupt('tray'); }, undefined,
      {
        stop: sessionId => { ending.complete(undefined, false, sessionId); },
        chooseMode: vi.fn(), getMode: () => 'WORK', endDay: vi.fn()
      }
    );
    // As the IPC registry and main draw the session: at each change, and each second it is timed.
    engine.subscribe(session => { renderer.renderActiveSession(session); });
    engine.on('tick', session => { renderer.renderActiveSession(session); });
    const connected = driver.connect();
    await advance(200);
    expect(await connected).toBe(true);
  };

  const tearDown = (): void => {
    deck.dispose();
    schedule.dispose();
    decoder.dispose();
    renderer.dispose();
    driver.disconnect();
    engine.dispose();
    db.close();
    device.uninstall();
  };

  beforeAll(async () => {
    const names = fs.readdirSync(ANIMATIONS_DIR).filter(name => fs.statSync(path.join(ANIMATIONS_DIR, name)).isDirectory());
    await Promise.all(names.map(name => loadAnimationSequence(ANIMATIONS_DIR, name)));
  }, 60_000);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await setUp();
  });

  afterEach(() => {
    device.expectClean();
    tearDown();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Long enough for a frame to reach the panel and its icon to follow. */
  const settle = () => advance(1000);
  const start = (t: TaskDTO) => engine.startTask(t.id);
  /** The task just started alongside is the main one. */
  const startAlongside = (t: TaskDTO) => engine.startTask(t.id, false, undefined, undefined, undefined, { alongside: true });
  const idOf = (t: TaskDTO) => engine.getOpenSessions().find(s => s.taskId === t.id)!.sessionId;
  /** Every open task and what it does, as the database has it. */
  const open = () => Object.fromEntries(engine.getOpenSessions().map(s => [s.taskKey, s.status]).sort());

  const press = async (key: 'start' | 'ok'): Promise<string> => {
    const did = decoder.handleHardwareInput({ type: 'button_press', key } as never);
    await realTurns();
    return did;
  };
  const turn = () => decoder.handleHardwareInput({ type: 'rotate_right', key: 'rotate_right' } as never);
  let asked = 0;
  /** A key's press, as the plugin sends it: through the JSON the socket carries. */
  const key = (action: DeckRequest['action'], extra: Partial<DeckRequest> = {}) =>
    deck.perform(parseDeckRequest(JSON.parse(JSON.stringify({ id: `k${++asked}`, action, ...extra }))), 2);

  /** Where `text` is written on the panel, whole, or null: its pixels lit in one colour, those between them not. */
  const onBar = (text: string, font: PixelFont): { left: number; right: number; row: number } | null => {
    const png = device.imageOf(FRONT_ELEMENT_IDS.FRAME);
    if (!png || device.isShowing(FRONT_ELEMENT_IDS.SCENE)) return null;
    const { width, height, rgba } = decodePng(Buffer.from(png));
    const pixel = (x: number, y: number) => rgba.readUIntBE((y * width + x) * 4, 3);
    const cells: Array<{ x: number; y: number; lit: boolean }> = [];
    let pen = 0;
    for (const char of text) {
      const glyph = glyphFor(char, font);
      glyph.rows.forEach((bits, y) => {
        for (let x = 0; x < glyph.width; x++) cells.push({ x: pen + x, y, lit: Boolean(bits & (1 << (glyph.width - 1 - x))) });
      });
      pen += glyph.width + font.letterSpacing;
    }
    const ink = pen - font.letterSpacing;
    for (let row = 0; row <= height - font.ascent; row++) {
      for (let left = 0; left + ink <= width; left++) {
        const lit = cells.filter(c => c.lit);
        const colour = pixel(left + lit[0].x, row + lit[0].y);
        const written = colour !== 0 && cells.every(c =>
          row + c.y >= height ? !c.lit : (pixel(left + c.x, row + c.y) === colour) === c.lit);
        // Nothing touching it: "+1" is not the start of "+12".
        const clear = [left - 1, left + ink].every(x => x < 0 || x >= width
          || Array.from({ length: font.ascent }, (_, y) => pixel(x, row + y)).every(p => p === 0));
        if (written && clear) return { left, right: left + ink - 1, row };
      }
    }
    return null;
  };
  const plus = (count: number) => onBar(`+${count}`, ROW1_FONT);
  const anyPlus = () => Array.from({ length: 12 }, (_, i) => i + 1).some(count => plus(count) !== null);
  const names = (t: TaskDTO) => onBar(`${t.key}: ${t.title}`.slice(0, t.key.length + 1), ROW0_FONT) ?? onBar(t.key, ROW0_FONT);

  it('SeveralTasks_ShowsTheMainOne_AndPlusOne', async () => {
    start(A);
    await settle();
    expect(names(A)).not.toBeNull();
    expect(anyPlus()).toBe(false);
    expect(deck.getState()).toMatchObject({ session: { taskKey: A.key }, othersRunning: 0 });

    startAlongside(B);
    await settle();
    expect(names(B)).not.toBeNull();
    expect(names(A)).toBeNull();
    expect(plus(1)).not.toBeNull();
    expect(deck.getState()).toMatchObject({ session: { taskKey: B.key, sessionId: idOf(B) }, othersRunning: 1 });

    // The bar's Pause, then the deck's Session key: the main task alone.
    await press('start');
    await advance(BAR_ANSWER_SETTLE_MS * 8);
    expect(open()).toEqual({ [A.key]: 'TRACKING', [B.key]: 'PAUSED' });
    // Paused, it still says another one runs.
    expect(names(B)).not.toBeNull();
    expect(plus(1)).not.toBeNull();
    key('resume');
    expect(open()).toEqual({ [A.key]: 'TRACKING', [B.key]: 'TRACKING' });

    // Another that is only paused does not run: no "+1".
    engine.pauseSession('user', idOf(A));
    await settle();
    expect(names(B)).not.toBeNull();
    expect(anyPlus()).toBe(false);
    expect(deck.getState().othersRunning).toBe(0);
    engine.resumeSession(undefined, { sessionId: idOf(A) });

    // A task that runs already is not one to start again: from there it would stop the main one.
    expect(deck.getState().recent!.map(t => t.taskKey)).not.toContain(A.key);
    turn();
    const shown: string[] = [];
    for (let i = 0; i < 6; i++) {
      await advance(300);
      shown.push(...[A, B].filter(t => onBar(t.key, ROW0_FONT)).map(t => t.key));
      turn();
    }
    expect(shown).toContain(B.key);
    expect(shown).not.toContain(A.key);
    await advance(BAR_MENU_IDLE_MS + 1000);

    // The deck's Stop ends the main task alone.
    expect(key('stop')).toMatchObject({ ok: true });
    expect(open()).toEqual({ [A.key]: 'TRACKING' });
  });

  it('MainTaskStops_TheNextOneIsShown', async () => {
    start(A);
    startAlongside(B);
    startAlongside(C);
    await settle();
    expect(names(C)).not.toBeNull();
    expect(plus(2)).not.toBeNull();

    // Pause twice on the bar: C stops, and says LOGGED for as long as it does with one task.
    await press('start');
    await advance(500);
    await press('start');
    expect(open()).toEqual({ [A.key]: 'TRACKING', [B.key]: 'TRACKING' });
    // A third press of a hurried finger was meant for C: the next task keeps timing.
    await advance(200);
    await press('start');
    expect(open()).toEqual({ [A.key]: 'TRACKING', [B.key]: 'TRACKING' });
    await advance((TASK_LOGGED_DISPLAY_SECONDS - 1) * 1000);
    expect(device.isShowing(FRONT_ELEMENT_IDS.SCENE)).toBe(true);
    await advance(3000);

    const [next, last] = engine.getOpenSessions().map(s => [A, B].find(t => t.id === s.taskId)!);
    expect(names(next)).not.toBeNull();
    expect(plus(1)).not.toBeNull();
    expect(deck.getState()).toMatchObject({ session: { taskKey: next.key }, othersRunning: 1 });

    // Stopped from the app: the last one comes up, alone.
    ending.complete(undefined, false, idOf(next));
    await advance((TASK_LOGGED_DISPLAY_SECONDS + 2) * 1000);
    expect(names(last)).not.toBeNull();
    expect(anyPlus()).toBe(false);
    expect(deck.getState()).toMatchObject({ session: { taskKey: last.key }, othersRunning: 0 });
  });

  it('Interrupt_FromTheBar_PausesAll_BackResumes', async () => {
    const bothRun = { [A.key]: 'TRACKING', [B.key]: 'TRACKING' };
    const bothWait = { [A.key]: 'PAUSED', [B.key]: 'PAUSED' };
    start(A);
    startAlongside(B);
    await settle();

    // The wheel's click, and the deck's Back.
    expect(await press('ok')).toBe('START_INTERRUPTION');
    await settle();
    expect(open()).toEqual(bothWait);
    expect(anyPlus()).toBe(false);
    expect(deck.getState()).toMatchObject({ session: { interruption: { backToKey: B.key } }, othersRunning: 0 });
    expect(key('back')).toMatchObject({ ok: true });
    await settle();
    expect(open()).toEqual(bothRun);
    expect(names(B)).not.toBeNull();
    expect(plus(1)).not.toBeNull();

    // The deck's Interrupt, and the bar's Pause twice.
    expect(key('interrupt')).toMatchObject({ ok: true });
    await settle();
    expect(open()).toEqual(bothWait);
    await press('start');
    await advance(500);
    await press('start');
    await settle();
    expect(open()).toEqual(bothRun);
    expect(engine.getCurrentSession()?.taskKey).toBe(B.key);
  });

  it('Tray_NamesTheMainTask_ActsOnlyOnIt', () => {
    const menu = () => tray.buildMenu() as unknown as Array<{ label?: string; click?: (item: unknown) => void }>;
    const click = (items: ReturnType<typeof menu>, label: string) => {
      const item = items.find(i => i.label === label);
      if (!item?.click) throw new Error(`No "${label}" in ${items.map(i => i.label).filter(Boolean).join(', ')}`);
      item.click({ checked: false });
    };
    start(A);
    startAlongside(B);

    click(menu(), `Pause ${B.key}`);
    expect(open()).toEqual({ [A.key]: 'TRACKING', [B.key]: 'PAUSED' });
    click(menu(), `Resume ${B.key}`);
    expect(open()).toEqual({ [A.key]: 'TRACKING', [B.key]: 'TRACKING' });

    // The menu names B; A becomes the main task while it is open. The click is about B.
    const opened = menu();
    engine.setMainSession(idOf(A));
    click(opened, `Stop ${B.key}`);
    expect(open()).toEqual({ [A.key]: 'TRACKING' });

    // One task: no name needed, as before.
    expect(menu().map(i => i.label)).toEqual(expect.arrayContaining(['Pause', 'Stop']));
    expect(vi.mocked(Menu.buildFromTemplate)).toHaveBeenCalled();
  });

  it('Tray_SeveralTasks_WorkWithoutATicketGoesByItsName', () => {
    // Its key is shared by all such work: "Pause MISC-1" would name nothing.
    start(A);
    engine.startTask('adhoc_1', true, 'Lunch & learn', undefined, undefined, { alongside: true });
    const labels = () => (tray.buildMenu() as unknown as Array<{ label?: string }>).map(i => i.label);

    // Windows takes a single & for the underline of a shortcut.
    expect(labels()).toEqual(expect.arrayContaining(['Pause Lunch && learn', 'Stop Lunch && learn']));
    engine.stopSession();
    engine.startTask('adhoc_2', true, 'A name far too long to be read in the menu of a small icon', undefined, undefined, { alongside: true });
    expect(labels().find(l => l?.startsWith('Pause'))).toBe('Pause A name far too long to be read in the m…');
  });

  it('Tray_Tooltip_SaysHowManyOthersRun', () => {
    const tip = () => {
      const made = new TrayManager({} as BrowserWindow, engine);
      made.initialize();
      const shown = vi.mocked(Tray).mock.results.at(-1)!.value.setToolTip.mock.lastCall![0] as string;
      made.destroy();
      return shown;
    };
    start(A);
    expect(tip()).not.toContain('+');
    startAlongside(B);
    expect(tip()).toBe('SprintTicker: TRACKING [SPR-2] - Task 2 · +1 running');
  });

  it('LongName_PlusNine_StaysInTheScreen', async () => {
    for (const other of OTHERS) (engine.getCurrentSession() ? startAlongside : start)(other);
    startAlongside(LONG);
    // Five digits of time, the widest there is, once the next tick has drawn it.
    vi.setSystemTime(Date.now() + (123 * 60 + 45) * 60_000);
    await advance(3000);

    /** "+9" and `others`, each whole, on the panel and apart. */
    const wholeAndApart = (...others: Array<[string, PixelFont]>) => {
      const badge = plus(9);
      expect(badge).not.toBeNull();
      for (const [text, font] of others) {
        const found = onBar(text, font);
        expect(found, text).not.toBeNull();
        if (found!.row === badge!.row) expect(badge!.left - found!.right, text).toBeGreaterThan(1);
      }
    };
    wholeAndApart(['123:45', TIMER_FONT]);
    // The name is cut before the edge, with its marker.
    const whole = `${LONG.key}: ${LONG.title}`;
    const cut = Array.from({ length: whole.length - 3 }, (_, i) => `${whole.slice(0, i + 3)}…`);
    const cutName = () => cut.some(text => onBar(text, ROW0_FONT) !== null);
    expect(cutName()).toBe(true);

    // Just paused, when row 1 says what a second Pause does; then paused.
    await press('start');
    await advance(500);
    wholeAndApart(['AGAIN=STOP', ROW1_FONT]);
    await advance(5000);
    wholeAndApart(['123:45', TIMER_FONT]);
    expect(cutName()).toBe(true);

    // With interruptions to place, which take row 1 and send the time to row 0.
    schedule.interrupt('window');
    engine.backFromInterruption();
    engine.resumeSession(undefined, { sessionId: idOf(LONG) });
    await settle();
    wholeAndApart(['1 TO PLACE', ROW1_FONT], ['123:45', ROW0_FONT]);
  });

  it('SeveralTasks_NoForbiddenRequestOrder', async () => {
    /** The display requests the bar gets while `minutes` go by. */
    const during = async (minutes: number): Promise<number> => {
      const before = device.trace.length;
      await advance(minutes * 60_000);
      return device.trace.length - before;
    };
    const counts: number[][] = [];
    for (const firmware of ['1.2.4', '1.3.1']) {
      device.expectClean();
      tearDown();
      await setUp(firmware);
      start(A);
      await settle();
      const alone = await during(3);
      startAlongside(B);
      startAlongside(C);
      await settle();
      const together = await during(3);
      // The main one paused: the others' seconds are not the bar's.
      engine.pauseSession('user', idOf(C));
      await settle();
      counts.push([alone, together, await during(3)]);

      // Every change of screen, some landing on top of the one before.
      for (const gap of [0, 20, 300, 1500]) {
        const steps: Array<() => unknown> = [
          () => engine.resumeSession(undefined, { sessionId: idOf(C) }),
          () => engine.pauseSession('user', idOf(A)),
          () => press('ok'),
          () => key('back'),
          () => engine.setMainSession(idOf(B)),
          () => key('stop'),
          () => startAlongside(B),
          () => engine.resumeSession(undefined, { sessionId: idOf(A) }),
          () => turn(),
          () => ending.complete(undefined, true, idOf(A)),
          () => startAlongside(A),
          () => ending.discard(idOf(A)),
          () => startAlongside(A),
          () => engine.setMainSession(idOf(C)),
          () => engine.pauseSession('user', idOf(C))
        ];
        for (const step of steps) {
          await step();
          if (gap) await advance(gap);
        }
        await advance(BAR_MENU_IDLE_MS + 5000);
      }
      ending.complete(undefined, false, idOf(A));
      ending.complete(undefined, false, idOf(B));
      ending.complete(undefined, false, idOf(C));
      await advance(8000);
      expect(device.shown()).toEqual([]);
    }
    device.expectClean();
    // As many requests as with one task, and none for a paused one.
    for (const [alone, together, paused] of counts) {
      expect(alone).toBeGreaterThan(0);
      expect(together).toBe(alone);
      expect(paused).toBe(0);
    }
  }, 60_000);

  it('OldPlugin_StillControlsTheMainTask', () => {
    // Plugin 0.6.6 names protocol 2, and takes any other hello for an app it cannot read.
    const protocol = deckProtocolOfUrl('/api/v1/deck?protocol=2');
    expect(protocol).toBe(2);
    start(A);
    startAlongside(B);

    // Every field it reads, where it reads it.
    expect(deckStateForProtocol(deck.getState(), protocol)).toMatchObject({
      session: {
        taskId: B.id, taskKey: B.key, taskTitle: B.title, isAdHoc: false, status: 'tracking', elapsedSeconds: 0,
        finishNeedsConfirmation: false
      },
      prompt: null, toPlace: 0, previousTask: null, recent: [], standupRunning: null, nothingTimingInHours: false
    });
    // Its presses name no task: they are the main one's.
    expect(key('pause')).toMatchObject({ ok: true });
    expect(open()).toEqual({ [A.key]: 'TRACKING', [B.key]: 'PAUSED' });
    expect(key('resume')).toMatchObject({ ok: true });
    expect(open()).toEqual({ [A.key]: 'TRACKING', [B.key]: 'TRACKING' });
    expect(key('finish')).toMatchObject({ ok: false, error: 'needs-confirmation' });
    expect(key('finish', { confirmed: true })).toMatchObject({ ok: true });
    expect(open()).toEqual({ [A.key]: 'TRACKING' });

    // Plugin 0.5 names none, and gets the state it was built for.
    const oldest = deckStateForProtocol(deck.getState(), deckProtocolOfUrl('/api/v1/deck'));
    expect(Object.keys(oldest).sort()).toEqual(['icon', 'prompt', 'session']);
    expect(oldest.session).not.toHaveProperty('sessionId');
  });

  it('DeckPress_MadeForATaskThatIsNoLongerTheMainOne_ChangesNothing', () => {
    // The new plugin names the task its keys show: one press, one task.
    start(A);
    startAlongside(B);
    const shown = idOf(B);
    engine.setMainSession(idOf(A));

    for (const action of ['pause', 'stop', 'finish', 'discard'] as const) {
      expect(key(action, { confirmed: true, sessionId: shown })).toMatchObject({ ok: false, error: 'no-session' });
    }
    expect(open()).toEqual({ [A.key]: 'TRACKING', [B.key]: 'TRACKING' });
    expect(key('pause', { sessionId: idOf(A) })).toMatchObject({ ok: true });
    expect(open()).toEqual({ [A.key]: 'PAUSED', [B.key]: 'TRACKING' });
  });
});
