import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPCChannel } from '../src/shared/ipc-channels';
import { closedWeekWarning } from '../src/shared/closed-week';
import { AgentRig, agentRig, DAY, ok, refused } from './support/agent-rig';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn(), emit: vi.fn() },
  BrowserWindow: vi.fn(),
  app: { isPackaged: false },
  shell: { openExternal: vi.fn(async () => undefined) },
  powerMonitor: { on: vi.fn() }
}));

describe('Time added and corrected from the command line', () => {
  let rig: AgentRig;
  beforeEach(async () => { rig = await agentRig(); });
  afterEach(() => { rig.dispose(); });

  /** An entry of `taskId` from `hour`, timed and stopped with its note. */
  const logged = (taskId: string, hour: number, minutes: number, note = 'As planned', date?: number) => {
    rig.at(hour, 0, date);
    rig.engine.startTask(taskId);
    rig.at(hour, minutes, date);
    rig.engine.stopSession(note);
  };
  /** The code `day --codes` shows beside the entry that begins at `clock`. */
  const codeAt = async (clock: string, day = DAY) => {
    const line = (await rig.type('day', day, '--codes')).text.split('\n').find(said => said.startsWith(`- ${clock}-`))!;
    return /\[code (\S+)\]$/.exec(line)![1];
  };

  it('Day_WithCodes_NamesEachEntry', async () => {
    logged('A', 9, 30);
    logged('B', 10, 45);
    rig.at(12);

    const plain = await rig.type('day');
    expect(plain.text).not.toContain('code');
    expect((await rig.type('day', '--json')).text).not.toContain('"code"');

    const coded = (await rig.type('day', '--codes')).text;
    const codes = [...coded.matchAll(/ \[code ([0-9a-f]{6})\]$/gm)].map(match => match[1]);
    expect(new Set(codes).size).toBe(2);
    // The codes apart, it is the same answer.
    expect(coded.replace(/ \[code [0-9a-f]{6}\]$/gm, '')).toBe(plain.text);

    // The code names that entry, whatever its place in the list becomes.
    logged('C', 8, 20);
    rig.at(12);
    expect(await codeAt('10:00')).toBe(codes[1]);
  });

  it('AddTime_FromTo_LogsIt_Undoable', async () => {
    rig.at(12);
    const told = rig.told(IPCChannel.ON_WORKLOGS_UPDATED);
    expect(await rig.type('add-time', 'MG-12', '--from', '09:00', '--to', '10:15', '--note', 'Forgotten')).toEqual(ok(
      expect.stringMatching(/^Added 1h 15m on MG-12 Export the week, 2026-10-14 09:00-10:15 \[code [0-9a-f]{6}\]\. The user can undo it in SprintTicker for ten seconds; after that it is sent\.$/)
    ));
    expect(rig.entries()).toEqual([['MG-12', '09:00', 75, 'Forgotten']]);
    expect(rig.told(IPCChannel.ON_WORKLOGS_UPDATED)).toBeGreaterThan(told);

    await rig.type('undo');
    expect(rig.entries()).toEqual([]);
    expect(await rig.atProvider()).toEqual([]);

    await rig.type('add-time', 'MG-13', '--day', 'yesterday', '--from', '9:00', '--to', '9:30');
    expect(rig.entries('2026-10-13')).toEqual([['MG-13', '09:00', 30, expect.any(String)]]);
    expect(await rig.atProvider()).toEqual([['B', 30, expect.any(String)]]);

    // On work of the user's own, it stays here.
    await rig.type('start-own', 'Tidy the desk');
    await rig.type('discard', '--confirmed');
    rig.engine.createOwnTask('Backup files');
    const own = rig.tasks.getOwnListed().find(task => task.title === 'Backup files')!;
    expect((await rig.type('add-time', own.id, '--from', '08:00', '--to', '08:30')).text)
      .toMatch(/The user can undo it in SprintTicker for ten seconds\. It stays in SprintTicker\.$/);
    expect(await rig.atProvider()).toHaveLength(1);
  });

  it('Correct_OneField_KeepsTheOthers', async () => {
    logged('A', 9, 30);
    rig.at(12);
    const code = await codeAt('09:00');
    await rig.atProvider();

    expect(await rig.type('correct', code, '--to', '09:50')).toEqual(ok(
      'Corrected MG-12 Export the week: now 50m, 2026-10-14 09:00-09:50. The user can undo it in SprintTicker for ten seconds; after that it is sent.'
    ));
    expect(rig.entries()).toEqual([['MG-12', '09:00', 50, 'As planned']]);
    // The start alone moves: the end stays where the day shows it.
    await rig.type('correct', code, '--from', '09:20');
    expect(rig.entries()).toEqual([['MG-12', '09:20', 30, 'As planned']]);
    await rig.type('correct', code, '--note', 'Shorter');
    expect(rig.entries()).toEqual([['MG-12', '09:20', 30, 'Shorter']]);
    expect(await rig.atProvider()).toEqual([['A', 30, 'Shorter']]);
    expect(await rig.type('correct', code)).toEqual(refused('Say what changes: from, to or note. Nothing changed.'));

    // A provider that cannot correct an entry keeps its own: never said to be corrected.
    Object.assign(rig.remote.provider, { updateWorklog: undefined });
    expect((await rig.type('correct', code, '--note', 'Again')).text)
      .toMatch(/Jira keeps the entry as it was sent: it cannot be corrected from here\.$/);
    expect(await rig.atProvider()).toEqual([['A', 30, 'Shorter']]);
  });

  it('MoveAndSplit_ToAnotherTask_Undoable', async () => {
    logged('A', 9, 60);
    rig.at(12);
    const code = await codeAt('09:00');
    await rig.atProvider();

    expect((await rig.type('move', code, 'MG-14')).text).toMatch(/^Moved 1h 00m from MG-12 to MG-14 Write the notes, 2026-10-14 09:00-10:00\. /);
    expect(rig.entries()).toEqual([['MG-14', '09:00', 60, 'As planned']]);
    await rig.type('undo');
    expect(rig.entries()).toEqual([['MG-12', '09:00', 60, 'As planned']]);

    expect((await rig.type('split', code, '09:40', 'MG-14')).text)
      .toMatch(/^Split at 09:40: 40m stays on MG-12 Export the week, 20m goes to MG-14 Write the notes\. /);
    const split = [['MG-12', '09:00', 40, 'As planned'], ['MG-14', '09:40', 20, 'As planned']];
    expect(rig.entries()).toEqual(split);
    await rig.type('undo');
    expect(rig.entries()).toEqual([['MG-12', '09:00', 60, 'As planned']]);

    await rig.type('split', code, '09:40', 'MG-14');
    // Never the same minutes twice at the provider.
    expect(await rig.atProvider()).toEqual([['A', 40, 'As planned'], ['C', 20, 'As planned']]);
    await rig.type('move', code, 'MG-13');
    expect((await rig.atProvider()).sort()).toEqual([['B', 40, 'As planned'], ['C', 20, 'As planned']]);

    expect(await rig.type('split', code, '11:00', 'MG-14')).toEqual(refused('Split it between its start and its end.'));
    expect(await rig.type('move', code, 'MG-13')).toEqual(refused('The worklog is on that task already.'));
    expect(rig.entries()).toHaveLength(2);
  });

  it('Delete_AsksFirst_ThenUndoable', async () => {
    logged('A', 9, 30);
    const code = await codeAt('09:00');
    await rig.atProvider();

    expect(await rig.type('delete', code)).toEqual(refused(
      'Deleting this entry loses 30m: MG-12 Export the week, 2026-10-14 09:00-09:30, "As planned". Ask the user, then call again with confirmed.'
    ));
    expect(rig.entries()).toHaveLength(1);

    expect(await rig.type('delete', code, '--confirmed')).toEqual(ok(
      'Deleted 30m of MG-12 Export the week, 2026-10-14 09:00-09:30. The user can undo it in SprintTicker for ten seconds; after that it is deleted at Jira too.'
    ));
    await rig.type('undo');
    expect(rig.entries()).toHaveLength(1);
    expect(await rig.atProvider()).toHaveLength(1);

    await rig.type('delete', code, '--confirmed');
    expect(rig.entries()).toEqual([]);
    expect(await rig.atProvider()).toEqual([]);
  });

  it('Correct_UnknownCode_ChangesNothing', async () => {
    logged('A', 9, 30);
    const code = await codeAt('09:00');
    const unknown = (typed: string) => refused(`No entry has the code ${typed}, so nothing changed: day with codes shows them.`);

    for (const typed of ['1', '%', 'zzzzzz', '______']) {
      expect(await rig.type('correct', typed, '--note', 'x')).toEqual(unknown(typed));
      expect(await rig.type('delete', typed, '--confirmed')).toEqual(unknown(typed));
      expect(await rig.type('move', typed, 'MG-13')).toEqual(unknown(typed));
    }
    expect(rig.entries()).toEqual([['MG-12', '09:00', 30, 'As planned']]);

    await rig.type('delete', code, '--confirmed');
    expect(await rig.type('delete', code, '--confirmed')).toEqual(unknown(code));
    expect(await rig.type('split', code, '09:10', 'MG-13')).toEqual(unknown(code));
  });

  it('AddTime_BadTimes_RefusedWithTheReason', async () => {
    rig.at(12);
    const add = (from: string, to: string, day = 'today') => rig.type('add-time', 'MG-12', '--day', day, '--from', from, '--to', to);
    const notATime = (typed: string) => refused(`"${typed}" is not a time of that day: write it as 09:30.`);

    expect(await add('25:00', '26:00')).toEqual(notATime('25:00'));
    expect(await add('9', '10:00')).toEqual(notATime('9'));
    expect(await add('09:00', '10:75')).toEqual(notATime('10:75'));
    const backwards = refused('It ends before it starts. An entry ends on the day it starts: add the time after midnight as another.');
    expect(await add('10:00', '09:00')).toEqual(backwards);
    expect(await add('10:00', '10:00')).toEqual(backwards);
    expect(await add('23:00', '00:30', 'yesterday')).toEqual(backwards);
    expect(await add('11:30', '12:30')).toEqual(refused('The worklog cannot end in the future.'));
    expect(await add('09:00', '10:00', '2026-02-30')).toEqual(refused(expect.stringContaining('is not a day')));
    expect(rig.entries()).toEqual([]);

    // Midnight is the end of a day; only there.
    expect((await add('23:00', '24:00', 'yesterday')).code).toBe(0);
    expect(rig.entries('2026-10-13')).toEqual([['MG-12', '23:00', 60, expect.any(String)]]);
    expect(await add('24:00', '24:00', 'yesterday')).toEqual(notATime('24:00'));
  });

  it('Correct_InAClosedWeek_AsksFirst', async () => {
    logged('A', 9, 30, 'As planned', 9);
    rig.settings.setSetting('last_week_closed', '2026-10-05');
    rig.at(12);
    const code = await codeAt('09:00', '2026-10-09');
    const closed = refused(`${closedWeekWarning('Jira')} Ask the user, then call again with confirmed.`);

    expect(await rig.type('correct', code, '--note', 'x')).toEqual(closed);
    expect(await rig.type('move', code, 'MG-13')).toEqual(closed);
    expect(await rig.type('split', code, '09:10', 'MG-13')).toEqual(closed);
    expect(await rig.type('add-time', 'MG-13', '--day', '2026-10-09', '--from', '10:00', '--to', '11:00')).toEqual(closed);
    expect((await rig.type('delete', code)).text).toContain(closedWeekWarning('Jira'));
    expect(rig.entries('2026-10-09')).toEqual([['MG-12', '09:00', 30, 'As planned']]);
    expect((await rig.type('correct', code, '--note', 'x', '--confirmed')).code).toBe(0);
    expect(rig.entries('2026-10-09')).toEqual([['MG-12', '09:00', 30, 'x']]);

    // An overlap is asked about too, or the later entry would wait, unsent, with nobody told.
    logged('A', 9, 30);
    logged('B', 10, 30);
    rig.at(12);
    const overlap = refused(
      'It overlaps MG-12 09:00-09:30 by 15m: the later of the two waits, and is not sent to Jira until this is fixed. Ask the user, then call again with confirmed.'
    );
    expect(await rig.type('add-time', 'MG-14', '--from', '09:15', '--to', '09:45')).toEqual(overlap);
    const later = await codeAt('10:00');
    expect(await rig.type('correct', later, '--from', '09:15')).toEqual(overlap);
    expect(rig.entries()).toHaveLength(2);

    // The same command twice adds nothing twice without a word.
    await rig.type('add-time', 'MG-14', '--from', '11:00', '--to', '11:30');
    expect(await rig.type('add-time', 'MG-14', '--from', '11:00', '--to', '11:30')).toEqual(refused(expect.stringContaining('It overlaps MG-14 11:00-11:30 by 30m')));
    expect(rig.entries()).toHaveLength(3);

    expect((await rig.type('add-time', 'MG-14', '--from', '09:15', '--to', '09:45', '--confirmed')).text)
      .toMatch(/The later of the two entries waits until the overlap is fixed\.$/);
    // A change that does not make an overlap worse has nothing to ask.
    expect((await rig.type('correct', await codeAt('09:15'), '--note', 'Both')).code).toBe(0);
  });
});
