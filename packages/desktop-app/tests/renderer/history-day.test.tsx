import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WorklogHistoryView } from '../../src/renderer/views/History/WorklogHistoryView';
import { TodayEntries } from '../../src/renderer/components/TodayEntries';
import { defaultStartFor } from '../../src/renderer/components/AddTimeDialog';
import type { WorklogDTO } from '../../src/shared/dtos';
import { addLocalDays, localDateKey } from '../../src/shared/local-date';
import { normalizeScheduleSettings } from '../../src/shared/schedule-defaults';
import { installElectronApi } from './electron-api-mock';

const YESTERDAY = addLocalDays(localDateKey(), -1);
const yesterdayAt = (h: number, m = 0) => new Date(`${YESTERDAY}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`).toISOString();
const entry = (id: string, key: string, h: number, m: number, minutes: number, extra: Partial<WorklogDTO> = {}): WorklogDTO => ({
  id, sessionId: `s-${id}`, taskId: `t-${key}`, taskKey: key, taskTitle: `Title of ${key}`,
  durationSeconds: minutes * 60, startedAtUtc: yesterdayAt(h, m), comment: `Note ${id}`, createdAtUtc: yesterdayAt(h, m),
  syncState: 'sent', ...extra
});

const withProjects = {
  getPickerData: vi.fn().mockResolvedValue({
    previous: null, recent: [], starred: [],
    tasks: [{ id: 'T-9', projectId: 'P-1', key: 'SPR-9', title: 'The real task', status: 'todo' }],
    projects: [{ id: 'P-1', key: 'SPR', name: 'Sprint' }],
    projectSeconds: {}
  })
};

/** History on yesterday, its entries read. */
const historyOnYesterday = async (day: WorklogDTO[], overrides: Record<string, unknown> = {}) => {
  const bridge = installElectronApi({ getWorklogsByDate: vi.fn().mockResolvedValue(day), ...withProjects, ...overrides });
  render(<WorklogHistoryView />);
  fireEvent.click(screen.getByRole('button', { name: 'The day before' }));
  await waitFor(() => expect(bridge.api.getWorklogsByDate).toHaveBeenCalledWith(YESTERDAY));
  await waitFor(() => expect(screen.queryByText('Loading the day…')).toBeNull());
  return bridge;
};
const openAddTime = () => {
  fireEvent.click(screen.getByRole('button', { name: '+ Add time' }));
  return screen.getByRole('dialog', { name: 'Add time' });
};
const pickSpr9 = async (dialog: HTMLElement) => {
  fireEvent.click(within(dialog).getByRole('button', { name: /Search, or pick a recent task/ }));
  fireEvent.click(await screen.findByRole('option', { name: /^Sprint/ }));
  fireEvent.click(await screen.findByText('SPR-9'));
  await within(dialog).findByText('SPR-9');
};

/** History's day (S14, P9a): the day counted, each task's share, every entry with ⋯. */
describe("History's day", () => {
  it('Day_CountedOnce_TheBreakdownNamesFourThenCounts_TheRowsInTheOrderWorked', async () => {
    await historyOnYesterday([
      entry('w6', 'OPS-4', 16, 0, 10),
      entry('w1', 'PF-31', 9, 0, 90),
      entry('w2', 'MG-14', 11, 0, 60, { syncState: 'correction-pending' }),
      entry('w3', 'PF-31', 13, 0, 40),
      entry('w4', 'SR-8', 14, 0, 30),
      entry('w5', 'DOC-2', 15, 0, 15)
    ]);
    const day = screen.getByRole('region', { name: "The day's entries" });

    expect(within(day).getByRole('heading').textContent).toBe('4h 05m · 5 tasks · 6 entries');
    expect(within(day).getByText('all sent but 1 correction')).toBeTruthy();
    expect(within(day).getByLabelText('Time by task').textContent).toBe('PF-31 2h 10m · MG-14 1h 00m · SR-8 30m · DOC-2 15m · + 1');
    const rows = within(day).getAllByRole('row').slice(1);
    expect(rows.map(row => row.textContent?.match(/^[A-Z]+-\d+/)?.[0])).toEqual(['PF-31', 'MG-14', 'PF-31', 'SR-8', 'DOC-2', 'OPS-4']);
  });

  it('Day_Empty_SaysAddTimeIsThere', async () => {
    await historyOnYesterday([]);

    expect(screen.getByText(/Nothing logged on .*\+ Add time puts in what you did/)).toBeTruthy();
  });
});

/** Add time you didn't time (S16b, P9a). */
describe('Add time', () => {
  it('Add_ATaskPicked_SentToMainWithItsTimes_TheDayIsReadAgain', async () => {
    const bridge = await historyOnYesterday([]);
    const dialog = openAddTime();
    const add = within(dialog).getByRole('button', { name: 'Add 30m' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);

    await pickSpr9(dialog);
    fireEvent.change(within(dialog).getByPlaceholderText('What you did'), { target: { value: 'Review' } });
    fireEvent.click(add);

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add time' })).toBeNull());
    expect(bridge.api.addWorklog).toHaveBeenCalledWith({
      taskId: 'T-9', durationSeconds: 1800, startedAtUtc: yesterdayAt(9, 0), comment: 'Review'
    });
    const reads = vi.mocked(bridge.api.getWorklogsByDate).mock.calls;
    await waitFor(() => expect(reads.filter(([d]) => d === YESTERDAY).length).toBeGreaterThan(2));
  });

  it('Add_OverlapsAnEntry_SaysSo_EndItThereShortensIt', async () => {
    await historyOnYesterday([entry('w1', 'PF-31', 9, 15, 60)]);
    const dialog = openAddTime();

    const note = await within(dialog).findByText(/Overlaps/);
    expect(note.textContent).toMatch(/Overlaps PF-31, which starts at .*the later one waits/);
    fireEvent.click(within(dialog).getByRole('button', { name: /End it at .* \(15m\)/ }));

    expect((within(dialog).getByLabelText('Minutes') as HTMLInputElement).value).toBe('15');
    expect(within(dialog).queryByText(/Overlaps/)).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Add 15m' })).toBeTruthy();
  });

  it('Add_StartsInsideAnEntry_OffersToStartAfterIt', async () => {
    await historyOnYesterday([entry('w1', 'PF-31', 8, 30, 45)]);
    const dialog = openAddTime();

    fireEvent.click(await within(dialog).findByRole('button', { name: /^Start it at / }));

    expect(within(dialog).queryByText(/Overlaps/)).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Add 15m' })).toBeTruthy();
  });

  it('Add_InAClosedWeek_WarnsAndStillAdds', async () => {
    await historyOnYesterday([], { getLastWeekClosed: vi.fn().mockResolvedValue('2999-01-01') });
    const dialog = openAddTime();

    expect((await within(dialog).findByRole('note')).textContent).toMatch(/week already closed/);
    await pickSpr9(dialog);
    expect((within(dialog).getByRole('button', { name: 'Add 30m' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('Add_NewWorkOfMyOwn_Named_SentWithItsName_TheNoteSaysItStaysHere', async () => {
    const bridge = await historyOnYesterday([]);
    const dialog = openAddTime();

    fireEvent.click(within(dialog).getByRole('button', { name: /Search, or pick a recent task/ }));
    fireEvent.change(await screen.findByLabelText('Search tasks'), { target: { value: 'Team sync' } });
    fireEvent.click(await screen.findByText(/A task of my own named/));
    expect(within(dialog).getByText('Note, kept in SprintTicker')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add 30m' }));

    await waitFor(() => expect(bridge.api.addWorklog).toHaveBeenCalledWith(expect.objectContaining({ taskId: '', ownTitle: 'Team sync' })));
  });

  it('Add_RefusedByMain_SaysWhyAndStaysOpen', async () => {
    await historyOnYesterday([], {
      addWorklog: vi.fn().mockRejectedValue(new Error("Error invoking remote method 'worklog:create-manual': ArgumentException: The provider records at least 1 minute(s); a shorter worklog cannot be sent."))
    });
    const dialog = openAddTime();
    await pickSpr9(dialog);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Add 30m' }));

    expect((await within(dialog).findByRole('alert')).textContent).toBe('The provider records at least 1 minute(s); a shorter worklog cannot be sent.');
    expect(screen.getByRole('dialog', { name: 'Add time' })).toBeTruthy();
  });

  it('Add_AcrossMidnight_RefusedBeforeMain', async () => {
    const bridge = await historyOnYesterday([]);
    const dialog = openAddTime();
    await pickSpr9(dialog);

    fireEvent.change(within(dialog).getByLabelText('Started'), { target: { value: `${YESTERDAY}T23:45` } });

    expect(within(dialog).getByRole('alert').textContent).toMatch(/ends on the day it starts/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add 30m' }));
    expect(bridge.api.addWorklog).not.toHaveBeenCalled();
  });

  it('Today_AddTime_OpensOnToday', () => {
    installElectronApi();
    render(<TodayEntries session={null} worklogs={[]} />);

    const dialog = openAddTime();

    expect((within(dialog).getByLabelText('Started') as HTMLInputElement).value.startsWith(localDateKey())).toBe(true);
  });

  it('DefaultStart_TodayEndsNowRoundedDown_AnotherDayTheMorning', () => {
    const now = new Date(2026, 10, 11, 14, 47, 30).getTime();

    expect(defaultStartFor('2026-11-11', now)).toBe('2026-11-11T14:15');
    expect(defaultStartFor('2026-11-10', now)).toBe('2026-11-10T09:00');
  });
});

/** The day as a timeline (S14b, P9b): working hours, blocks, untracked stretches hatched. */
describe("History's timeline", () => {
  // Every day worked, so yesterday's hours are there whatever day the suite runs.
  const EVERY_DAY = normalizeScheduleSettings({
    standupTime: '09:00', lunchStartTime: '12:30', lunchEndTime: '13:30', eodWrapUpTime: '17:30', workingDays: [0, 1, 2, 3, 4, 5, 6]
  });
  const dayOfYesterday = () => new Date(`${YESTERDAY}T12:00`).getDay();
  const MOCKUP_DAY = [
    entry('w1', 'MG-12', 9, 30, 170),
    entry('w2', 'PF-31', 13, 30, 240, { fromInterruption: true })
  ];

  it('Timeline_TheMockupsDay_TotalsTheUntrackedAndListsEachStretch', async () => {
    await historyOnYesterday(MOCKUP_DAY, { getScheduleSettings: vi.fn().mockResolvedValue(EVERY_DAY) });
    const strip = screen.getByRole('group', { name: 'The day as a timeline' });

    expect(strip.textContent).toMatch(/6h 50m logged · 40m not timed in working hours/);
    expect(within(strip).getAllByRole('button', { name: /not timed: add time$/ })).toHaveLength(2);
    expect(within(strip).getByRole('button', { name: /^PF-31 / }).textContent).toBe('⚡ PF-31');
    expect(within(strip).getByTitle('Lunch')).toBeTruthy();
  });

  it('Timeline_AGapClicked_OpensAddTimeWithItsTimes', async () => {
    await historyOnYesterday(MOCKUP_DAY, { getScheduleSettings: vi.fn().mockResolvedValue(EVERY_DAY) });

    fireEvent.click(within(screen.getByRole('group', { name: 'The day as a timeline' })).getAllByRole('button', { name: /not timed: add time$/ })[1]);

    const dialog = screen.getByRole('dialog', { name: 'Add time' });
    expect((within(dialog).getByLabelText('Started') as HTMLInputElement).value).toBe(`${YESTERDAY}T12:20`);
    expect((within(dialog).getByLabelText('Minutes') as HTMLInputElement).value).toBe('10');
    expect(within(dialog).getByRole('button', { name: 'Add 10m' })).toBeTruthy();
  });

  const stripBlock = (key: string) => within(screen.getByRole('group', { name: 'The day as a timeline' })).getByRole('button', { name: new RegExp(`^${key} `) });
  const rowOf = (key: string) => screen.getByRole('button', { name: new RegExp(`^More for ${key} `) }).closest('tr') as HTMLElement;
  /** The strip as wide as its day in minutes, 09:00 to 17:30: a pixel is a minute. jsdom lays nothing out. */
  const minutePerPixel = () => vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.hasAttribute('data-track') ? 510 : 0;
    return { x: 0, y: 0, left: 0, top: 0, width, height: 40, right: width, bottom: 40, toJSON: () => ({}) } as DOMRect;
  });

  it('Timeline_ABlockClicked_SelectsIt_AndItsRow_AgainOpensItsActions', async () => {
    await historyOnYesterday(MOCKUP_DAY, { getScheduleSettings: vi.fn().mockResolvedValue(EVERY_DAY) });

    fireEvent.click(stripBlock('MG-12'));

    expect(stripBlock('MG-12').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelectorAll('[data-handle]')).toHaveLength(2);
    expect(rowOf('MG-12').hasAttribute('data-selected')).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(stripBlock('MG-12'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Correct…' }));

    expect(screen.getByRole('dialog', { name: 'Correct an entry' })).toBeTruthy();
  });

  it('Timeline_ARowClicked_SelectsItsBlock', async () => {
    await historyOnYesterday(MOCKUP_DAY, { getScheduleSettings: vi.fn().mockResolvedValue(EVERY_DAY) });

    fireEvent.click(rowOf('PF-31').querySelector('td')!);

    expect(stripBlock('PF-31').getAttribute('aria-pressed')).toBe('true');
    expect(stripBlock('MG-12').getAttribute('aria-pressed')).toBe('false');
  });

  it('Timeline_DragABlock_MovesIt_OnTheClocksFive', async () => {
    const bridge = await historyOnYesterday(MOCKUP_DAY, { getScheduleSettings: vi.fn().mockResolvedValue(EVERY_DAY) });
    const layout = minutePerPixel();
    try {
      fireEvent.pointerDown(stripBlock('MG-12'), { button: 0, pointerId: 1, clientX: 100, clientY: 10 });
      fireEvent.pointerMove(stripBlock('MG-12'), { button: 0, pointerId: 1, clientX: 112, clientY: 10 });
      expect(screen.getByRole('status').textContent).toMatch(/0?9:40( AM)? – 12:30( PM)? · 2h 50m/);
      fireEvent.pointerUp(stripBlock('MG-12'), { button: 0, pointerId: 1, clientX: 112, clientY: 10 });

      await waitFor(() => expect(bridge.api.updateWorklog).toHaveBeenCalledWith('w1', { startedAtUtc: yesterdayAt(9, 40), durationSeconds: 170 * 60, comment: 'Note w1' }));
    } finally {
      layout.mockRestore();
    }
  });

  it('Timeline_DragTheEndHandle_WithAlt_EndsItOnTheMinute', async () => {
    const bridge = await historyOnYesterday(MOCKUP_DAY, { getScheduleSettings: vi.fn().mockResolvedValue(EVERY_DAY) });
    fireEvent.click(stripBlock('MG-12'));
    const layout = minutePerPixel();
    try {
      const handle = document.querySelector('[data-handle="end"]') as HTMLElement;
      fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 200, clientY: 10, altKey: true });
      fireEvent.pointerUp(handle, { button: 0, pointerId: 1, clientX: 207, clientY: 10, altKey: true });

      await waitFor(() => expect(bridge.api.updateWorklog).toHaveBeenCalledWith('w1', { startedAtUtc: yesterdayAt(9, 30), durationSeconds: 177 * 60, comment: 'Note w1' }));
    } finally {
      layout.mockRestore();
    }
  });

  it('Timeline_ArrowKeys_MoveTheSelected_OnlyEnterSaves', async () => {
    const bridge = await historyOnYesterday(MOCKUP_DAY, { getScheduleSettings: vi.fn().mockResolvedValue(EVERY_DAY) });
    fireEvent.click(stripBlock('MG-12'));

    fireEvent.keyDown(stripBlock('MG-12'), { key: 'ArrowRight' });
    fireEvent.keyDown(stripBlock('MG-12'), { key: 'ArrowRight', shiftKey: true });
    expect(bridge.api.updateWorklog).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toMatch(/0?9:35( AM)? – 12:30( PM)? · 2h 55m/);

    fireEvent.keyDown(stripBlock('MG-12'), { key: 'Enter' });

    await waitFor(() => expect(bridge.api.updateWorklog).toHaveBeenCalledWith('w1', { startedAtUtc: yesterdayAt(9, 35), durationSeconds: 175 * 60, comment: 'Note w1' }));
    expect(bridge.api.updateWorklog).toHaveBeenCalledTimes(1);
  });

  it('Timeline_Escape_DropsTheArrowsChange', async () => {
    const bridge = await historyOnYesterday(MOCKUP_DAY, { getScheduleSettings: vi.fn().mockResolvedValue(EVERY_DAY) });
    fireEvent.click(stripBlock('MG-12'));

    fireEvent.keyDown(stripBlock('MG-12'), { key: 'ArrowLeft' });
    fireEvent.keyDown(stripBlock('MG-12'), { key: 'Escape' });
    fireEvent.blur(stripBlock('MG-12'));

    expect(screen.queryByRole('status')).toBeNull();
    expect(stripBlock('MG-12').getAttribute('aria-pressed')).toBe('true');
    expect(bridge.api.updateWorklog).not.toHaveBeenCalled();
  });

  it('Rename_OwnWork_FromItsMenu_NoPencilOnTheNote', async () => {
    const own = entry('w5', 'ADHOC-1', 9, 30, 60, { adHoc: true, taskTitle: 'Call with Marc', comment: 'Call with Marc' });
    const bridge = await historyOnYesterday([own], { renameAdHocTask: vi.fn().mockResolvedValue(undefined) });

    expect(screen.queryByRole('button', { name: /^Rename / })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^More for ADHOC-1 / }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename…' }));
    const field = screen.getByRole('textbox', { name: 'Name this work' });
    fireEvent.change(field, { target: { value: 'Call with Rin' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    await waitFor(() => expect(bridge.api.renameAdHocTask).toHaveBeenCalledWith('t-ADHOC-1', 'Call with Rin'));
    expect(screen.queryByRole('textbox', { name: 'Name this work' })).toBeNull();
  });

  it('Timeline_ADayOff_OnlyTheEntries_NothingUntracked', async () => {
    await historyOnYesterday(MOCKUP_DAY, { getScheduleSettings: vi.fn().mockResolvedValue({ ...EVERY_DAY, workingDays: [(dayOfYesterday() + 1) % 7] }) });
    const strip = screen.getByRole('group', { name: 'The day as a timeline' });

    expect(strip.textContent).not.toMatch(/not timed in working hours/);
    expect(within(strip).queryAllByRole('button', { name: /not timed/ })).toEqual([]);
  });

  it('Timeline_TheScheduleUnread_TheDayStillShows', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await historyOnYesterday(MOCKUP_DAY, { getScheduleSettings: vi.fn().mockRejectedValue(new Error('locked')) });

    expect(screen.getAllByRole('button', { name: /^More for / })).toHaveLength(2);
    const strip = screen.getByRole('group', { name: 'The day as a timeline' });
    expect(strip.textContent).not.toMatch(/not timed in working hours/);
    expect(within(strip).queryAllByRole('button', { name: /not timed/ })).toEqual([]);
  });

  it('Timeline_Today_TheSessionRunningIsCovered', async () => {
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    installElectronApi({
      getScheduleSettings: vi.fn().mockResolvedValue(normalizeScheduleSettings({ standupTime: '00:00', eodWrapUpTime: '23:59', lunchStartTime: '23:57', lunchEndTime: '23:58', workingDays: [0, 1, 2, 3, 4, 5, 6] })),
      getCurrentSession: vi.fn().mockResolvedValue({
        sessionId: 'S', projectId: 'p', taskId: 't', taskKey: 'MG-12', taskTitle: 'x', isAdHoc: false, status: 'TRACKING',
        startTimeUtc: startOfDay, totalPausedSeconds: 0, elapsedSeconds: 60
      })
    });
    render(<WorklogHistoryView />);

    const strip = await screen.findByRole('group', { name: 'The day as a timeline' });
    expect(within(strip).getByTitle('MG-12 · running')).toBeTruthy();
    expect(within(strip).queryAllByRole('button', { name: /not timed/ })).toEqual([]);
  });
});
