import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { DatabaseConnection } from '../src/main/db/database-connection';
import { SessionRepository } from '../src/main/db/repositories/session-repository';
import { WorklogRepository } from '../src/main/db/repositories/worklog-repository';
import { TaskRepository } from '../src/main/db/repositories/task-repository';
import { ProjectRepository } from '../src/main/db/repositories/project-repository';
import { SettingsRepository } from '../src/main/db/repositories/settings-repository';
import { TimeTrackingEngine } from '../src/main/engine/time-tracking-engine';
import { BusyBarDriver } from '../src/main/hardware/busybar-driver';
import { DisplayRenderer } from '../src/main/hardware/display-renderer';
import { InputDecoder } from '../src/main/hardware/input-decoder';
import { IPCHandlerRegistry } from '../src/main/ipc/ipc-handler-registry';
import {
  MiniWindowController,
  MiniWindowLike,
  MiniWindowManager,
  MiniWindowState,
  Rectangle
} from '../src/main/windows/mini-window-manager';
import {
  MINI_WINDOW_MARGIN,
  MINI_WINDOW_RECLAIM_AFTER_SYSTEM_MS,
  MINI_WINDOW_RECLAIM_DELAY_MS,
  MINI_WINDOW_SETTING_KEY,
  MINI_WINDOW_SIZE
} from '../src/main/windows/window-constants';
import { IPCChannel } from '../src/shared/ipc-channels';
import { ArgumentNullException } from '../src/shared/dtos';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn(), emit: vi.fn() },
  BrowserWindow: vi.fn(),
  app: { isPackaged: false, getSystemLocale: () => 'en-US' },
  powerMonitor: { on: vi.fn() }
}));

import { ipcMain } from 'electron';
import type { ActiveSessionDTO, ProjectDTO } from '../src/shared/dtos';

const PRIMARY: Rectangle = { x: 0, y: 0, width: 1920, height: 1040 };
const SECOND: Rectangle = { x: 1920, y: 0, width: 1280, height: 1024 };

/** A window that records what was done to it and fires its own events. */
class FakeMiniWindow implements MiniWindowLike {
  public destroyed = false;
  public bounds: Rectangle;
  public readonly shown = vi.fn();
  public readonly focused = vi.fn();
  public readonly shownInactive = vi.fn();
  public readonly onTop = vi.fn();
  public readonly movedTop = vi.fn();
  public inactive = false;
  private readonly handlers = new Map<string, Array<() => void>>();

  constructor(bounds: Rectangle) {
    this.bounds = bounds;
  }

  isDestroyed(): boolean { return this.destroyed; }
  show(): void { this.shown(); }
  showInactive(): void { this.shownInactive(); }
  focus(): void { this.focused(); }
  getBounds(): Rectangle { return this.bounds; }
  /** As Windows does: a move by the app is reported like one by the user. */
  setBounds(bounds: Rectangle): void { this.bounds = { ...bounds }; this.fire('moved'); }
  setAlwaysOnTop(flag: boolean, level?: string): void { this.onTop(flag, level); }
  moveTop(): void { this.movedTop(); }
  on(event: 'moved' | 'closed' | 'blur', listener: () => void): this {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), listener]);
    return this;
  }
  /** As Electron does: a close destroys the window, then reports 'closed'. */
  close(): void { this.destroy(); }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.fire('closed');
  }
  moveTo(x: number, y: number): void {
    this.bounds = { ...this.bounds, x, y };
    this.fire('moved');
  }
  blur(): void { this.fire('blur'); }
  private fire(event: string): void {
    for (const listener of this.handlers.get(event) ?? []) listener();
  }
}

/** The settings repository's two calls, over a map, so state is inspectable. */
class MemorySettings {
  public readonly values = new Map<string, unknown>();
  getSetting<T>(key: string, defaultValue: T): T {
    return (this.values.has(key) ? this.values.get(key) : defaultValue) as T;
  }
  setSetting<T>(key: string, value: T): void {
    this.values.set(key, value);
  }
  stored(): MiniWindowState | undefined {
    return this.values.get(MINI_WINDOW_SETTING_KEY) as MiniWindowState | undefined;
  }
}

describe('MiniWindowManager', () => {
  let settings: MemorySettings;
  let displays: Rectangle[];
  let created: FakeMiniWindow[];
  let manager: MiniWindowManager;
  let appFocused: boolean;

  beforeEach(() => {
    appFocused = false;
    settings = new MemorySettings();
    displays = [PRIMARY];
    created = [];
    manager = new MiniWindowManager({
      createWindow: (bounds, options) => {
        const win = new FakeMiniWindow(bounds);
        win.inactive = options?.inactive === true;
        created.push(win);
        return win;
      },
      screen: {
        getAllDisplays: () => displays.map(workArea => ({ workArea })),
        getPrimaryDisplay: () => ({ workArea: displays[0] })
      },
      settings,
      appHasFocus: () => appFocused
    });
  });

  describe('growing with the open tasks', () => {
    const top = PRIMARY.y + 100;
    const bottom = PRIMARY.y + PRIMARY.height;

    it('SetHeight_RoomBelow_GrowsDown_AndComesBack', () => {
      manager.open();
      created[0].moveTo(PRIMARY.x + 10, top);

      manager.setHeight(136);
      expect(created[0].bounds).toEqual({ x: PRIMARY.x + 10, y: top, width: MINI_WINDOW_SIZE.width, height: 136 });
      manager.setHeight(56);
      expect(created[0].bounds).toEqual({ x: PRIMARY.x + 10, y: top, ...MINI_WINDOW_SIZE });
    });

    it('SetHeight_AtTheScreensBottom_GrowsUp_AndTheRememberedPlaceStays', () => {
      manager.open();
      const home = { x: PRIMARY.x + 10, y: bottom - 56 };
      created[0].moveTo(home.x, home.y);

      manager.setHeight(324);

      expect(created[0].bounds.y + created[0].bounds.height).toBe(bottom);
      expect(settings.stored()).toMatchObject(home);
      manager.setHeight(56);
      expect(created[0].bounds).toEqual({ ...home, ...MINI_WINDOW_SIZE });
    });

    it('SetHeight_MovedWhileTall_StaysWhereItWasPut', () => {
      manager.open();
      manager.setHeight(136);
      created[0].moveTo(PRIMARY.x + 50, top);

      manager.setHeight(56);

      expect(created[0].bounds).toEqual({ x: PRIMARY.x + 50, y: top, ...MINI_WINDOW_SIZE });
      expect(settings.stored()).toMatchObject({ x: PRIMARY.x + 50, y: top });
    });

    it('SetHeight_AnyRequest_NeverOutOfTheScreen', () => {
      manager.setHeight(136); // Not open: nothing to size.
      displays = [{ x: 0, y: 0, width: 1280, height: 300 }];
      manager.open();

      manager.setHeight(1_000_000);
      expect(created[0].bounds).toMatchObject({ y: 0, height: 300 });
      manager.setHeight(3);
      expect(created[0].bounds.height).toBe(56);
      expect(() => manager.setHeight(Number.NaN)).toThrow();
    });
  });

  describe('staying on top', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('Blur_FocusGoesToAnotherApp_TakesTheTopBackWithoutTheFocus', () => {
      // Set once at creation, it ended up behind ordinary windows (2026-11-18).
      manager.open();
      const win = created[0];
      win.focused.mockClear();

      win.blur();
      vi.advanceTimersByTime(MINI_WINDOW_RECLAIM_DELAY_MS - 1);
      expect(win.movedTop).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);

      expect(win.onTop).toHaveBeenCalledWith(true, 'floating');
      expect(win.movedTop).toHaveBeenCalledTimes(1);
      expect(win.focused).not.toHaveBeenCalled();
      expect(win.shown).not.toHaveBeenCalled();
    });

    it('Blur_FocusGoesToTheAppsOwnWindow_LeavesItInFront', () => {
      manager.open();
      appFocused = true;

      created[0].blur();
      vi.advanceTimersByTime(MINI_WINDOW_RECLAIM_DELAY_MS);

      expect(created[0].movedTop).not.toHaveBeenCalled();
    });

    it('ReclaimTopSoon_AfterAWake_WaitsForTheDesktopToSettle', () => {
      manager.open();

      manager.reclaimTopSoon();
      manager.reclaimTopSoon();
      vi.advanceTimersByTime(MINI_WINDOW_RECLAIM_AFTER_SYSTEM_MS);

      expect(created[0].movedTop).toHaveBeenCalledTimes(1);
    });

    it('ReclaimTopSoon_ClosedOrDisposedMeanwhile_TouchesNothing', () => {
      manager.reclaimTopSoon();
      vi.advanceTimersByTime(MINI_WINDOW_RECLAIM_AFTER_SYSTEM_MS);
      expect(created).toHaveLength(0);

      manager.open();
      const win = created[0];
      win.blur();
      manager.dispose();
      vi.advanceTimersByTime(MINI_WINDOW_RECLAIM_DELAY_MS);

      expect(win.movedTop).not.toHaveBeenCalled();
    });
  });

  it('Constructor_MissingDependency_Throws', () => {
    expect(() => new MiniWindowManager(undefined as never)).toThrow(ArgumentNullException);
    expect(() => new MiniWindowManager({ screen: {}, settings } as never)).toThrow(ArgumentNullException);
  });

  it('Open_NothingSaved_PlacesItBottomRightOfThePrimaryDisplay', () => {
    manager.open();

    expect(created).toHaveLength(1);
    expect(created[0].bounds).toEqual({
      x: PRIMARY.width - MINI_WINDOW_SIZE.width - MINI_WINDOW_MARGIN,
      y: PRIMARY.height - MINI_WINDOW_SIZE.height - MINI_WINDOW_MARGIN,
      ...MINI_WINDOW_SIZE
    });
    expect(manager.isOpen()).toBe(true);
    expect(settings.stored()?.open).toBe(true);
  });

  it('Open_SavedOnADisplayStillPresent_ReopensWhereItWasLeft', () => {
    displays = [PRIMARY, SECOND];
    settings.setSetting(MINI_WINDOW_SETTING_KEY, { open: false, x: 2000, y: 100 });

    manager.open();

    expect(created[0].bounds).toMatchObject({ x: 2000, y: 100 });
  });

  it('Open_SavedOnAMonitorSinceUnplugged_BringsItBackOnScreen', () => {
    // Saved on the second monitor; only the primary is left. Always on top of
    // nothing, off-screen, it would be unreachable.
    settings.setSetting(MINI_WINDOW_SETTING_KEY, { open: true, x: 2000, y: 100 });

    manager.open();

    const { x, y } = created[0].bounds;
    expect(x + MINI_WINDOW_SIZE.width).toBeLessThanOrEqual(PRIMARY.width);
    expect(y + MINI_WINDOW_SIZE.height).toBeLessThanOrEqual(PRIMARY.height);
  });

  it('Open_SavedHalfOffTheEdge_BringsItBackOnScreen', () => {
    settings.setSetting(MINI_WINDOW_SETTING_KEY, { open: false, x: PRIMARY.width - 100, y: 100 });

    manager.open();

    expect(created[0].bounds.x).toBe(PRIMARY.width - MINI_WINDOW_SIZE.width - MINI_WINDOW_MARGIN);
  });

  it('Open_AlreadyOpen_BringsTheSameWindowForward', () => {
    manager.open();
    manager.open();

    expect(created).toHaveLength(1);
    expect(created[0].shown).toHaveBeenCalled();
    expect(created[0].focused).toHaveBeenCalled();
  });

  it('OpenQuietly_Closed_OpensItWithoutTheFocus', () => {
    // An interruption from the bar or the deck (P12d): the user may be typing elsewhere.
    manager.openQuietly();

    expect(created).toHaveLength(1);
    expect(created[0].inactive).toBe(true);
    expect(manager.isOpen()).toBe(true);
  });

  it('OpenQuietly_AlreadyOpen_ShowsItWithoutTheFocus', () => {
    manager.open();
    created[0].focused.mockClear();

    manager.openQuietly();

    expect(created).toHaveLength(1);
    expect(created[0].shownInactive).toHaveBeenCalled();
    expect(created[0].focused).not.toHaveBeenCalled();
  });

  it('Moved_RemembersThePositionAndKeepsItOpen', () => {
    manager.open();

    created[0].moveTo(300, 400);

    expect(settings.stored()).toEqual({ open: true, x: 300, y: 400 });
  });

  it('Moved_AfterDestroy_RecordsNothing', () => {
    manager.open();
    const win = created[0];
    win.destroyed = true; // destroyed without its 'closed' having run yet
    const before = settings.stored();

    win.moveTo(1, 2);

    expect(settings.stored()).toEqual(before);
  });

  it('Toggle_OpensThenCloses_AnsweringTheNewStateAndNotifying', () => {
    const seen: boolean[] = [];
    manager.subscribe(open => seen.push(open));

    expect(manager.toggle()).toBe(true);
    expect(manager.toggle()).toBe(false);

    expect(manager.isOpen()).toBe(false);
    expect(seen).toEqual([true, false]);
    // Closed by the user: it stays closed at the next launch.
    expect(settings.stored()?.open).toBe(false);
  });

  it('Subscribe_Unsubscribed_HearsNothingMore', () => {
    const listener = vi.fn();
    const unsubscribe = manager.subscribe(listener);
    unsubscribe();

    manager.toggle();

    expect(listener).not.toHaveBeenCalled();
  });

  it('Dispose_WithTheApp_ClosesItButRemembersItWasOpen', () => {
    // Windows quits an app only once its last window is gone; the mini timer
    // must go with the dashboard, and come back with it.
    const listener = vi.fn();
    manager.open();
    manager.subscribe(listener);

    manager.dispose();

    expect(created[0].destroyed).toBe(true);
    expect(manager.isOpen()).toBe(false);
    expect(settings.stored()?.open).toBe(true);
    expect(listener).not.toHaveBeenCalled();
  });

  it('Dispose_ThenTheWindowsOwnClose_StillRemembersItWasOpen', () => {
    // A quit closes every window; the mini timer's 'closed' arriving after
    // dispose must not be taken for the user closing it.
    manager.open();
    const win = created[0];

    manager.dispose();
    manager.dispose();
    win.close();

    expect(settings.stored()?.open).toBe(true);
  });

  it('Dispose_NeverOpened_DoesNothing', () => {
    expect(() => manager.dispose()).not.toThrow();
    expect(settings.stored()).toBeUndefined();
  });

  it('Restore_LeftOpenLastTime_ReopensIt', () => {
    settings.setSetting(MINI_WINDOW_SETTING_KEY, { open: true });

    manager.restore();

    expect(created).toHaveLength(1);
  });

  it('Restore_ClosedOrNeverUsed_LeavesItClosed', () => {
    manager.restore();
    settings.setSetting(MINI_WINDOW_SETTING_KEY, { open: false, x: 10, y: 10 });
    manager.restore();

    expect(created).toHaveLength(0);
  });

  it('Restore_CorruptSetting_ReadsAsClosed', () => {
    // Anything but a literal true is closed: a truthy string must not open a
    // window on every launch.
    settings.setSetting(MINI_WINDOW_SETTING_KEY, { open: 'yes' });

    manager.restore();

    expect(created).toHaveLength(0);
  });
});

describe('IPCHandlerRegistry with the mini timer', () => {
  let dbConn: DatabaseConnection;
  let engine: TimeTrackingEngine;

  type Handler = (...args: unknown[]) => unknown;

  /** The handler registered last for a channel -- this test's registry. */
  function handlerFor(channel: string): Handler {
    const calls = vi.mocked(ipcMain.handle).mock.calls as unknown as Array<[string, Handler]>;
    const found = [...calls].reverse().find(([name]) => name === channel);
    if (!found) throw new Error(`No handler for ${channel}`);
    return found[1];
  }

  function fakeWindow(destroyed = false): BrowserWindow {
    return {
      isDestroyed: () => destroyed,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
      webContents: { isDestroyed: () => false, send: vi.fn() }
    } as unknown as BrowserWindow;
  }

  function fakeController(): MiniWindowController & { emit(open: boolean): void } {
    let open = false;
    const listeners: Array<(open: boolean) => void> = [];
    return {
      isOpen: () => open,
      toggle: () => { open = !open; return open; },
      setHeight: vi.fn(),
      subscribe: listener => { listeners.push(listener); return () => undefined; },
      emit: value => { open = value; listeners.forEach(l => l(value)); }
    };
  }

  function buildRegistry(options: Partial<ConstructorParameters<typeof IPCHandlerRegistry>[0]>): void {
    const settingsRepo = new SettingsRepository(dbConn);
    const driver = new BusyBarDriver('10.0.4.20', true);
    new IPCHandlerRegistry({
      engine,
      taskRepo: new TaskRepository(dbConn),
      settingsRepo,
      driver,
      inputDecoder: new InputDecoder(driver, engine),
      renderer: new DisplayRenderer(driver),
      getWindow: () => null,
      ...options
    }).registerAllHandlers();
  }

  beforeEach(() => {
    vi.mocked(ipcMain.handle).mockClear();
    dbConn = new DatabaseConnection(':memory:');
    engine = new TimeTrackingEngine(
      new SessionRepository(dbConn),
      new WorklogRepository(dbConn),
      new TaskRepository(dbConn),
      undefined,
      new ProjectRepository(dbConn)
    );
  });

  afterEach(() => {
    engine.dispose();
    dbConn.close();
  });

  it('MiniHandlers_NoController_AnswerClosed', async () => {
    buildRegistry({});

    expect(await handlerFor(IPCChannel.MINI_TOGGLE)({})).toBe(false);
    expect(await handlerFor(IPCChannel.MINI_IS_OPEN)({})).toBe(false);
  });

  it('MiniHandlers_WithController_ToggleAndReport', async () => {
    buildRegistry({ miniWindow: fakeController() });

    expect(await handlerFor(IPCChannel.MINI_TOGGLE)({})).toBe(true);
    expect(await handlerFor(IPCChannel.MINI_IS_OPEN)({})).toBe(true);
    expect(await handlerFor(IPCChannel.MINI_TOGGLE)({})).toBe(false);
  });

  it('MiniSetHeight_ANumber_ReachesTheWindow_AnythingElseIsRefused', async () => {
    const controller = fakeController();
    buildRegistry({ miniWindow: controller });

    await handlerFor(IPCChannel.MINI_SET_HEIGHT)({}, 136);
    expect(controller.setHeight).toHaveBeenCalledWith(136);
    await expect(handlerFor(IPCChannel.MINI_SET_HEIGHT)({}, '136')).rejects.toThrow();
    expect(controller.setHeight).toHaveBeenCalledTimes(1);
  });

  it('OpenSessions_EveryWindowIsToldOfEachChange_AndMayActOnOne', async () => {
    const window = fakeWindow();
    buildRegistry({ getWindow: () => window });
    new ProjectRepository(dbConn).saveProject({ id: 'P', key: 'P', name: 'P', providerId: 'sprintticker' } as ProjectDTO);
    for (const id of ['A', 'B']) {
      new TaskRepository(dbConn).saveTask({ id, projectId: 'P', key: `${id}-1`, title: id, status: 'todo' });
    }
    const told = () => (vi.mocked(window.webContents.send).mock.calls.filter(([channel]) => channel === IPCChannel.ON_OPEN_SESSIONS_UPDATED).at(-1)?.[1] as ActiveSessionDTO[]).map(s => `${s.taskId}:${s.status}`);

    await handlerFor(IPCChannel.START_ALONGSIDE)({}, { taskId: 'A' });
    await handlerFor(IPCChannel.START_ALONGSIDE)({}, { taskId: 'B' });
    expect(told()).toEqual(['B:TRACKING', 'A:TRACKING']);
    const open = (await handlerFor(IPCChannel.GET_OPEN_SESSIONS)({})) as ActiveSessionDTO[];
    await handlerFor(IPCChannel.ACT_ON_SESSION)({}, open[1].sessionId, 'pause');
    expect(told()).toEqual(['B:TRACKING', 'A:PAUSED']);
    expect(await handlerFor(IPCChannel.ACT_ON_SESSION)({}, 'no-such-session', 'stop')).toEqual({ success: false, seconds: 0 });
    expect(told()).toEqual(['B:TRACKING', 'A:PAUSED']);

    // During an interruption: which wait, and one of them after all.
    await handlerFor(IPCChannel.ACT_ON_SESSION)({}, open[1].sessionId, 'resume');
    const { interruption } = await handlerFor(IPCChannel.INTERRUPTION_START)({}, { source: 'mini' }) as ActiveSessionDTO;
    const running = async () => (await handlerFor(IPCChannel.GET_OPEN_SESSIONS)({}) as ActiveSessionDTO[]).filter(s => s.status === 'TRACKING').map(s => s.sessionId);
    expect(await handlerFor(IPCChannel.INTERRUPTION_WHICH_WAIT)({}, interruption!.id, [open[1].sessionId])).toBe(true);
    expect(await running()).toEqual([open[1].sessionId]);
    expect(await handlerFor(IPCChannel.INTERRUPTION_TASK_WAITS)({}, interruption!.id, open[1].sessionId, true)).toBe(true);
    expect(await running()).toEqual([]);
    expect(told()).toEqual(['B:PAUSED', 'A:PAUSED']);
  });

  it('Broadcast_ReachesEveryLiveWindowAndSkipsADestroyedOne', () => {
    // The mini timer is a second window; a broadcast that reached only the
    // dashboard left it showing a session that had ended.
    const dashboard = fakeWindow();
    const mini = fakeWindow();
    const closing = fakeWindow(true);
    const controller = fakeController();
    buildRegistry({ getWindow: () => dashboard, getWindows: () => [dashboard, mini, closing], miniWindow: controller });

    controller.emit(true);

    expect(dashboard.webContents.send).toHaveBeenCalledWith(IPCChannel.ON_MINI_VISIBILITY, true);
    expect(mini.webContents.send).toHaveBeenCalledWith(IPCChannel.ON_MINI_VISIBILITY, true);
    expect(closing.webContents.send).not.toHaveBeenCalled();
  });

  it('Broadcast_NoWindowList_FallsBackToTheDashboard', () => {
    const dashboard = fakeWindow();
    const controller = fakeController();
    buildRegistry({ getWindow: () => dashboard, miniWindow: controller });

    controller.emit(false);

    expect(dashboard.webContents.send).toHaveBeenCalledWith(IPCChannel.ON_MINI_VISIBILITY, false);
  });

  it('OpenTaskPicker_RevealsTheDashboardWithThePickerAction', async () => {
    const dashboard = fakeWindow();
    buildRegistry({ getWindow: () => dashboard });

    expect(await handlerFor(IPCChannel.OPEN_TASK_PICKER)({})).toBe(true);

    expect(dashboard.show).toHaveBeenCalled();
    expect(dashboard.webContents.send).toHaveBeenCalledWith(IPCChannel.ON_HARDWARE_INPUT_EVENT, {
      inputKey: 'app',
      actionAssigned: 'TRIGGER_TASK_SELECTOR_MODAL'
    });
  });

  it('OpenPickers_WithPickerWindow_OpenItInEachMode', async () => {
    // P7b: the mini timer's buttons open the picker's own window.
    const dashboard = fakeWindow();
    const pickerWindow = { open: vi.fn(() => true) };
    buildRegistry({ getWindow: () => dashboard, pickerWindow });

    expect(await handlerFor(IPCChannel.OPEN_TASK_PICKER)({})).toBe(true);
    expect(await handlerFor(IPCChannel.OPEN_ASSIGN_PICKER)({})).toBe(true);

    expect(pickerWindow.open).toHaveBeenNthCalledWith(1, 'start');
    expect(pickerWindow.open).toHaveBeenNthCalledWith(2, 'assign');
    expect(dashboard.show).not.toHaveBeenCalled();
  });

  it('OpenPicker_PickerWindowFails_AnswersItsAnswer', async () => {
    const pickerWindow = { open: vi.fn(() => false) };
    buildRegistry({ getWindow: () => null, pickerWindow });

    expect(await handlerFor(IPCChannel.OPEN_TASK_PICKER)({})).toBe(false);
  });

  it('OpenTaskPicker_NoDashboard_AnswersFalse', async () => {
    buildRegistry({ getWindow: () => null });

    expect(await handlerFor(IPCChannel.OPEN_TASK_PICKER)({})).toBe(false);
  });
});
