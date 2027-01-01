import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPCChannel } from '../src/shared/ipc-channels';
import { END_THE_INTERRUPTION_FIRST } from '../src/shared/interruption';
import { AgentRig, agentRig, ok, refused } from './support/agent-rig';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn(), emit: vi.fn() },
  BrowserWindow: vi.fn(),
  app: { isPackaged: false },
  shell: { openExternal: vi.fn(async () => undefined) },
  powerMonitor: { on: vi.fn() }
}));

describe('The timer from the command line: undo, discard, main, own work', () => {
  let rig: AgentRig;
  beforeEach(async () => { rig = await agentRig(); });
  afterEach(() => { rig.dispose(); });

  /** MG-12 from 9:00 and MG-13, the main task, from 9:10; it is 9:30. */
  const twoRun = () => {
    rig.at(9);
    rig.engine.startTask('A');
    rig.at(9, 10);
    rig.alongside('B');
    rig.at(9, 30);
  };

  it('Undo_WithinTenSeconds_TakesBackTheLastAction', async () => {
    rig.engine.startTask('A');
    rig.at(9, 30);
    await rig.type('stop');
    expect(rig.entries()).toHaveLength(1);
    const told = rig.told(IPCChannel.ON_WORKLOGS_UPDATED);

    vi.setSystemTime(Date.now() + 9000);
    expect(await rig.type('undo')).toEqual(ok(
      'Taken back: Stopped MG-12 · 30m. MG-12 Export the week is running: 30m so far since 09:00.'
    ));

    expect(rig.entries()).toEqual([]);
    expect(rig.open()).toEqual(['MG-12 TRACKING']);
    // The window's lists follow, as after its own Undo.
    expect(rig.told(IPCChannel.ON_WORKLOGS_UPDATED)).toBeGreaterThan(told);
    expect(await rig.atProvider()).toEqual([]);

    // One made in the window is the last action too, and is named.
    await rig.click(IPCChannel.DISCARD_SESSION);
    expect((await rig.type('undo')).text).toMatch(/^Taken back: Discarded MG-12 · 30m\./);
  });

  it('Undo_TooLateOrTwice_ChangesNothing', async () => {
    const nothing = refused(expect.stringMatching(/^There is nothing to take back: an action can be undone for ten seconds, once\./));
    expect(await rig.type('undo')).toEqual(nothing);

    rig.engine.startTask('A');
    rig.at(9, 30);
    await rig.type('stop');
    await rig.type('undo');
    expect(await rig.type('undo')).toEqual(nothing);
    expect(rig.open()).toEqual(['MG-12 TRACKING']);

    await rig.type('stop');
    vi.setSystemTime(Date.now() + 10_000);
    expect(await rig.type('undo')).toEqual(nothing);
    expect(rig.entries()).toEqual([['MG-12', '09:00', 30, expect.any(String)]]);
  });

  it('Discard_WithoutConfirmed_ChangesNothing', async () => {
    rig.engine.startTask('A');
    rig.at(9, 30);

    expect(await rig.type('discard')).toEqual(refused(
      'Discarding MG-12 Export the week loses 30m: it is logged nowhere. Ask the user, then call again with confirmed.'
    ));
    expect(rig.open()).toEqual(['MG-12 TRACKING']);

    // Only a plain yes counts: never a word that reads like one.
    for (const confirmed of ['true', 'yes'] as never[]) {
      expect(() => rig.agent.run('discard', { confirmed })).toThrow(/"confirmed" is true or false/);
    }
    expect(rig.open()).toEqual(['MG-12 TRACKING']);
  });

  it('Discard_Confirmed_LogsNothing_Undoable', async () => {
    rig.engine.startTask('A');
    rig.at(9, 30);

    expect(await rig.type('discard', '--confirmed')).toEqual(ok(
      'Discarded MG-12 Export the week: 30m, logged nowhere. The user can undo it in SprintTicker for ten seconds. Nothing is being timed.'
    ));
    expect(rig.open()).toEqual([]);
    expect(rig.entries()).toEqual([]);

    await rig.type('undo');
    expect(rig.open()).toEqual(['MG-12 TRACKING']);

    await rig.type('discard', '--confirmed');
    expect(await rig.atProvider()).toEqual([]);
  });

  it('Discard_SeveralOpen_NoName_AsksWhich', async () => {
    twoRun();
    expect(await rig.type('discard', '--confirmed')).toEqual(refused(expect.stringContaining('say which one, with --task <key>.')));
    expect(rig.open()).toEqual(['MG-13 TRACKING', 'MG-12 TRACKING']);

    expect((await rig.type('discard', '--task', 'MG-12', '--confirmed')).text).toMatch(/^Discarded MG-12 Export the week: 30m,/);
    expect(rig.open()).toEqual(['MG-13 TRACKING']);

    // An interruption: the one that runs. What it held goes on.
    rig.engine.startInterruption();
    rig.at(9, 40);
    expect((await rig.type('discard')).text).toMatch(/^Discarding the interruption "[^"]+" loses 10m/);
    expect(await rig.type('discard', '--confirmed')).toEqual(ok(expect.stringMatching(/^Discarded the interruption "[^"]+": 10m,/)));
    expect(rig.engine.getInterruptionsToPlace()).toEqual([]);
    expect(rig.open()).toEqual(['MG-13 TRACKING']);

    // One that waits to be placed is never what a plain discard means.
    rig.engine.startInterruption();
    rig.at(9, 50);
    await rig.type('stop');
    rig.engine.stopSession();
    expect(await rig.type('discard', '--confirmed')).toEqual(refused('Nothing is being timed.'));
    expect(rig.engine.getInterruptionsToPlace()).toHaveLength(1);
  });

  it('Main_ByKey_StopsNothing', async () => {
    twoRun();
    expect(await rig.type('main', 'MG-12')).toEqual(ok(
      'MG-12 Export the week is the main task. 2 tasks are open, 2 running:\n'
      + '- MG-12 Export the week (main task) is running: 30m so far since 09:00.\n'
      + '- MG-13 Fix the glow is running: 20m so far since 09:10.'
    ));
    expect(rig.entries()).toEqual([]);

    // A paused one stays paused.
    rig.engine.pauseSession('user', rig.sessionOf('B').sessionId);
    await rig.type('main', 'mg-13');
    expect(rig.open()).toEqual(['MG-13 PAUSED', 'MG-12 TRACKING']);

    expect(await rig.type('main', 'MG-14')).toEqual(refused(expect.stringMatching(/^MG-14 is not being timed, so nothing changed\./)));
    expect(rig.open()).toEqual(['MG-13 PAUSED', 'MG-12 TRACKING']);
  });

  it('StartOwn_WithProjectAndNote_StaysHere', async () => {
    rig.engine.startTask('A');
    rig.at(9, 30);

    expect(await rig.type('start-own', 'Backup', 'files', '--project', 'Dash', '--note', 'before v2')).toEqual(ok(
      'Stopped MG-12 Export the week after 30m, logged. DASH-1 Backup files is running: 0s so far since 09:30.'
    ));
    rig.at(10);
    expect((await rig.type('stop')).text).toBe(
      'Stopped DASH-1 Backup files: 30m logged. The user can undo it in SprintTicker for ten seconds. It stays in SprintTicker.'
    );
    expect(rig.entries()).toEqual([
      ['MG-12', '09:00', 30, expect.any(String)],
      ['DASH-1', '09:30', 30, 'before v2']
    ]);
    // MG-12's time alone is the provider's.
    expect(await rig.atProvider()).toEqual([['A', 30, expect.any(String)]]);

    // The same name in the same project is the same task; being timed, nothing changes.
    await rig.type('start-own', 'backup files', '--project', 'dash');
    rig.at(10, 30);
    expect((await rig.type('start-own', 'Backup files', '--project', 'Dash')).text).toMatch(/^DASH-1 Backup files is already being timed\./);
    expect(rig.entries()).toHaveLength(2);

    // Without a project, it is the user's own work.
    expect((await rig.type('start-own', 'Tidy the desk')).text).toMatch(/It is own work, kept in SprintTicker\.$/);
    expect(await rig.type('start-own', 'x'.repeat(201))).toEqual(refused(expect.stringContaining('200 characters')));
    expect(rig.open()).toEqual([expect.stringMatching(/ TRACKING$/)]);
  });

  it('MainAndStartOwn_DuringAnInterruption_Refused', async () => {
    twoRun();
    rig.engine.startInterruption();
    const before = [rig.engine.getCurrentSession()!.sessionId, rig.open()];

    expect(await rig.type('main', 'MG-12')).toEqual(refused(END_THE_INTERRUPTION_FIRST));
    expect(await rig.type('start-own', 'Backup files')).toEqual(refused(END_THE_INTERRUPTION_FIRST));

    expect([rig.engine.getCurrentSession()!.sessionId, rig.open()]).toEqual(before);
    expect(rig.tasks.getOwnListed()).toEqual([]);
  });
});
