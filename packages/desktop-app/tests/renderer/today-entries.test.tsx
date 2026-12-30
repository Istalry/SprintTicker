import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { TodayEntries, TODAY_ENTRIES_SHOWN } from '../../src/renderer/components/TodayEntries';
import type { ActiveSessionDTO, WorklogDTO } from '../../src/shared/dtos';
import type { InterruptionToPlaceDTO } from '../../src/shared/interruption';
import { installElectronApi } from './electron-api-mock';

const at = (h: number, m: number) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};
const entry = (id: string, key: string, h: number, minutes: number, extra: Partial<WorklogDTO> = {}): WorklogDTO => ({
  id,
  sessionId: `s-${id}`,
  taskId: `t-${key}`,
  taskKey: key,
  taskTitle: `Title of ${key}`,
  durationSeconds: minutes * 60,
  startedAtUtc: at(h, 0),
  comment: '',
  createdAtUtc: at(h, 0),
  syncState: 'sent',
  ...extra
});
const PF = entry('w1', 'PF-31', 13, 100, { comment: 'Hammer and quench sounds' });
const OPS = entry('w2', 'OPS-4', 15, 20, { fromInterruption: true, syncState: 'pending' });
const TO_PLACE: InterruptionToPlaceDTO = {
  id: 'i1', name: null, title: 'Interruption 14:02', startedAtUtc: at(14, 2), endedAtUtc: at(14, 47),
  durationSeconds: 45 * 60, source: 'bar', interruptedTaskKey: 'PF-31', index: 1, ofRun: 1
};
const RUNNING: ActiveSessionDTO = {
  sessionId: 'S', projectId: 'p', taskId: 't-MG-12', taskKey: 'MG-12', taskTitle: 'Fix the lantern glow', isAdHoc: false,
  status: 'TRACKING', startTimeUtc: at(15, 30), totalPausedSeconds: 0, elapsedSeconds: 3600
};

const withProjects = {
  getPickerData: vi.fn().mockResolvedValue({
    previous: null, recent: [], starred: [],
    tasks: [{ id: 'T-9', projectId: 'P-1', key: 'SPR-9', title: 'The real task', status: 'todo' }],
    projects: [{ id: 'P-1', key: 'SPR', name: 'Sprint' }],
    projectSeconds: {}
  })
};

/** Today's entries (S5, P8e): one row per entry, its send state, ⋯, and the day counted. */
describe('Today entries', () => {
  it('Rows_OldestFirst_KeyAndTitle_ThenTheNote', async () => {
    installElectronApi();
    render(<TodayEntries session={null} worklogs={[OPS, PF]} />);

    // As History, its strip and End my day write them (2.1).
    const rows = within(screen.getByRole('region', { name: "Today's entries" })).getAllByRole('row').slice(1);
    expect(rows[0].textContent).toMatch(/^PF-31Title of PF-31.*Hammer and quench sounds1h 40m/);
    expect(within(rows[0]).getByText('Sent')).toBeTruthy();
    expect(rows[1].textContent).toMatch(/^⚡Started as an interruption:OPS-4Title of OPS-4—No note20m/);
    expect(within(rows[1]).getByText('Waiting to send')).toBeTruthy();
    expect(await screen.findByRole('columnheader', { name: 'OpenProject' })).toBeTruthy();
  });

  it('Interruption_MarkedAndExplained_OnlyWhenThereIsOne', () => {
    installElectronApi();
    const { unmount } = render(<TodayEntries session={null} worklogs={[PF, OPS]} />);
    expect(screen.getByText('⚡ marks time that started as an interruption')).toBeTruthy();
    unmount();

    render(<TodayEntries session={null} worklogs={[PF]} />);
    expect(screen.queryByText(/marks time that started/)).toBeNull();
  });

  it('Header_CountsTheDay_RunningAndToPlaceIncluded', async () => {
    installElectronApi({ getInterruptionsToPlace: vi.fn().mockResolvedValue([TO_PLACE]) });
    // Over before the interruption: the minutes two entries share count once.
    const morning = { ...PF, startedAtUtc: at(12, 0) };
    render(<TodayEntries session={RUNNING} worklogs={[morning, OPS]} />);

    // 1h 40m + 20m logged, 1h running, 45m to place; only PF-31 is at the provider.
    expect(await screen.findByText((_text, element) => element?.tagName === 'SPAN' && element.textContent === '3h 45m · 1h 40m sent · 45m to place')).toBeTruthy();
    expect(screen.getByText(', running')).toBeTruthy();
  });

  it('Running_LastRow_TitleInTask_NoteInNote', () => {
    installElectronApi();
    const { unmount } = render(<TodayEntries session={{ ...RUNNING, note: 'before v2' }} worklogs={[PF]} />);
    const rows = within(screen.getByRole('region', { name: "Today's entries" })).getAllByRole('row').slice(1);
    const running = screen.getByText('before v2').closest('tr')!;
    expect(rows[rows.length - 1]).toBe(running);
    expect(running.textContent).toContain(RUNNING.taskTitle);
    unmount();

    render(<TodayEntries session={RUNNING} worklogs={[]} />);
    expect(screen.getByText(RUNNING.taskTitle).closest('tr')!.textContent).toContain('No note');
  });

  it('Header_AnotherDaysToPlace_NotCountedToday', async () => {
    installElectronApi({
      getInterruptionsToPlace: vi.fn().mockResolvedValue([{ ...TO_PLACE, startedAtUtc: '2026-01-05T09:00:00.000Z' }])
    });
    render(<TodayEntries session={null} worklogs={[PF]} />);

    await waitFor(() => expect(screen.getByText((_text, element) => element?.tagName === 'SPAN' && element.textContent === '1h 40m · 1h 40m sent')).toBeTruthy());
  });

  it('Many_FoldsTheEarliest_ShowAllShowsThem', () => {
    installElectronApi();
    const day = Array.from({ length: TODAY_ENTRIES_SHOWN + 2 }, (_, i) => entry(`w${i}`, `K-${i}`, 8 + i, 10));
    render(<TodayEntries session={null} worklogs={day} />);

    expect(screen.queryByText('K-0')).toBeNull();
    expect(screen.getByText(`K-${TODAY_ENTRIES_SHOWN + 1}`)).toBeTruthy();
    expect(screen.getByText(/^2 earlier/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'show all' }));

    expect(screen.getByText('K-0')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'show all' })).toBeNull();
  });

  it('Menu_Correct_OpensTheCorrection', () => {
    installElectronApi();
    render(<TodayEntries session={null} worklogs={[PF]} />);

    fireEvent.click(screen.getByRole('button', { name: /^More for PF-31 at / }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Correct…' }));

    expect(screen.getByRole('dialog', { name: 'Correct an entry' })).toBeTruthy();
  });

  it('Menu_Delete_AsksFirst', () => {
    installElectronApi();
    render(<TodayEntries session={null} worklogs={[PF]} />);

    fireEvent.click(screen.getByRole('button', { name: /^More for PF-31 at / }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));

    expect(screen.getByRole('dialog', { name: 'Delete an entry' })).toBeTruthy();
  });

  it('Menu_Move_SendsItToTheTaskPicked', async () => {
    const bridge = installElectronApi(withProjects);
    render(<TodayEntries session={null} worklogs={[PF]} />);

    fireEvent.click(screen.getByRole('button', { name: /^More for PF-31 at / }));
    fireEvent.click(screen.getByRole('menuitem', { name: '↳ Move…' }));
    await screen.findByRole('dialog', { name: /to a task|on a task/ });
    fireEvent.click(await screen.findByRole('option', { name: /^Sprint/ }));
    fireEvent.click(await screen.findByText('SPR-9'));

    await waitFor(() => expect(bridge.api.moveWorklog).toHaveBeenCalledWith('w1', 'T-9'));
  });

  it('Menu_Move_ToWorkOfMyOwn_FoundByItsName', async () => {
    const own = { id: 'adhoc_7', projectId: 'ADHOC', key: 'ADHOC', title: 'Code review', status: 'todo' };
    const bridge = installElectronApi({
      getPickerData: vi.fn().mockResolvedValue({ previous: null, recent: [], starred: [], tasks: [], own: [own], projects: [], projectSeconds: {} })
    });
    render(<TodayEntries session={null} worklogs={[PF]} />);

    fireEvent.click(screen.getByRole('button', { name: /^More for PF-31 at / }));
    fireEvent.click(screen.getByRole('menuitem', { name: '↳ Move…' }));
    fireEvent.change(await screen.findByLabelText('Search tasks'), { target: { value: 'code' } });
    fireEvent.click(await screen.findByText('Code review'));

    await waitFor(() => expect(bridge.api.moveWorklog).toHaveBeenCalledWith('w1', 'adhoc_7'));
  });

  it('Menu_Move_ToNewWorkOfMyOwn_Named', async () => {
    const bridge = installElectronApi(withProjects);
    render(<TodayEntries session={null} worklogs={[PF]} />);

    fireEvent.click(screen.getByRole('button', { name: /^More for PF-31 at / }));
    fireEvent.click(screen.getByRole('menuitem', { name: '↳ Move…' }));
    fireEvent.change(await screen.findByLabelText('Search tasks'), { target: { value: 'Team sync' } });
    fireEvent.click(await screen.findByText(/A task of my own named/));

    await waitFor(() => expect(bridge.api.moveWorklog).toHaveBeenCalledWith('w1', { ownTitle: 'Team sync' }));
  });

  it('Menu_Move_ToWorkOfMyOwnInAProject', async () => {
    const bridge = installElectronApi(withProjects);
    render(<TodayEntries session={null} worklogs={[PF]} />);

    fireEvent.click(screen.getByRole('button', { name: /^More for PF-31 at / }));
    fireEvent.click(screen.getByRole('menuitem', { name: '↳ Move…' }));
    fireEvent.change(await screen.findByLabelText('Search tasks'), { target: { value: 'Dash: Backup files' } });
    fireEvent.click(await screen.findByText(/A task of my own: "Backup files" in Dash/));

    await waitFor(() => expect(bridge.api.moveWorklog).toHaveBeenCalledWith('w1', { ownTitle: 'Backup files', ownProject: 'Dash' }));
  });

  it('ByTask_OneLinePerTask_TheDaysSum_UnfoldsIntoItsEntries', () => {
    installElectronApi();
    const again = entry('w3', 'PF-31', 16, 20, { comment: 'Second pass' });
    render(<TodayEntries session={null} worklogs={[PF, OPS, again]} />);
    // Opens on the entries, as before.
    expect(screen.getByRole('button', { name: 'Entries' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Second pass')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'By task' }));

    expect(screen.queryByText('Second pass')).toBeNull();
    const pf = screen.getByRole('button', { name: '2 entries of PF-31' });
    expect(pf.closest('tr')!.textContent).toContain('2h 00m');
    fireEvent.click(pf);
    expect(pf.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Second pass')).toBeTruthy();
    expect(screen.getByText('Hammer and quench sounds')).toBeTruthy();
  });

  it('Move_Refused_SaysWhy', async () => {
    installElectronApi({ ...withProjects, moveWorklog: vi.fn().mockRejectedValue(new Error('The provider records at least 1 minute(s).')) });
    render(<TodayEntries session={null} worklogs={[PF]} />);

    fireEvent.click(screen.getByRole('button', { name: /^More for PF-31 at / }));
    fireEvent.click(screen.getByRole('menuitem', { name: '↳ Move…' }));
    fireEvent.click(await screen.findByRole('option', { name: /^Sprint/ }));
    fireEvent.click(await screen.findByText('SPR-9'));

    expect((await screen.findByRole('alert')).textContent).toMatch(/Not moved: .*at least 1 minute/);
  });

  it('Menu_KeepOff_OnlyOnAnEntryTheProviderRefused', async () => {
    // P11c: Keep off ends a refusal; on any other entry it would be a deletion.
    const refused = entry('w3', 'PF-44', 11, 30, { syncState: 'refused', refusal: 'Logging time failed: HTTP 400 - Time tracking is off.' });
    const bridge = installElectronApi();
    render(<TodayEntries session={null} worklogs={[PF, refused]} />);
    await screen.findByRole('columnheader', { name: 'OpenProject' });

    const badge = screen.getByText('Refused');
    expect(badge.getAttribute('title')).toMatch(/^Refused: Time tracking is off\./);
    fireEvent.click(screen.getByRole('button', { name: /^More for PF-31 at / }));
    expect(screen.queryByRole('menuitem', { name: /^Keep off/ })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: /^More for PF-44 at / }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Keep off OpenProject' }));

    await waitFor(() => expect(bridge.api.keepWorklogOff).toHaveBeenCalledWith('w3'));
  });

  it('Empty_SaysSo', () => {
    installElectronApi();
    render(<TodayEntries session={null} worklogs={[]} />);

    expect(screen.getByText(/Nothing logged today yet/)).toBeTruthy();
  });
});
