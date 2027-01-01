import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPCChannel } from '../src/shared/ipc-channels';
import { ProviderRequestError } from '../src/main/providers/provider-errors';
import { MAX_SYNC_ATTEMPTS } from '../src/main/sync/sync-constants';
import { AgentRig, agentRig, ok, refused } from './support/agent-rig';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn(), emit: vi.fn() },
  BrowserWindow: vi.fn(),
  app: { isPackaged: false },
  shell: { openExternal: vi.fn(async () => undefined) },
  powerMonitor: { on: vi.fn() }
}));

describe('The day from the command line', () => {
  let rig: AgentRig;
  beforeEach(async () => { rig = await agentRig(); });
  afterEach(() => { rig.dispose(); });

  const mode = () => rig.priorityEngine.getUserMode();
  const waiting = () => rig.engine.getInterruptionsToPlace().map(item => item.title);
  /** MG-12 from 9:00 and MG-13, the main task, from 9:10. */
  const twoRun = () => {
    rig.at(9);
    rig.engine.startTask('A');
    rig.at(9, 10);
    rig.alongside('B');
  };

  it('LunchAwayBack_DoWhatTheWindowDoes', async () => {
    twoRun();
    rig.at(11);
    // Away pauses nothing: a coffee is not a break.
    expect((await rig.type('away')).text).toMatch(/^Away\. What runs goes on\. 2 tasks are open, 2 running:/);
    expect([mode(), ...rig.open()]).toEqual(['AWAY', 'MG-13 TRACKING', 'MG-12 TRACKING']);
    expect((await rig.type('back')).text).toMatch(/^Back at work\. 2 tasks are open, 2 running:/);
    expect(mode()).toBe('WORK');

    rig.at(12, 30);
    expect((await rig.type('lunch')).text).toMatch(/^Lunch, until 13:30\. 2 tasks are open, none running:/);
    expect([mode(), ...rig.open()]).toEqual(['LUNCH', 'MG-13 PAUSED', 'MG-12 PAUSED']);

    rig.at(13, 30);
    const back = (await rig.type('back')).text;
    expect(back).toMatch(/^Back at work\. 2 tasks are open, none running:/);
    expect(back).toMatch(/\nStill paused: MG-13, MG-12\. To go on with one, use resume\.$/);
    expect(mode()).toBe('WORK');
    // The window's question stays the user's to answer.
    expect(rig.schedule.getResumePrompt()).not.toBeNull();

    // Lunch ends an interruption, and says so.
    rig.at(14);
    await rig.type('resume', '--task', 'MG-12');
    await rig.type('interrupt', 'Call with Marc');
    rig.at(14, 20);
    expect((await rig.type('lunch')).text).toMatch(/^Lunch\. It ended the interruption "Call with Marc", which waits to be placed\. /);
    expect([mode(), ...waiting()]).toEqual(['LUNCH', 'Call with Marc']);
    expect(rig.open()).toEqual(expect.arrayContaining(['MG-12 PAUSED', 'MG-13 PAUSED']));
  });

  it('LunchEndsTheStandUp_SaysSo', async () => {
    rig.at(12, 20);
    await rig.type('stand-up');
    rig.at(12, 30);
    expect((await rig.type('lunch')).text).toMatch(/^Lunch, until 13:30\. It ended the stand-up, logged\. Nothing is being timed\./);
    expect(rig.open()).toEqual([]);
    expect(rig.entries()).toEqual([[expect.any(String), '12:20', 10, expect.any(String)]]);
  });

  it('LunchOutsideItsHours_SaysTheScheduleDecides', async () => {
    rig.engine.startTask('A');
    rig.at(10);
    const early = (await rig.type('lunch')).text;
    expect(early).toMatch(/\nYour lunch is 12:30 to 13:30, so SprintTicker ends this one by itself within a minute\.$/);
    // It does: the schedule's next look at the clock.
    rig.schedule.evaluateSchedule();
    expect(mode()).toBe('WORK');

    rig.at(12, 40);
    await rig.type('resume');
    rig.settings.setSetting('lunch_skipped_date', null);
    await rig.type('lunch');
    rig.at(12, 50);
    const back = (await rig.type('back')).text;
    expect(back).toMatch(/\nYour lunch is 12:30 to 13:30, so SprintTicker goes back to it by itself within a minute, unless a task starts or resumes\.$/);
    rig.schedule.evaluateSchedule();
    expect(mode()).toBe('LUNCH');

    // A task resumed is working through lunch: nothing takes it back, and nothing says so.
    await rig.type('back');
    await rig.type('resume');
    rig.schedule.evaluateSchedule();
    expect([mode(), ...rig.open()]).toEqual(['WORK', 'MG-12 TRACKING']);
    await rig.type('away');
    expect((await rig.type('back')).text).not.toContain('by itself');
  });

  // Found by the test above, in the window too: lunch paused the task again within 30 s.
  it('ResumeDuringLunchHours_WithTheQuestionUp_IsWorkingThroughLunch', async () => {
    rig.engine.startTask('A');
    rig.at(12, 30);
    rig.schedule.evaluateSchedule();
    rig.at(12, 45);
    await rig.click(IPCChannel.SET_USER_MODE, 'WORK');
    expect(rig.schedule.getResumePrompt()).not.toBeNull();

    await rig.click(IPCChannel.RESUME_SESSION);
    expect(rig.schedule.getResumePrompt()).toBeNull();
    rig.schedule.evaluateSchedule();
    expect([mode(), ...rig.open()]).toEqual(['WORK', 'MG-12 TRACKING']);
  });

  it('StandUp_ThenStop_TheTaskStartsAgain', async () => {
    twoRun();
    rig.at(10);
    const joined = (await rig.type('stand-up')).text;
    expect(joined).toMatch(/^The stand-up is being timed\. Stopped and logged until it ends: MG-13, MG-12\. /);
    expect(rig.open()).toHaveLength(1);
    expect(await rig.type('stand-up')).toEqual(ok(expect.stringMatching(/^The stand-up is being timed already\. /)));

    rig.at(10, 15);
    const stopped = (await rig.type('stop')).text;
    expect(stopped).toMatch(/^Stopped .*: 15m logged\. /);
    expect(stopped).toMatch(/ Starting again now: MG-13, MG-12\./);
    await Promise.resolve();
    expect(rig.open()).toEqual(['MG-13 TRACKING', 'MG-12 TRACKING']);

    // An interruption is never ended in silence.
    await rig.type('interrupt', 'Call with Marc');
    expect(await rig.type('stand-up')).toEqual(refused(
      expect.stringMatching(/^An interruption is running, so nothing changed: stop it first\. An interruption, "Call with Marc"/)
    ));
    expect(rig.engine.isInterrupted()).toBe(true);

    // A paused task is stopped for good: the answer says it, and never that it comes back.
    await rig.type('stop');
    await rig.type('discard', '--task', 'MG-13', '--confirmed');
    await rig.type('pause');
    expect((await rig.type('stand-up')).text).toMatch(/^The stand-up is being timed\. Stopped and logged: MG-12\. /);
    rig.at(10, 25);
    expect((await rig.type('stop')).text).not.toContain('Starting again');
    await Promise.resolve();
    expect(rig.open()).toEqual([]);

    // With nothing open, nothing is said to come back.
    expect((await rig.type('stand-up')).text).not.toContain('logged');
    rig.at(10, 30);
    expect((await rig.type('stop')).text).not.toContain('Starting again');
  });

  it('EndDay_Confirmed_StopsAll_NeverShutsDown', async () => {
    rig.settings.setSetting('shutdown_at_end_of_day', true);
    twoRun();
    rig.at(9, 30);
    await rig.type('interrupt', 'Call with Marc');
    rig.at(9, 40);
    const told = rig.told(IPCChannel.ON_WORKLOGS_UPDATED);

    expect(await rig.type('end-day', '--confirmed')).toEqual(ok([
      'The day is ended: MG-13 20m, MG-12 30m, logged.',
      'The interruption "Call with Marc" ended after 10m.',
      '1 interruption waits to be placed.',
      'The user can undo it in SprintTicker for ten seconds; after that it is sent.',
      'The computer stays on.'
    ].join(' ')));
    expect(rig.entries()).toEqual([['MG-12', '09:00', 30, expect.any(String)], ['MG-13', '09:10', 20, expect.any(String)]]);
    expect([rig.open(), waiting()]).toEqual([[], ['Call with Marc']]);
    expect(rig.told(IPCChannel.ON_WORKLOGS_UPDATED)).toBeGreaterThan(told);

    await rig.type('undo');
    expect(rig.entries()).toEqual([]);
    expect(rig.open()).toHaveLength(2);

    await rig.type('end-day', '--confirmed');
    expect(await rig.atProvider()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(rig.system.scheduleShutdown).not.toHaveBeenCalled();
    expect(rig.system.saveOpenEditors).not.toHaveBeenCalled();
  });

  it('EndDay_WithoutConfirmed_ListsWhatItStops', async () => {
    twoRun();
    await rig.type('interrupt', 'Call with Marc');
    rig.at(9, 20);
    await rig.type('stop');
    rig.at(9, 30);
    await rig.type('pause', '--task', 'MG-12');

    const asked = await rig.type('end-day');
    expect(asked.code).toBe(1);
    expect(asked.text).toMatch(/^Ending the day stops and logs every open task:\n- MG-13 Fix the glow: 10m\n- MG-12 Export the week, paused: 20m\n/);
    expect(asked.text).toMatch(/\n1 interruption waits to be placed:\n- 2026-10-14 09:10-09:20 10m Call with Marc .*\[code [0-9a-f]{6}\]\n/);
    expect(asked.text).toMatch(/\nAsk the user, then call again with confirmed\.$/);
    expect(rig.open()).toEqual(['MG-13 TRACKING', 'MG-12 PAUSED']);
    expect(rig.entries()).toEqual([]);
  });

  it('SendAgain_RetriesFailed_NotRefused', async () => {
    const logged = (taskId: string, hour: number) => {
      rig.at(hour);
      rig.engine.startTask(taskId);
      rig.at(hour, 30);
      rig.engine.stopSession('As planned');
    };
    const send = rig.remote.provider.logTime;
    const works = send.getMockImplementation()!;
    /** Every attempt the queue makes before it gives up, each past the last one's wait. */
    const giveUp = async () => {
      for (let pass = 0; pass <= MAX_SYNC_ATTEMPTS; pass++) {
        vi.setSystemTime(Date.now() + 60 * 60 * 1000);
        await rig.engine.getSyncWorker().processPendingQueue();
      }
    };
    logged('A', 9);
    send.mockRejectedValue(new ProviderRequestError('jira', 'protocol', 'No such issue', { status: 400 }));
    await rig.atProvider();
    logged('B', 11);
    logged('C', 12);
    send.mockRejectedValue(new ProviderRequestError('jira', 'auth', 'Expired', { status: 401 }));
    rig.undo.commitPending();
    await giveUp();
    expect(rig.remote.entries.size).toBe(0);
    send.mockImplementation(works);

    expect(await rig.type('send-again')).toEqual(ok(
      '2 entries that failed are being sent to Jira again: day says later whether they arrived. '
      + 'Jira refused 1 entry for good, so it is not sent again: move it to another task.'
    ));
    await vi.advanceTimersByTimeAsync(1000);
    expect([...rig.remote.entries.values()].map(entry => entry.taskId).sort()).toEqual(['B', 'C']);
  });

  it('BackAndSendAgain_NothingToDo_SaySo', async () => {
    rig.engine.startTask('A');
    rig.at(9, 20);
    // The mode and the entries: the bar's preview is drawn when it likes.
    const told = () => [IPCChannel.ON_USER_MODE_UPDATED, IPCChannel.ON_WORKLOGS_UPDATED].map(rig.told);
    const before = told();
    expect(await rig.type('back')).toEqual(ok(
      'The user is at work already, so nothing changed. MG-12 Export the week is running: 20m so far since 09:00.'
    ));
    expect(await rig.type('send-again')).toEqual(ok('No entry failed, so there is nothing to send again.'));
    expect([mode(), ...rig.open()]).toEqual(['WORK', 'MG-12 TRACKING']);
    expect(told()).toEqual(before);

    await rig.type('away');
    expect(await rig.type('away')).toEqual(ok(expect.stringMatching(/^The user is away already, so nothing changed\./)));
    await rig.type('lunch');
    expect(await rig.type('lunch')).toEqual(ok(expect.stringMatching(/^It is lunch already, so nothing changed\./)));
  });
});
