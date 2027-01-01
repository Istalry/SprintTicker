import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { MiniBar } from '../../src/renderer/components/MiniBar';
import { TaskPicker, TaskPickerProps } from '../../src/renderer/components/TaskPicker';
import { TodayEntries } from '../../src/renderer/components/TodayEntries';
import { DayTimeline } from '../../src/renderer/components/DayTimeline';
import { CheckWeekDialog } from '../../src/renderer/components/CheckWeekDialog';
import { WeekCalendar } from '../../src/renderer/views/History/WeekCalendar';
import { WorklogHistoryView } from '../../src/renderer/views/History/WorklogHistoryView';
import { EndMyDayDialog } from '../../src/renderer/views/EOD/EndMyDayDialog';
import type { ActiveSessionDTO, ProjectDTO, TaskDTO, UndoStateDTO, WorklogDTO } from '../../src/shared/dtos';
import type { PickerDataDTO } from '../../src/shared/task-picker';
import { MINI_ICON_PX, MINI_ROW_END_PX } from '../../src/shared/mini-window';
import { addLocalDays, localDateKey } from '../../src/shared/local-date';
import { weekStartKey } from '../../src/shared/working-days';
import { TRACKING_SESSION, installElectronApi } from './electron-api-mock';

/** Several tasks timed at once, in the main window and the mini timer (the mockup approved on 2026-12-30). */

const session = (n: number, key: string, extra: Partial<ActiveSessionDTO> = {}): ActiveSessionDTO => ({
  ...TRACKING_SESSION, sessionId: `S-${n}`, taskId: `T-${n}`, taskKey: key, taskTitle: `Title of ${key}`, providerId: 'openproject', ...extra
});
const MAIN = session(1, 'OP-12', { elapsedSeconds: 3725 });
const SECOND = session(2, 'OP-17', { elapsedSeconds: 2041 });
const PAUSED = session(3, 'OP-23', { elapsedSeconds: 600, status: 'PAUSED' });
const openWith = (open: ActiveSessionDTO[], overrides: Record<string, unknown> = {}) => installElectronApi({
  getCurrentSession: vi.fn().mockResolvedValue(open[0] ?? null),
  getOpenSessions: vi.fn().mockResolvedValue(open),
  actOnSession: vi.fn().mockResolvedValue({ success: true, seconds: 2041 }),
  ...overrides
});
type Bridge = ReturnType<typeof openWith>;
/** What main sends once the open tasks changed. */
const push = (bridge: Bridge, open: ActiveSessionDTO[]) => act(() => {
  bridge.emit('onSessionUpdated', open[0] ?? null);
  bridge.emit('onOpenSessionsUpdated', open);
});
const alongside = () => screen.findByRole('region', { name: 'Tasks running alongside' });
const rows = (list: HTMLElement) => within(list).getAllByRole('listitem').map(row => /OP-\d+/.exec(row.textContent ?? '')?.[0]);
const row = (list: HTMLElement, key: string) => within(list).getAllByRole('listitem').find(item => item.textContent?.includes(key))!;
const click = (name: string, within_?: HTMLElement) =>
  fireEvent.click((within_ ? within(within_) : screen).getByRole('button', { name }));

const PROJECT: ProjectDTO = { id: 'p', key: 'OP', name: 'Bakery' };
const task = (n: number, key: string): TaskDTO => ({ id: `T-${n}`, projectId: 'p', key, title: `Title of ${key}`, status: 'todo' });
const FREE = task(40, 'OP-40');
const PICKER: PickerDataDTO = {
  previous: null, recent: [], starred: [], tasks: [task(1, 'OP-12'), task(2, 'OP-17'), task(3, 'OP-23'), FREE], projects: [PROJECT], projectSeconds: {}
};

const DAY = addLocalDays(weekStartKey(localDateKey()), -7);
const on = (dateKey: string, h: number, m = 0) => new Date(`${dateKey}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`).toISOString();
const entry = (id: string, key: string, dateKey: string, h: number, minutes: number, extra: Partial<WorklogDTO> = {}): WorklogDTO => ({
  id, sessionId: `s-${id}`, taskId: `t-${key}`, taskKey: key, taskTitle: `Title of ${key}`, projectId: 'p', projectName: 'Bakery',
  durationSeconds: minutes * 60, startedAtUtc: on(dateKey, h), comment: '', createdAtUtc: on(dateKey, h),
  syncState: 'sent', providerSeconds: minutes * 60, ...extra
});
/** Two tasks started alongside each other: 2h from 9:00, and 1h inside them. */
const together = (dateKey: string) => [
  entry('1', 'OP-12', dateKey, 9, 120, { alongside: ['s-2'] }),
  entry('2', 'OP-17', dateKey, 10, 60, { alongside: ['s-1'] })
];
/** Two entries that overlap by mistake: nobody started them together. */
const mistaken = (dateKey: string) => [
  entry('3', 'OP-31', dateKey, 14, 60),
  entry('4', 'OP-32', dateKey, 14, 20, { syncState: 'held-overlap', providerSeconds: undefined, overlapsTaskKey: 'OP-31' })
];
const NO_HOURS = { getScheduleSettings: vi.fn().mockRejectedValue(new Error('no hours')) };
const DIFFERENCE = 'The difference is 1h 00m: tasks that ran at the same time count once in the work time.';

describe('Several tasks in the windows', () => {
  it('Picker_StartAlongside_ByMouseAndKeyboard', async () => {
    const open = (props: Partial<TaskPickerProps>) => {
      installElectronApi({ getPickerData: vi.fn().mockResolvedValue(PICKER) });
      const onPick = vi.fn();
      const onStartAlongside = vi.fn();
      const { unmount } = render(
        <TaskPicker isOpen mode="switch" onClose={vi.fn()} onPick={onPick} open={[MAIN]} onStartAlongside={onStartAlongside} {...props} />
      );
      return { onPick, onStartAlongside, unmount };
    };
    const highlight = async () => {
      const field = screen.getByRole('combobox', { name: 'Search tasks' });
      await screen.findByText('OP-40');
      fireEvent.change(field, { target: { value: 'OP-40' } });
      return field;
    };

    // The keyboard: Enter is still the switch, Ctrl+Enter starts alongside.
    let picker = open({});
    let field = await highlight();
    expect(screen.getByText('Enter switches · Ctrl+Enter starts alongside')).toBeTruthy();
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
    expect(picker.onStartAlongside).toHaveBeenCalledWith(expect.objectContaining({ task: expect.objectContaining({ key: 'OP-40' }) }));
    expect(picker.onPick).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(picker.onPick).toHaveBeenCalledTimes(1);
    expect(picker.onStartAlongside).toHaveBeenCalledTimes(1);
    picker.unmount();

    // The mouse: both on the chosen row, the switch first.
    picker = open({});
    await highlight();
    const actions = within(screen.getByRole('option', { name: /^OP-40/ })).getAllByRole('button', { hidden: true })
      .filter(button => /^(Switch|Start alongside)$/.test(button.textContent ?? ''));
    expect(actions.map(button => button.textContent)).toEqual(['Switch', 'Start alongside']);
    fireEvent.click(actions[1]);
    expect(picker.onStartAlongside).toHaveBeenCalledTimes(1);
    expect(picker.onPick).not.toHaveBeenCalled();
    picker.unmount();

    // Nothing timing: one start, as before.
    picker = open({ mode: 'start', open: [] });
    field = await highlight();
    expect(screen.queryByText(/alongside/i)).toBeNull();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(picker.onPick).toHaveBeenCalledTimes(1);
    picker.unmount();

    // The button is on Today with one task only, and its picker stops nothing.
    const bridge = openWith([MAIN], { getPickerData: vi.fn().mockResolvedValue(PICKER) });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start alongside…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Start alongside' });
    expect(within(dialog).getByText('Nothing stops. Each task keeps its own time.')).toBeTruthy();
    await within(dialog).findByText('OP-40');
    // The open task cannot be started twice.
    expect(within(dialog).queryByText('OP-12')).toBeNull();
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Search tasks' }), { target: { value: 'OP-40' } });
    fireEvent.keyDown(within(dialog).getByRole('combobox', { name: 'Search tasks' }), { key: 'Enter' });
    await waitFor(() => expect(bridge.api.startAlongside).toHaveBeenCalledWith({ taskId: 'T-40' }));
    expect(bridge.api.startTask).not.toHaveBeenCalled();
  });

  it('Today_ListsEachTask_WithItsOwnActions', async () => {
    const bridge = openWith([MAIN, PAUSED, SECOND], { getSessionDays: vi.fn().mockResolvedValue([]) });
    render(<App />);

    // The main task keeps the card; the others are under it, the running ones first.
    expect(await screen.findByText('Main task')).toBeTruthy();
    const list = await alongside();
    expect(within(list).getByRole('heading', { name: 'Alongside · 2' })).toBeTruthy();
    expect(rows(list)).toEqual(['OP-17', 'OP-23']);
    expect(row(list, 'OP-17').textContent).toContain('00:34:01');
    expect(row(list, 'OP-17').textContent).toContain('Running');
    expect(row(list, 'OP-23').textContent).toContain('00:10:00');
    expect(row(list, 'OP-23').textContent).toContain('Paused');

    // The time is main's, once a second: nothing is counted here.
    push(bridge, [MAIN, PAUSED, { ...SECOND, elapsedSeconds: 2042 }]);
    expect(row(list, 'OP-17').textContent).toContain('00:34:02');

    // Every button acts on its own task.
    const acted = vi.mocked(bridge.api.actOnSession);
    const expectLast = (id: string, action: string) => waitFor(() => expect(acted).toHaveBeenLastCalledWith(id, action));
    click('Pause OP-17', list);
    await expectLast('S-2', 'pause');
    click('Resume OP-23', list);
    await expectLast('S-3', 'resume');
    click('Stop OP-17', list);
    await expectLast('S-2', 'stop');
    click('Make main: OP-23', list);
    await expectLast('S-3', 'main');
    click('More ways to stop OP-17', list);
    expect(bridge.api.getSessionDays).toHaveBeenLastCalledWith('S-2');
    fireEvent.click(within(list).getByRole('menuitem', { name: /^✓ Done/ }));
    await expectLast('S-2', 'done');
    // Discard asks first, and says the others go on.
    click('More ways to stop OP-23', list);
    fireEvent.click(within(list).getByRole('menuitem', { name: /^Discard/ }));
    expect(acted).toHaveBeenCalledTimes(5);
    expect(list.textContent).toContain('Nothing of this session on OP-23 is kept or sent. The other tasks continue.');
    click('Discard 10m', list);
    await expectLast('S-3', 'discard');
    // The card's own buttons name the main task as well.
    click('Pause');
    await expectLast('S-1', 'pause');

    // Back to one task: the card alone, as it always was.
    push(bridge, [MAIN]);
    expect(screen.queryByRole('region', { name: 'Tasks running alongside' })).toBeNull();
    expect(screen.queryByText('Main task')).toBeNull();
  });

  it('Picker_ATaskAlreadyTimed_BecomesTheMainOne_NothingStops', async () => {
    installElectronApi({ getPickerData: vi.fn().mockResolvedValue(PICKER) });
    const onPick = vi.fn();
    const onStartAlongside = vi.fn();
    render(
      <TaskPicker isOpen mode="switch" runningTaskId="T-1" open={[MAIN, SECOND, PAUSED]} onClose={vi.fn()} onPick={onPick} onStartAlongside={onStartAlongside} />
    );
    expect(await screen.findByText('Switch stops OP-12. Start alongside stops nothing.')).toBeTruthy();
    const field = screen.getByRole('combobox', { name: 'Search tasks' });
    const chosen = async (key: string) => {
      fireEvent.change(field, { target: { value: key } });
      return screen.findByRole('option', { name: new RegExp(`^${key}`) });
    };

    expect((await chosen('OP-23')).textContent).toMatch(/paused.*Resume as main/);
    expect((await chosen('OP-17')).textContent).toMatch(/running.*Make main/);
    expect(screen.getByText('Enter makes it the main task')).toBeTruthy();
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(onStartAlongside).toHaveBeenCalledWith(expect.objectContaining({ task: expect.objectContaining({ key: 'OP-17' }) }));
    expect(onPick).not.toHaveBeenCalled();
  });

  it('Picker_OwnWork_StartsAlongsideWithItsNote', async () => {
    installElectronApi({ getPickerData: vi.fn().mockResolvedValue(PICKER) });
    const onStartAlongside = vi.fn();
    render(<TaskPicker isOpen mode="switch" open={[MAIN]} onClose={vi.fn()} onPick={vi.fn()} onStartAlongside={onStartAlongside} />);
    await screen.findByText('OP-40');

    fireEvent.change(screen.getByRole('combobox', { name: 'Search tasks' }), { target: { value: 'Backup files' } });
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Search tasks' }), { key: 'Enter', ctrlKey: true });

    expect(onStartAlongside).toHaveBeenCalledWith(expect.objectContaining({ ownTitle: 'Backup files' }));
  });

  it('Mini_OneOfSeveralStopped_UndoHasALineOfItsOwn', async () => {
    const bridge = openWith([MAIN, SECOND]);
    render(<MiniBar />);
    const list = await screen.findByRole('list', { name: 'Tasks running alongside' });
    click('Stop OP-17', list);
    click('Stop', within(list).getByRole('group', { name: 'Stop OP-17' }));

    const undo: UndoStateDTO = { kind: 'stop', label: 'Stopped OP-17 · 34m', outcome: 'sent', expiresAtUtc: new Date(Date.now() + 9000).toISOString() };
    act(() => bridge.emit('onUndoChanged', undo));
    push(bridge, [MAIN]);

    // The main task keeps the row; the window has one line more.
    expect(screen.getByText('OP-12')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Undo' }).textContent).toContain('Stopped OP-17 · 34m');
    await waitFor(() => expect(bridge.api.setMiniWindowHeight).toHaveBeenLastCalledWith(84));
    click('Undo');
    expect(bridge.api.runUndo).toHaveBeenCalledTimes(1);
  });

  it('Mini_EachRowsButtons_SitUnderTheMainTasksOwn', async () => {
    // The mockup's columns: a row's Stop under the main Stop, never under
    // Interrupt or Switch. "Previous task" widens the main row by one button.
    const previous = task(9, 'OP-9');
    for (const [before, extra] of [[null, 0], [previous, 1]] as const) {
      openWith([MAIN, SECOND], { getPreviousTask: vi.fn().mockResolvedValue(before) });
      const { unmount } = render(<MiniBar />);
      const list = await screen.findByRole('list', { name: 'Tasks running alongside' });
      if (extra) await screen.findByRole('button', { name: 'Previous task: OP-9' });
      const mainStop = screen.getByRole('button', { name: 'Stop' });
      const mainButtons = [...mainStop.parentElement!.children].filter(child => child.tagName === 'BUTTON');
      const rowStop = within(list).getByRole('button', { name: 'Stop OP-17' });
      const rowButtons = [...rowStop.parentElement!.children];
      const empty = (parseFloat(row(list, 'OP-17').style.paddingRight) - MINI_ROW_END_PX) / MINI_ICON_PX;
      expect(mainButtons).toHaveLength(5 + extra);
      expect(rowButtons.length - rowButtons.indexOf(rowStop) + empty).toBe(mainButtons.length - mainButtons.indexOf(mainStop));
      unmount();
    }
  });

  it('Picker_TheChosenRow_ShowsItsStartsInPlaceOfTheProject', async () => {
    const started = PICKER.tasks.map(t => ({ ...t, status: 'in_progress' as const }));
    installElectronApi({ getPickerData: vi.fn().mockResolvedValue({ ...PICKER, tasks: started }) });
    render(<TaskPicker isOpen mode="switch" runningTaskId="T-1" open={[MAIN]} onClose={vi.fn()} onPick={vi.fn()} onStartAlongside={vi.fn()} />);
    await screen.findByText('OP-40');
    fireEvent.change(screen.getByRole('combobox', { name: 'Search tasks' }), { target: { value: 'Title' } });
    const options = screen.getAllByRole('option').filter(option => /^OP-/.test(option.textContent ?? ''));
    const chosen = options.find(option => option.getAttribute('aria-selected') === 'true')!;
    expect(chosen.textContent).not.toContain('Bakery');
    expect(chosen.textContent).toMatch(/^OP-\d+Title of OP-\d+in progress/);
    expect(chosen.textContent).toContain('SwitchStart alongside');
    expect(options.filter(option => option !== chosen).every(option => option.textContent?.includes('Bakery'))).toBe(true);
  });

  it('Mini_StopThenDiscard_TheFocusFollowsTheQuestion', async () => {
    openWith([MAIN, SECOND]);
    render(<MiniBar />);
    const list = await screen.findByRole('list', { name: 'Tasks running alongside' });
    click('Stop OP-17', list);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep timing OP-17' }));
    click('Discard…', list);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep it' }));
    click('Keep it');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep timing OP-17' }));
    click('Keep timing OP-17');
    expect(document.activeElement).toBe(within(list).getByRole('button', { name: 'Stop OP-17' }));
  });

  it('Interruption_TheHeldTasksRest_NoButtonOfTheirOwn', async () => {
    const interruption = {
      id: 'int_1', name: null, title: 'Interruption 10:30', startedAtUtc: '2026-11-10T09:00:00.000Z', index: 1, source: 'window' as const,
      interruptedSessionId: 'S-1', interruptedTaskKey: 'OP-12', interruptedTaskTitle: 'The task', interruptedWasPaused: false, waiting: [{ sessionId: 'S-1', taskKey: 'OP-12', name: 'OP-12' }], asksWhichWait: false
    };
    openWith([{ ...MAIN, sessionId: 'int_1', isAdHoc: true, interruption }], { getOpenSessions: vi.fn().mockResolvedValue([PAUSED, { ...SECOND, status: 'PAUSED' }]) });
    render(<App />);

    expect(await screen.findByRole('button', { name: 'Another' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Tasks running alongside' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start alongside…' })).toBeNull();
    // Stop, Done and "Make main" come back after it.
    const list = await screen.findByRole('region', { name: 'Your tasks' });
    expect(rows(list)).toEqual(['OP-23', 'OP-17']);
    expect(within(list).queryByRole('button', { name: /^(Stop|Make main|More ways)/ })).toBeNull();
  });

  it('Mini_ListsEachTask_WithItsOwnActions', async () => {
    const bridge = openWith([MAIN, PAUSED, SECOND]);
    render(<MiniBar />);
    const list = await screen.findByRole('list', { name: 'Tasks running alongside' });

    expect(rows(list)).toEqual(['OP-17', 'OP-23']);
    expect(row(list, 'OP-17').textContent).toContain('00:34:01');
    expect(row(list, 'OP-23').textContent).toContain('00:10:00');
    // The window grows with its rows: 56 px, and 40 for each other task.
    await waitFor(() => expect(bridge.api.setMiniWindowHeight).toHaveBeenLastCalledWith(136));

    const acted = vi.mocked(bridge.api.actOnSession);
    const expectLast = (id: string, action: string) => waitFor(() => expect(acted).toHaveBeenLastCalledWith(id, action));
    click('Pause OP-17', list);
    await expectLast('S-2', 'pause');
    click('Resume OP-23', list);
    await expectLast('S-3', 'resume');
    click('Make OP-17 the main task', list);
    await expectLast('S-2', 'main');
    // Stop asks which end, in the row, for that task alone.
    click('Stop OP-17', list);
    let ending = within(list).getByRole('group', { name: 'Stop OP-17' });
    click('Stop', ending);
    await expectLast('S-2', 'stop');
    click('Stop OP-23', list);
    ending = within(list).getByRole('group', { name: 'Stop OP-23' });
    click('Done', ending);
    await expectLast('S-3', 'done');
    click('Stop OP-23', list);
    click('Discard…', within(list).getByRole('group', { name: 'Stop OP-23' }));
    expect(acted).not.toHaveBeenLastCalledWith('S-3', 'discard');
    click('Discard', within(list).getByRole('alertdialog', { name: 'Discard 10m of OP-23?' }));
    await expectLast('S-3', 'discard');
    click('Pause');
    await expectLast('S-1', 'pause');

    // One task: one row, the size it always had.
    push(bridge, [MAIN]);
    expect(screen.queryByRole('list', { name: 'Tasks running alongside' })).toBeNull();
    await waitFor(() => expect(bridge.api.setMiniWindowHeight).toHaveBeenLastCalledWith(56));
  });

  it('Totals_ShowWorkTimeAndTimeOnTasks', async () => {
    const today = localDateKey();

    // Today: 9 to 11 worked, 3h on the two tasks.
    installElectronApi();
    let view = render(<TodayEntries session={null} worklogs={together(today)} />);
    const region = screen.getByRole('region', { name: "Today's entries" });
    expect(region.textContent).toContain('2h 00m work time · 3h 00m on tasks · 3h 00m sent');
    expect(within(region).getByText(DIFFERENCE)).toBeTruthy();
    view.unmount();

    // Nothing ran together: one figure, as before.
    view = render(<TodayEntries session={null} worklogs={[entry('1', 'OP-12', today, 9, 120)]} />);
    expect(screen.getByRole('region', { name: "Today's entries" }).textContent).not.toMatch(/work time|on tasks|difference/);
    view.unmount();

    // The week.
    installElectronApi({ getWorklogsRange: vi.fn().mockResolvedValue(together(DAY)), ...NO_HOURS });
    view = render(<WorklogHistoryView />);
    fireEvent.click(screen.getByRole('button', { name: 'Week' }));
    fireEvent.click(screen.getByRole('button', { name: 'The week before' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('2h 00m work time · 3h 00m on 2 tasks · 2 entries'));
    expect(screen.getByText(DIFFERENCE)).toBeTruthy();
    expect(screen.getByRole('row', { name: /^Work time · each hour once/ }).textContent).toMatch(/2h 00m$/);
    expect(screen.getByRole('row', { name: /^Time on tasks · every task's own time/ }).textContent).toMatch(/3h 00m$/);
    view.unmount();

    // End my day, with both tasks still running since 13:00.
    const running = [
      { ...MAIN, startTimeUtc: on(today, 13), elapsedSeconds: 3600 }, { ...SECOND, startTimeUtc: on(today, 13), elapsedSeconds: 3600 }
    ];
    const openWork = running.map(s => ({ sessionId: s.sessionId, startedAtUtc: s.startTimeUtc, durationSeconds: 3600, sendable: true }));
    openWith([{ ...running[0], openWork }, running[1]], { getWorklogsByDate: vi.fn().mockResolvedValue(together(today)), ...NO_HOURS });
    render(<EndMyDayDialog isOpen onClose={vi.fn()} onLater={vi.fn()} onEnded={vi.fn()} onCheckGaps={vi.fn()} />);
    expect(await screen.findByText((_text, element) => element?.tagName === 'P' && element.textContent === '3h 00m work time · 5h 00m on tasks · 3h 00m sent to OpenProject · 2h 00m to send')).toBeTruthy();
    expect(screen.getByText(DIFFERENCE.replace('1h', '2h'))).toBeTruthy();
    const dialog = screen.getByRole('dialog', { name: 'End my day' });
    expect(dialog.textContent).toContain('Ending your day stops 2 tasks, OP-12 and OP-17 (they stay open in OpenProject)');
  });

  it('History_Alongside_SideBySide_NoWarning', async () => {
    const entries = [...together(DAY), ...mistaken(DAY)];
    installElectronApi({ getWorklogsRange: vi.fn().mockResolvedValue(entries), getLastWeekClosed: vi.fn().mockResolvedValue(null), ...NO_HOURS });
    const block = (container: HTMLElement, key: string) => within(container).getByRole('button', { name: new RegExp(key) });
    const lane = (container: HTMLElement, key: string) => Number((block(container, key).parentElement as HTMLElement).dataset.column);
    const placeOf = (container: HTMLElement, key: string, side: 'left' | 'top') => (block(container, key).parentElement as HTMLElement).style[side];

    // The calendar: beside each other, and only the mistake is amber.
    let view = render(<WeekCalendar monday={DAY} revision={0} onChanged={vi.fn()} onAdd={vi.fn()} />);
    const calendar = await screen.findByRole('region', { name: 'The week as a calendar' });
    await within(calendar).findAllByText('OP-12');
    expect([lane(calendar, 'OP-12'), lane(calendar, 'OP-17')]).toEqual([0, 1]);
    expect(placeOf(calendar, 'OP-12', 'left')).not.toBe(placeOf(calendar, 'OP-17', 'left'));
    const warned = (container: HTMLElement, key: string) => /amber/.test(block(container, key).className);
    expect([warned(calendar, 'OP-12'), warned(calendar, 'OP-17'), warned(calendar, 'OP-32')]).toEqual([false, false, true]);
    expect(calendar.textContent).not.toMatch(/OP-1[27][^.]*overlap/);
    view.unmount();

    // The day's strip: one above the other, never one on top of the other.
    view = render(
      <DayTimeline day={new Date(`${DAY}T00:00`)} entries={entries} schedule={null} onGap={vi.fn()} selectedId={null}
        onSelect={vi.fn()} onAction={vi.fn()} onChanged={vi.fn()} />
    );
    const strip = screen.getByRole('group', { name: 'The day as a timeline' });
    expect([lane(strip, 'OP-12'), lane(strip, 'OP-17')]).toEqual([0, 1]);
    expect(placeOf(strip, 'OP-12', 'top')).not.toBe(placeOf(strip, 'OP-17', 'top'));
    view.unmount();

    // Check my week names the mistake alone.
    render(<CheckWeekDialog monday={DAY} onClose={vi.fn()} onOpenDay={vi.fn()} onExport={vi.fn()} />);
    const dialog = await screen.findByRole('dialog', { name: 'Check my week' });
    expect(await within(dialog).findByText("2 entries overlap · OP-32's 20m waits")).toBeTruthy();
    // The two hours together count once, as in the views behind the dialog.
    expect(within(dialog).getByText(/^3h 00m work time\. 1 thing to look at\./)).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/OP-12|OP-17/);
  });

  it('SixTasks_ShowsFive_ThenAButton', async () => {
    const seven = [MAIN, ...[2, 3, 4, 5, 6, 7].map(n => session(n, `OP-${n}0`))];
    const bridge = openWith(seven);
    const view = render(<App />);
    const list = await alongside();

    // Five in all, the main task counted.
    expect(rows(list)).toEqual(['OP-20', 'OP-30', 'OP-40', 'OP-50']);
    const more = within(list).getByRole('button', { name: 'Show 2 more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(rows(list)).toHaveLength(6);
    expect(within(list).getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true');
    // Five open: none hidden, no button.
    push(bridge, seven.slice(0, 5));
    expect(rows(list)).toHaveLength(4);
    expect(within(list).queryByRole('button', { name: /^Show/ })).toBeNull();
    view.unmount();

    const mini = openWith(seven);
    render(<MiniBar />);
    const small = await screen.findByRole('list', { name: 'Tasks running alongside' });
    expect(rows(small)).toHaveLength(4);
    // 56 for the main row, 4 x 40, and 28 for the button's.
    await waitFor(() => expect(mini.api.setMiniWindowHeight).toHaveBeenLastCalledWith(244));
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(rows(small)).toHaveLength(6);
    await waitFor(() => expect(mini.api.setMiniWindowHeight).toHaveBeenLastCalledWith(324));
    // Past what the window can hold, the list scrolls inside it.
    expect(small.className).toMatch(/overflow-y-auto/);
  });

  it('ActionOnAStoppedTask_SaysSo_ChangesNothing', async () => {
    // Stopped in the mini timer, and this window not told yet: main refuses.
    const gone = { actOnSession: vi.fn().mockResolvedValue({ success: false, seconds: 0 }) };
    const bridge = openWith([MAIN, SECOND, PAUSED], gone);
    const view = render(<App />);
    const list = await alongside();

    click('Stop OP-17', list);

    const said = await screen.findByText('OP-17 was already stopped. No other task changed.');
    expect(bridge.api.actOnSession).toHaveBeenCalledTimes(1);
    expect(bridge.api.actOnSession).toHaveBeenCalledWith('S-2', 'stop');
    expect(bridge.api.completeSession).not.toHaveBeenCalled();
    // It stays once the list is right again, until it is put away.
    push(bridge, [MAIN, PAUSED]);
    expect(rows(list)).toEqual(['OP-23']);
    expect(said.isConnected).toBe(true);
    // The row under the pointer is another task's now: the second click of a double click does nothing.
    click('Stop OP-23', list);
    expect(bridge.api.actOnSession).toHaveBeenCalledTimes(1);
    click('OK');
    expect(screen.queryByText(/was already stopped/)).toBeNull();
    view.unmount();

    const mini = openWith([MAIN, SECOND], gone);
    render(<MiniBar />);
    await screen.findByRole('list', { name: 'Tasks running alongside' });
    click('Pause OP-17');
    expect(await screen.findByText('OP-17 was already stopped. No other task changed.')).toBeTruthy();
    expect(mini.api.pauseSession).not.toHaveBeenCalled();
    click('OK');
    expect(screen.queryByText(/was already stopped/)).toBeNull();
  });
});
