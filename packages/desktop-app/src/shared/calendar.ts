import { ArgumentException, ArgumentNullException } from './dtos';
import type { Overlap, TimedEntry } from './overlap';
import type { WorklogCorrectionDTO } from './worklog-correction';

/**
 * History's calendar (LOCAL-WORK-AND-CALENDAR.md §5): the week as columns
 * and the entries as blocks over the hours. What a gesture comes to is
 * worked out here, apart from the pointer, so it is tested in Node; the
 * change itself goes through the commands the rows use.
 */

/**
 * A dragged edge lands on five minutes of the clock (2.1, the user's
 * choice, 2026-12-10): a quarter was too coarse to put right what the timer
 * got wrong by a few minutes. The shortest entry a gesture makes is one step.
 */
export const CALENDAR_SNAP_MINUTES = 5;
/** With Alt held, a drag lands on the minute. */
export const CALENDAR_FINE_SNAP_MINUTES = 1;
/** A click on an empty slot starts at the quarter it falls in, as Google Calendar's does. */
export const CALENDAR_CLICK_SNAP_MINUTES = 15;
/** What a click on an empty slot proposes, before the user drags a length. */
export const CALENDAR_CLICK_MINUTES = 30;
/** The hours shown when the schedule says none and nothing is logged outside them. */
export const CALENDAR_DEFAULT_HOURS = { start: 8, end: 19 } as const;

const MINUTE_MS = 60_000;

/** `minutes` to the nearest `step`. */
export function snapMinutes(minutes: number, step: number = CALENDAR_SNAP_MINUTES): number {
  if (!(step > 0)) throw new ArgumentException('step must be more than 0', 'step');
  return Math.round(minutes / step) * step;
}

/**
 * A moment to the nearest `step` minutes of the clock. Epoch time is enough:
 * every UTC offset in use is a whole multiple of 15 minutes, so a multiple of
 * 1, 5 or 15 minutes since the epoch is one on the local clock too.
 */
function snapToClock(ms: number, step: number): number {
  const stepMs = step * MINUTE_MS;
  return Math.round(ms / stepMs) * stepMs;
}

/** The next mark of `step` minutes on the clock strictly after `ms`, or before it. */
function nextMark(ms: number, step: number, direction: 1 | -1): number {
  const stepMs = step * MINUTE_MS;
  return direction > 0 ? (Math.floor(ms / stepMs) + 1) * stepMs : (Math.ceil(ms / stepMs) - 1) * stepMs;
}

/**
 * The hours the grid spans: the working hours, or the default, widened to
 * whole hours so that every span shown fits.
 */
export function calendarHours(
  spans: ReadonlyArray<{ startMs: number; endMs: number }>,
  working: { start: number; end: number } | null
): { start: number; end: number } {
  if (!spans) throw new ArgumentNullException('spans');
  let { start, end } = working ?? CALENDAR_DEFAULT_HOURS;
  for (const span of spans) {
    const from = new Date(span.startMs);
    const to = new Date(span.endMs);
    // A span ending the next day reaches the end of this one.
    const toHour = to.getDate() !== from.getDate() ? 24 : to.getHours() + (to.getMinutes() || to.getSeconds() ? 1 : 0);
    start = Math.min(start, from.getHours());
    end = Math.max(end, toHour);
  }
  return { start: Math.max(0, start), end: Math.min(24, Math.max(end, start + 1)) };
}

/** An entry in its day's column: entries that overlap share the width, side by side. */
export interface PlacedEntry<T> {
  entry: T;
  column: number;
  columns: number;
}

/**
 * Side-by-side columns for one day's entries, as a calendar lays out events
 * at the same time: each takes the first column free at its start, and a
 * cluster of entries that overlap shares its count of columns.
 *
 * An entry is placed by the room it is drawn in, at least `minSeconds`: a
 * block of 32 s is drawn as tall as several minutes, and placed by its real
 * end it shared a column with the next entry and covered it (2.0.2).
 */
export function placeDay<T extends TimedEntry>(entries: readonly T[], minSeconds = 0): PlacedEntry<T>[] {
  if (!entries) throw new ArgumentNullException('entries');
  if (!(minSeconds >= 0)) throw new ArgumentException('minSeconds must be 0 or more', 'minSeconds');
  const startOf = (e: TimedEntry) => Date.parse(e.startedAtUtc);
  const endOf = (e: TimedEntry) => startOf(e) + Math.max(e.durationSeconds, minSeconds) * 1000;
  const sorted = [...entries].sort((a, b) => startOf(a) - startOf(b) || endOf(b) - endOf(a));
  const placed: PlacedEntry<T>[] = [];
  let cluster: PlacedEntry<T>[] = [];
  let columnEnds: number[] = [];
  let clusterEnd = -Infinity;
  const close = () => {
    for (const p of cluster) p.columns = columnEnds.length;
    cluster = [];
    columnEnds = [];
  };
  for (const entry of sorted) {
    if (startOf(entry) >= clusterEnd) close();
    let column = columnEnds.findIndex(end => end <= startOf(entry));
    if (column === -1) column = columnEnds.length;
    columnEnds[column] = endOf(entry);
    clusterEnd = Math.max(clusterEnd, endOf(entry));
    const item = { entry, column, columns: 1 };
    cluster.push(item);
    placed.push(item);
  }
  close();
  return placed;
}

/** Anything with a start, a length and a note: an entry, or a correction already made to one. */
type Correctable = Pick<TimedEntry, 'startedAtUtc' | 'durationSeconds'> & { comment: string };

/** What a gesture changes: the whole entry, or one of its edges. */
export type EntryGesture = 'move' | 'start' | 'end';

/** The entry as a correction that changes nothing: where a gesture starts from. */
export function asCorrection(entry: Correctable): WorklogCorrectionDTO {
  return { startedAtUtc: entry.startedAtUtc, durationSeconds: entry.durationSeconds, comment: entry.comment };
}

/** True when a correction would leave the entry as it is, so nothing is sent. */
export function changesNothing(entry: Correctable, correction: WorklogCorrectionDTO): boolean {
  return Date.parse(entry.startedAtUtc) === Date.parse(correction.startedAtUtc)
    && entry.durationSeconds === correction.durationSeconds
    && entry.comment === correction.comment;
}

/** The entry `days` calendar days later, at the same hour -- also across a change of clock. */
export function onAnotherDay(entry: Correctable, days: number): WorklogCorrectionDTO {
  const start = new Date(entry.startedAtUtc);
  start.setDate(start.getDate() + days);
  return { ...asCorrection(entry), startedAtUtc: start.toISOString() };
}

/** Calendar days from one moment's local day to another's: the columns a move crossed. */
export function daysApart(fromIso: string, toIso: string): number {
  const dayOf = (iso: string) => {
    const d = new Date(iso);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  return Math.round((dayOf(toIso) - dayOf(fromIso)) / (24 * 60 * MINUTE_MS));
}

/**
 * The entry moved by `minutes` and by `days`: the same length and note at
 * another time, its start on the nearest `step` of the clock, as a drag
 * puts it.
 */
export function movedEntry(entry: Correctable, minutes: number, days: number, step: number = CALENDAR_SNAP_MINUTES): WorklogCorrectionDTO {
  const start = snapToClock(Date.parse(entry.startedAtUtc) + minutes * MINUTE_MS, step);
  return onAnotherDay({ ...entry, startedAtUtc: new Date(start).toISOString() }, days);
}

/**
 * The entry with its `edge` dragged by `minutes`, onto the nearest `step`
 * of the clock: the top moves the start and keeps the end, the bottom moves
 * the end. Never shorter than one step, and the edge left alone stays to
 * the second.
 */
export function resizedEntry(entry: Correctable, edge: 'start' | 'end', minutes: number, step: number = CALENDAR_SNAP_MINUTES): WorklogCorrectionDTO {
  const startMs = Date.parse(entry.startedAtUtc);
  const endMs = startMs + entry.durationSeconds * 1000;
  return edged(entry, edge, snapToClock((edge === 'start' ? startMs : endMs) + minutes * MINUTE_MS, step), step);
}

/** The entry with `edge` at `atMs`, kept at least `step` minutes long. */
function edged(entry: Correctable, edge: 'start' | 'end', atMs: number, step: number): WorklogCorrectionDTO {
  const startMs = Date.parse(entry.startedAtUtc);
  const endMs = startMs + entry.durationSeconds * 1000;
  const shortest = step * MINUTE_MS;
  if (edge === 'start') {
    const newStart = Math.min(atMs, endMs - shortest);
    return { startedAtUtc: new Date(newStart).toISOString(), durationSeconds: Math.round((endMs - newStart) / 1000), comment: entry.comment };
  }
  const newEnd = Math.max(atMs, startMs + shortest);
  return { startedAtUtc: entry.startedAtUtc, durationSeconds: Math.round((newEnd - startMs) / 1000), comment: entry.comment };
}

/** What a drag of `gesture` by `minutes` (and `days`, for a move) writes. */
export function draggedEntry(entry: Correctable, gesture: EntryGesture, minutes: number, days = 0, step: number = CALENDAR_SNAP_MINUTES): WorklogCorrectionDTO {
  return gesture === 'move' ? movedEntry(entry, minutes, days, step) : resizedEntry(entry, gesture, minutes, step);
}

/**
 * One arrow key on a selected entry: the moved edge -- or the start, for a
 * move -- goes to the next mark of `step` minutes on the clock that way. A
 * step from 10:03 lands on 10:05, not 10:08, so the keys reach round times.
 */
export function nudgedEntry(entry: Correctable, gesture: EntryGesture, direction: 1 | -1, step: number = CALENDAR_SNAP_MINUTES): WorklogCorrectionDTO {
  const startMs = Date.parse(entry.startedAtUtc);
  if (gesture === 'move') {
    return { ...asCorrection(entry), startedAtUtc: new Date(nextMark(startMs, step, direction)).toISOString() };
  }
  const edgeMs = gesture === 'start' ? startMs : startMs + entry.durationSeconds * 1000;
  return edged(entry, gesture, nextMark(edgeMs, step, direction), step);
}

/** The two fixes an overlap offers: the first ends where the second starts, or the second starts where the first ends. */
export interface OverlapFixes {
  endFirst: WorklogCorrectionDTO | null;
  startSecond: WorklogCorrectionDTO | null;
}

/**
 * What each fix of an overlap would write. Null for a fix that would leave
 * an entry with no time: the first starting with the second, or the second
 * ending inside the first.
 */
export function overlapFixes<T extends TimedEntry & { comment: string }>(overlap: Overlap<T>): OverlapFixes {
  if (!overlap) throw new ArgumentNullException('overlap');
  const { earlier, later } = overlap;
  const earlierStart = Date.parse(earlier.startedAtUtc);
  const earlierEnd = earlierStart + earlier.durationSeconds * 1000;
  const laterStart = Date.parse(later.startedAtUtc);
  const laterEnd = laterStart + later.durationSeconds * 1000;
  const firstSeconds = Math.round((laterStart - earlierStart) / 1000);
  const secondSeconds = Math.round((laterEnd - earlierEnd) / 1000);
  return {
    endFirst: firstSeconds > 0 ? { startedAtUtc: earlier.startedAtUtc, durationSeconds: firstSeconds, comment: earlier.comment } : null,
    startSecond: secondSeconds > 0 ? { startedAtUtc: new Date(earlierEnd).toISOString(), durationSeconds: secondSeconds, comment: later.comment } : null
  };
}
