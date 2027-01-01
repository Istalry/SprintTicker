import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPCChannel } from '../src/shared/ipc-channels';
import { alreadyCounts } from '../src/shared/interruption';
import { closedWeekWarning } from '../src/shared/closed-week';
import { AgentRig, agentRig, DAY, ok, refused } from './support/agent-rig';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn(), emit: vi.fn() },
  BrowserWindow: vi.fn(),
  app: { isPackaged: false },
  shell: { openExternal: vi.fn(async () => undefined) },
  powerMonitor: { on: vi.fn() }
}));

describe('Interruptions from the command line', () => {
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
  /** An interruption of `minutes` from `hour`, ended and named, that waits to be placed. */
  const waited = (name: string, hour: number, minutes: number, date?: number) => {
    rig.at(hour, 0, date);
    const id = rig.engine.startInterruption().sessionId;
    rig.engine.renameInterruption(id, name);
    rig.at(hour, minutes, date);
    rig.engine.stopSession();
    return id;
  };
  const waiting = () => rig.engine.getInterruptionsToPlace().map(item => item.title);
  /** The code `to-place` shows for the interruption of that name. */
  const codeOf = async (name: string) => {
    const line = (await rig.type('to-place')).text.split('\n').find(said => said.includes(name))!;
    return /\[code (\S+)\]$/.exec(line)![1];
  };

  it('Interrupt_WithAName_PausesEveryTask', async () => {
    twoRun();
    expect(await rig.type('interrupt', 'Call', 'with', 'Marc')).toEqual(ok(
      'An interruption, "Call with Marc", is running: 0s so far since 09:30. 2 tasks are open, none running:\n'
      + '- MG-13 Fix the glow (main task) is paused: 20m so far since 09:10.\n'
      + '- MG-12 Export the week is paused: 30m so far since 09:00.\n'
      + 'To let one of them run through it, use keeps.'
    ));
    expect(rig.open()).toEqual(['MG-13 PAUSED', 'MG-12 PAUSED']);

    // Its end takes them up again, as a click's does.
    rig.at(9, 45);
    await rig.type('stop');
    expect(rig.open()).toEqual(['MG-13 TRACKING', 'MG-12 TRACKING']);
    expect(waiting()).toEqual(['Call with Marc']);

    // A name the app refuses starts nothing: no nameless interruption runs on.
    expect(await rig.type('interrupt', 'x'.repeat(500))).toEqual(refused(expect.stringMatching(/^A name is at most \d+ characters\.$/)));
    expect(rig.engine.isInterrupted()).toBe(false);

    // Without a name, the app gives it one; with nothing running, it runs all the same.
    await rig.type('discard', '--task', 'MG-12', '--confirmed');
    await rig.type('discard', '--task', 'MG-13', '--confirmed');
    expect(await rig.type('interrupt')).toEqual(ok('An interruption, "Interruption 09:45", is running: 0s so far since 09:45.'));
  });

  it('Interrupt_Twice_StartsNoSecond', async () => {
    rig.engine.startTask('A');
    await rig.type('interrupt', 'Call with Marc');
    const first = rig.engine.getCurrentSession()!.sessionId;
    rig.at(9, 20);

    expect(await rig.type('interrupt', 'Another call')).toEqual(refused(
      'An interruption runs already, so nothing changed: stop it first. An interruption, "Call with Marc", is running: 20m so far since 09:00. It holds MG-12 Export the week, paused.'
    ));
    expect(rig.engine.getCurrentSession()).toMatchObject({ sessionId: first, taskTitle: 'Call with Marc' });
    expect(waiting()).toEqual([]);
  });

  it('KeepsAndWaits_ByKey_ChangeOneTask', async () => {
    rig.at(9);
    rig.engine.startTask('C');
    rig.engine.pauseSession();
    rig.alongside('A');
    rig.at(9, 10);
    rig.alongside('B');
    rig.at(9, 30);
    await rig.type('interrupt', 'Call with Marc');
    rig.at(9, 40);

    expect((await rig.type('keeps', 'MG-12')).text).toMatch(/^MG-12 Export the week runs through the interruption, from its beginning\./);
    expect(rig.open()).toEqual(['MG-13 PAUSED', 'MG-12 TRACKING', 'MG-14 PAUSED']);
    expect(rig.sessionOf('A').elapsedSeconds / 60).toBe(40);

    expect((await rig.type('waits', 'MG-12')).text).toMatch(/^MG-12 Export the week waits for the interruption to end\./);
    expect(rig.open()).toEqual(['MG-13 PAUSED', 'MG-12 PAUSED', 'MG-14 PAUSED']);

    // Paused by the user before the call: no word about the call resumes it.
    expect(await rig.type('keeps', 'MG-14')).toEqual(refused(
      'MG-14 was paused before the interruption, which does not hold it: it stays paused.'
    ));
    expect(await rig.type('waits', 'MG-13')).toEqual(refused('MG-13 is paused already.'));
    expect(rig.open()).toEqual(['MG-13 PAUSED', 'MG-12 PAUSED', 'MG-14 PAUSED']);

    rig.at(9, 50);
    await rig.type('stop');
    expect(rig.open()).toEqual(['MG-13 TRACKING', 'MG-12 TRACKING', 'MG-14 PAUSED']);
    expect(await rig.type('keeps', 'MG-12')).toEqual(refused('No interruption is running, so no task waits for one.'));
  });

  it('Name_RunningOrWaiting_Renames', async () => {
    rig.engine.startTask('A');
    await rig.type('interrupt');
    expect((await rig.type('name', 'Call', 'with', 'Marc')).text).toMatch(/^The interruption is now "Call with Marc"\./);
    expect(rig.engine.getCurrentSession()!.taskTitle).toBe('Call with Marc');
    rig.at(9, 20);
    await rig.type('stop');

    // The only one that waits needs no code, and the window's list follows.
    const told = rig.told(IPCChannel.ON_INTERRUPTIONS_UPDATED);
    await rig.type('name', 'Call with Ana');
    expect(waiting()).toEqual(['Call with Ana']);
    expect(rig.told(IPCChannel.ON_INTERRUPTIONS_UPDATED)).toBeGreaterThan(told);

    // While another runs, a name without a code is the running one's.
    await rig.type('interrupt');
    await rig.type('name', 'Door');
    expect(waiting()).toEqual(['Call with Ana']);
    await rig.type('name', 'Call with Marc again', '--interruption', await codeOf('Call with Ana'));
    expect(waiting()).toEqual(['Call with Marc again']);
    expect(rig.engine.getCurrentSession()!.taskTitle).toBe('Door');
  });

  it('PlaceKeepOffDiscard_DoWhatTheWindowDoes', async () => {
    waited('Call with Marc', 9, 20);
    expect(await rig.type('place', 'MG-12')).toEqual(ok(
      '"Call with Marc" is placed on MG-12 Export the week: 20m, from 2026-10-14 09:00. The user can undo it in SprintTicker for ten seconds; after that it is sent.'
    ));
    expect(rig.entries()).toEqual([['MG-12', '09:00', 20, 'Call with Marc']]);
    await rig.type('undo');
    expect([rig.entries(), waiting()]).toEqual([[], ['Call with Marc']]);
    await rig.type('place', 'MG-12');
    expect(await rig.atProvider()).toEqual([['A', 20, 'Call with Marc']]);

    waited('Door', 10, 5);
    expect(await rig.type('keep-off')).toEqual(ok(
      '"Door" is kept in SprintTicker: 5m, never sent to Jira. This cannot be undone.'
    ));
    expect(waiting()).toEqual([]);
    // Kept, as work of the user's own: neither lost nor sent.
    expect(rig.entries()).toContainEqual([expect.stringMatching(/^MISC-/), '10:00', 5, 'Door']);
    expect(await rig.atProvider()).toHaveLength(1);

    // On work of the user's own it is never sent, and never said to be.
    waited('Tidy', 10, 40);
    const own = rig.engine.createOwnTask('Desk');
    expect((await rig.type('place', own.id)).text)
      .toMatch(/The user can undo it in SprintTicker for ten seconds\. It stays in SprintTicker\.$/);

    waited('Wrong call', 11, 10);
    const code = await codeOf('Wrong call');
    expect(await rig.type('discard', '--interruption', code)).toEqual(refused(
      'Discarding the interruption "Wrong call" loses 10m: it is logged nowhere. Ask the user, then call again with confirmed.'
    ));
    expect(waiting()).toEqual(['Wrong call']);
    expect((await rig.type('discard', '--interruption', code, '--confirmed')).text).toMatch(/^Discarded the interruption "Wrong call": 10m, logged nowhere\./);
    expect(waiting()).toEqual([]);
    await rig.type('undo');
    expect(waiting()).toEqual(['Wrong call']);
  });

  it('Place_SeveralWaiting_NoCode_ListsThem', async () => {
    waited('Call with Marc', 9, 20);
    waited('Door', 10, 5);
    const [marc, door] = [await codeOf('Call with Marc'), await codeOf('Door')];
    expect(marc).not.toBe(door);

    for (const command of [['place', 'MG-12'], ['keep-off'], ['name', 'Ana']]) {
      const { code, text } = await rig.type(...command);
      expect(code).toBe(1);
      expect(text).toMatch(/^2 interruptions wait, so nothing changed: say which one, with --interruption <code>\./);
      expect(text).toContain(`[code ${marc}]`);
      expect(text).toContain(`[code ${door}]`);
    }
    expect(waiting()).toHaveLength(2);

    await rig.type('place', 'MG-12', '--interruption', door);
    expect(rig.entries()).toEqual([['MG-12', '10:00', 5, 'Door']]);

    // One waits, but another runs: "this call" may mean either.
    rig.at(10, 30);
    await rig.type('interrupt', 'Mail');
    expect(await rig.type('place', 'MG-12')).toEqual(refused(expect.stringContaining('say which one, with --interruption <code>.')));
    expect(await rig.type('keep-off')).toEqual(refused(expect.stringContaining(`[code ${marc}]`)));
    expect(waiting()).toEqual(['Call with Marc']);

    for (const wrong of ['nope', door]) {
      expect(await rig.type('place', 'MG-12', '--interruption', wrong)).toEqual(refused(
        expect.stringMatching(new RegExp(`^No interruption waits under the code ${wrong}, so nothing changed\\.`))
      ));
    }
    expect(waiting()).toEqual(['Call with Marc']);
  });

  it('Place_OnATaskKeptRunning_Refused', async () => {
    twoRun();
    await rig.type('interrupt', 'Call with Marc');
    await rig.type('keeps', 'MG-12');
    rig.at(9, 50);
    await rig.type('stop');

    expect(await rig.type('place', 'MG-12')).toEqual(refused(alreadyCounts('MG-12')));
    expect(waiting()).toEqual(['Call with Marc']);
    expect(rig.entries()).toEqual([]);

    expect((await rig.type('place', 'MG-13')).code).toBe(0);
    expect(rig.entries()).toEqual([['MG-13', '09:30', 20, 'Call with Marc']]);
  });

  it('Place_InAClosedWeek_AsksFirst', async () => {
    // Friday the 9th; its week closed since.
    waited('Call with Marc', 9, 20, 9);
    rig.settings.setSetting('last_week_closed', '2026-10-05');
    rig.at(9);

    expect(await rig.type('place', 'MG-12')).toEqual(refused(
      `${closedWeekWarning('Jira')} Ask the user, then call again with confirmed.`
    ));
    expect(waiting()).toEqual(['Call with Marc']);

    expect((await rig.type('place', 'MG-12', '--confirmed')).code).toBe(0);
    expect(rig.entries('2026-10-09')).toEqual([['MG-12', '09:00', 20, 'Call with Marc']]);

    // This week is open: nothing to ask.
    waited('Door', 10, 5);
    expect((await rig.type('place', 'MG-12')).code).toBe(0);
    expect(rig.entries(DAY)).toHaveLength(1);
  });
});
