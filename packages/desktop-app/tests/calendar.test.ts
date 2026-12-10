import { describe, it, expect } from 'vitest';
import {
  calendarHours,
  changesNothing,
  daysApart,
  draggedEntry,
  movedEntry,
  nudgedEntry,
  onAnotherDay,
  overlapFixes,
  placeDay,
  resizedEntry,
  snapMinutes
} from '../src/shared/calendar';
import { overlapOf } from '../src/shared/overlap';

/** Local time on 2026-11-24 as an ISO string. */
const at = (h: number, m = 0) => new Date(2026, 10, 24, h, m).toISOString();
const entry = (id: string, h: number, m: number, minutes: number, comment = '') =>
  ({ id, startedAtUtc: at(h, m), durationSeconds: minutes * 60, comment });

/** History's calendar (LOCAL-WORK-AND-CALENDAR.md §5): what each gesture writes. */
describe('calendar', () => {
  it('SnapMinutes_ToTheNearestFive_OrTheStepGiven', () => {
    expect([snapMinutes(2), snapMinutes(3), snapMinutes(-22), snapMinutes(52)]).toEqual([0, 5, -20, 50]);
    expect([snapMinutes(7, 15), snapMinutes(8, 15), snapMinutes(6.6, 1)]).toEqual([0, 15, 7]);
    expect(() => snapMinutes(5, 0)).toThrow();
  });

  it('CalendarHours_TheWorkingHours_WidenedToEveryEntry', () => {
    expect(calendarHours([], null)).toEqual({ start: 8, end: 19 });
    expect(calendarHours([], { start: 9, end: 18 })).toEqual({ start: 9, end: 18 });
    const early = { startMs: Date.parse(at(6, 30)), endMs: Date.parse(at(7, 0)) };
    const late = { startMs: Date.parse(at(19, 0)), endMs: Date.parse(at(20, 10)) };
    expect(calendarHours([early, late], { start: 9, end: 18 })).toEqual({ start: 6, end: 21 });
  });

  it('PlaceDay_OverlappingEntriesShareTheWidth_TheRestTakeItAll', () => {
    const a = entry('a', 9, 0, 60);
    const b = entry('b', 9, 30, 60);
    const c = entry('c', 10, 0, 30);
    const d = entry('d', 14, 0, 30);

    const placed = Object.fromEntries(placeDay([d, c, b, a]).map(p => [p.entry.id, [p.column, p.columns]]));

    expect(placed).toEqual({ a: [0, 2], b: [1, 2], c: [0, 2], d: [0, 1] });
  });

  it('PlaceDay_AShortEntry_TakesTheRoomItIsDrawnIn', () => {
    // 2.0.2: a 32 s block drawn as tall as 17 minutes shared a column with
    // the entry 8 s after it, and covered it.
    const short = { id: 'short', startedAtUtc: at(14, 6), durationSeconds: 32 };
    const next = { id: 'next', startedAtUtc: new Date(Date.parse(at(14, 6)) + 40_000).toISOString(), durationSeconds: 13 * 60 };

    const side = (minSeconds?: number) => placeDay([short, next], minSeconds).map(p => [p.entry.id, p.column, p.columns]);

    expect(side()).toEqual([['short', 0, 1], ['next', 0, 1]]);
    expect(side(17.5 * 60)).toEqual([['short', 0, 2], ['next', 1, 2]]);
    expect(() => placeDay([short], -1)).toThrow();
  });

  it('MovedEntry_StartOnTheClocksFive_KeepsLengthAndNote_AcrossDays', () => {
    const moved = movedEntry(entry('a', 9, 0, 50, 'Hammer'), 67, 1);

    expect(moved).toEqual({ startedAtUtc: new Date(2026, 10, 25, 10, 5).toISOString(), durationSeconds: 3000, comment: 'Hammer' });
  });

  it('MovedEntry_AnOddStart_LandsOnTheClock_NotOnTheShift', () => {
    // 10:03:27 dragged 20 minutes: 10:23:27 lands on 10:25, which the
    // label and the grid both show, never on 10:23:27.
    const odd = { startedAtUtc: new Date(2026, 10, 24, 10, 3, 27).toISOString(), durationSeconds: 1800, comment: '' };

    expect(movedEntry(odd, 20, 0).startedAtUtc).toBe(at(10, 25));
    expect(movedEntry(odd, 20, 0, 1).startedAtUtc).toBe(at(10, 23));
  });

  it('ResizedEntry_TheTopMovesTheStart_TheBottomTheEnd_NeverUnderOneStep', () => {
    const a = entry('a', 9, 0, 60);

    expect(resizedEntry(a, 'start', -30)).toMatchObject({ startedAtUtc: at(8, 30), durationSeconds: 90 * 60 });
    expect(resizedEntry(a, 'end', 20)).toMatchObject({ startedAtUtc: at(9, 0), durationSeconds: 80 * 60 });
    expect(resizedEntry(a, 'end', 7)).toMatchObject({ durationSeconds: 65 * 60 });
    expect(resizedEntry(a, 'start', 120)).toMatchObject({ startedAtUtc: at(9, 55), durationSeconds: 5 * 60 });
    expect(resizedEntry(a, 'end', -120)).toMatchObject({ durationSeconds: 5 * 60 });
  });

  it('ResizedEntry_WithAlt_OnTheMinute_DownToOne', () => {
    const a = entry('a', 9, 0, 60);

    expect(resizedEntry(a, 'end', 7, 1)).toMatchObject({ durationSeconds: 67 * 60 });
    expect(resizedEntry(a, 'end', -120, 1)).toMatchObject({ durationSeconds: 60 });
  });

  it('ResizedEntry_TheEdgeLeftAlone_StaysToTheSecond', () => {
    const odd = { startedAtUtc: new Date(2026, 10, 24, 10, 3, 27).toISOString(), durationSeconds: 3600, comment: '' };

    // The end, 11:03:27, stays; the start lands on 10:00.
    expect(resizedEntry(odd, 'start', -3)).toEqual({ startedAtUtc: at(10, 0), durationSeconds: 3600 + 207, comment: '' });
  });

  it('DraggedEntry_AMoveOrAnEdge', () => {
    const a = entry('a', 9, 0, 60);

    expect(draggedEntry(a, 'move', 30, 1)).toEqual(movedEntry(a, 30, 1));
    expect(draggedEntry(a, 'end', 30)).toEqual(resizedEntry(a, 'end', 30));
  });

  it('NudgedEntry_TheNextFiveOnTheClock_ThatWay', () => {
    const odd = { startedAtUtc: new Date(2026, 10, 24, 10, 3, 27).toISOString(), durationSeconds: 3600, comment: 'x' };

    expect(nudgedEntry(odd, 'move', 1)).toEqual({ startedAtUtc: at(10, 5), durationSeconds: 3600, comment: 'x' });
    expect(nudgedEntry(odd, 'move', -1).startedAtUtc).toBe(at(10, 0));
    expect(nudgedEntry(entry('a', 9, 0, 60), 'move', -1).startedAtUtc).toBe(at(8, 55));
    expect(nudgedEntry(entry('a', 9, 0, 60), 'end', 1)).toMatchObject({ startedAtUtc: at(9, 0), durationSeconds: 65 * 60 });
    expect(nudgedEntry(entry('a', 9, 0, 60), 'start', 1)).toMatchObject({ startedAtUtc: at(9, 5), durationSeconds: 55 * 60 });
    // Never under one step.
    expect(nudgedEntry(entry('a', 9, 0, 5), 'end', -1)).toMatchObject({ durationSeconds: 5 * 60 });
  });

  it('OnAnotherDay_TheSameHour_DaysApartCountsTheColumns', () => {
    const moved = onAnotherDay(entry('a', 9, 0, 60), 2);

    expect(moved.startedAtUtc).toBe(new Date(2026, 10, 26, 9, 0).toISOString());
    expect(daysApart(at(9, 0), moved.startedAtUtc)).toBe(2);
    expect(daysApart(moved.startedAtUtc, at(23, 0))).toBe(-2);
  });

  it('ChangesNothing_TheSameStartLengthAndNote', () => {
    const a = entry('a', 9, 0, 60, 'n');

    expect(changesNothing(a, movedEntry(a, 1, 0))).toBe(true);
    expect(changesNothing(a, movedEntry(a, 4, 0))).toBe(false);
  });

  it('OverlapFixes_EndTheFirst_OrStartTheSecond_KeepingItsEnd', () => {
    const first = entry('a', 9, 0, 60, 'one');
    const second = entry('b', 9, 45, 45, 'two');

    expect(overlapFixes(overlapOf(first, second)!)).toEqual({
      endFirst: { startedAtUtc: at(9, 0), durationSeconds: 45 * 60, comment: 'one' },
      startSecond: { startedAtUtc: at(10, 0), durationSeconds: 30 * 60, comment: 'two' }
    });
  });

  it('OverlapFixes_ASecondInsideTheFirst_CannotStartAfterIt', () => {
    const fixes = overlapFixes(overlapOf(entry('a', 9, 0, 120), entry('b', 9, 30, 30))!);

    expect(fixes.endFirst?.durationSeconds).toBe(30 * 60);
    expect(fixes.startSecond).toBeNull();
  });
});
