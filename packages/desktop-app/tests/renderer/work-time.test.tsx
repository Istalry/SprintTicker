import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { TodayEntries } from '../../src/renderer/components/TodayEntries';
import { DayTimeline } from '../../src/renderer/components/DayTimeline';
import { CheckWeekDialog } from '../../src/renderer/components/CheckWeekDialog';
import { WeekCalendar } from '../../src/renderer/views/History/WeekCalendar';
import { EndMyDayDialog } from '../../src/renderer/views/EOD/EndMyDayDialog';
import type { ActiveSessionDTO, WorklogDTO } from '../../src/shared/dtos';
import { localDateKey } from '../../src/shared/local-date';
import { installElectronApi } from './electron-api-mock';

const on = (day: Date, h: number, m = 0) => {
  const date = new Date(day);
  date.setHours(h, m, 0, 0);
  return date.toISOString();
};
const entry = (id: string, key: string, startedAtUtc: string, minutes: number, extra: Partial<WorklogDTO> = {}): WorklogDTO => ({
  id, sessionId: `s-${id}`, taskId: `t-${key}`, taskKey: key, taskTitle: `Title of ${key}`, durationSeconds: minutes * 60,
  startedAtUtc, comment: '', createdAtUtc: startedAtUtc, syncState: 'sent', providerSeconds: minutes * 60, ...extra
});
/** Two tasks run together from 9:00 to 10:00 on `day`. */
const together = (day: Date) => [
  entry('1', 'PF-31', on(day, 9), 60, { alongside: ['s-2'] }),
  entry('2', 'MG-12', on(day, 9), 60, { alongside: ['s-1'] })
];
const RUNNING = (now: Date): ActiveSessionDTO => ({
  sessionId: 'a', projectId: 'p', taskId: 't-A', taskKey: 'A-1', taskTitle: 'A', isAdHoc: false, status: 'TRACKING',
  startTimeUtc: on(now, 10), totalPausedSeconds: 0, elapsedSeconds: 3600, providerId: 'jira',
  openWork: [
    // The window ticks its own session: the figure in the list is the older one.
    { sessionId: 'a', startedAtUtc: on(now, 10), durationSeconds: 3500, sendable: true },
    { sessionId: 'b', startedAtUtc: on(now, 10, 30), durationSeconds: 1800, sendable: true }
  ]
});

/** The figures of a day with tasks timed together: each hour once. */
describe('Work time in the window', () => {
  it('Today_EntriesAndOpenTasks_EachHourOnce', () => {
    installElectronApi();
    const now = new Date();
    render(<TodayEntries session={RUNNING(now)} worklogs={together(now)} />);

    // 9 to 10 with two entries, 10 to 11 with two tasks running.
    const region = screen.getByRole('region', { name: "Today's entries" });
    // The tasks have 1h + 1h + 1h + 30m of their own, said apart.
    expect(region.textContent).toContain('2h 00m work time · 3h 30m on tasks · 2h 00m sent');
    expect(region.textContent).not.toMatch(/4h/);
  });

  it('Timeline_LoggedOnce', () => {
    installElectronApi();
    const day = new Date(2026, 10, 16);
    render(
      <DayTimeline
        day={day} entries={together(day)} schedule={null} onGap={vi.fn()} selectedId={null}
        onSelect={vi.fn()} onAction={vi.fn()} onChanged={vi.fn()}
      />
    );
    expect(screen.getByRole('group', { name: 'The day as a timeline' }).textContent).toMatch(/1h 00m logged|1h logged/);
    expect(screen.getByRole('group', { name: 'The day as a timeline' }).textContent).not.toContain('2h');
  });

  it('Calendar_TheDaysHeader_CountsOnce', async () => {
    const day = new Date(2026, 10, 16);
    installElectronApi({
      getWorklogsRange: vi.fn().mockResolvedValue(together(day)),
      getScheduleSettings: vi.fn().mockResolvedValue(null),
      getLastWeekClosed: vi.fn().mockResolvedValue(null)
    });
    render(<WeekCalendar monday="2026-11-16" revision={0} onChanged={vi.fn()} onAdd={vi.fn()} />);
    const calendar = await screen.findByRole('region', { name: 'The week as a calendar' });
    expect(within(calendar).getByRole('heading', { level: 3 }).textContent).toBe('1h 00m work time · 2h 00m on 2 tasks · 2 entries');
    // The day's header, before the two blocks.
    expect(within(calendar).getAllByText('1h 00m').filter(e => e.className.includes('ml-2'))).toHaveLength(1);
    expect(within(calendar).queryAllByText('2h 00m').filter(e => !e.closest('h3'))).toHaveLength(0);
  });

  it('EndMyDay_LoggedOnce_EachTaskIsSentInFull', async () => {
    const now = new Date();
    installElectronApi({
      getWorklogsByDate: vi.fn().mockResolvedValue(together(now)),
      getCurrentSession: vi.fn().mockResolvedValue(RUNNING(now)),
      getInterruptionsToPlace: vi.fn().mockResolvedValue([]),
      getScheduleSettings: vi.fn().mockRejectedValue(new Error('no hours'))
    });
    render(<EndMyDayDialog isOpen onClose={vi.fn()} onLater={vi.fn()} onEnded={vi.fn()} onCheckGaps={vi.fn()} />);
    // Worked 9 to 11. At the provider 1h + 1h, and 1h + 30m to send.
    expect(await screen.findByText((_text, element) => element?.tagName === 'P' && element.textContent === '2h 00m work time · 3h 30m on tasks · 2h 00m sent to OpenProject · 1h 30m to send')).toBeTruthy();
  });

  it('CheckMyWeek_LoggedOnce', async () => {
    const day = new Date(2026, 10, 16);
    installElectronApi({
      getWorklogsRange: vi.fn().mockResolvedValue(together(day)),
      getScheduleSettings: vi.fn().mockRejectedValue(new Error('no hours'))
    });
    render(<CheckWeekDialog monday={localDateKey(day)} onClose={vi.fn()} onOpenDay={vi.fn()} onExport={vi.fn()} />);
    const dialog = await screen.findByRole('dialog', { name: 'Check my week' });
    await within(dialog).findByText(/things? to look at\.|Nothing to look at\./);
    expect(dialog.textContent).toMatch(/1h 00m/);
    expect(dialog.textContent).not.toContain('2h 00m');
  });
});
