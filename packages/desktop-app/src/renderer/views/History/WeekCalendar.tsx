import React, { useEffect, useState } from 'react';
import { ScheduleSettingsDTO, WorklogDTO } from '../../../shared/dtos';
import { addLocalDays, localDateKey } from '../../../shared/local-date';
import {
  CALENDAR_CLICK_MINUTES,
  CALENDAR_CLICK_SNAP_MINUTES,
  calendarHours,
  daysApart,
  draggedEntry,
  onAnotherDay,
  overlapFixes,
  placeDay,
  snapMinutes
} from '../../../shared/calendar';
import { dayGaps, Span, spanOf, workingWindow } from '../../../shared/day-gaps';
import { findOverlaps, TimedEntry } from '../../../shared/overlap';
import type { WorklogCorrectionDTO } from '../../../shared/worklog-correction';
import { EntryAction, useEntryActions } from '../../components/EntryActions';
import { EntryBlock } from '../../components/EntryBlock';
import { AddTimeStart, toLocalInput } from '../../components/AddTimeDialog';
import { formatHoursAndMinutes, formatHoursMinutes, formatWeekday } from '../../utils/formatters';
import { useProviderCapabilities } from '../../hooks/useProviderCapabilities';
import { describeTimes, PointerDrag, stepOf, useEntryCorrection, useEntryNudge, usePointerDrag } from '../../hooks/useEntryEditing';

/** One hour of the grid, in pixels: a quarter is 12, which a pointer can hit. */
export const CALENDAR_HOUR_PX = 48;
const MINUTE_PX = CALENDAR_HOUR_PX / 60;
/** The shortest block drawn, so a two-minute entry can still be hit. */
const BLOCK_MIN_PX = 14;
/** That height as time: what a block takes up, so blocks are placed side by side by it. */
const BLOCK_MIN_SECONDS = (BLOCK_MIN_PX / MINUTE_PX) * 60;
/** The running session among a day's entries, placed with them; no worklog has this id. */
const RUNNING_ID = 'running-session';
/** Weekdays shown even when empty: Monday to Friday. A weekend shows when it has time. */
const WEEKDAYS_SHOWN = 5;

interface WeekRead {
  monday: string;
  entries: WorklogDTO[];
  schedule: ScheduleSettingsDTO | null;
  running: (Span & { label: string }) | null;
  readAtMs: number;
}

/** How many days a move crossed: the columns its pointer went over. */
const daysOf = (drag: PointerDrag): number => (drag.kind === 'move' && drag.box.width > 0 ? Math.round(drag.dx / drag.box.width) : 0);

const dateOf = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
};

/** The hours the schedule works, as whole hours, from its first working day this week. */
function workingHours(schedule: ScheduleSettingsDTO | null, dayKeys: readonly string[]): { start: number; end: number } | null {
  if (!schedule) return null;
  for (const key of dayKeys) {
    const window = workingWindow(dateOf(key), schedule);
    if (!window) continue;
    const start = new Date(window.startMs);
    const end = new Date(window.endMs);
    return { start: start.getHours(), end: end.getHours() + (end.getMinutes() ? 1 : 0) };
  }
  return null;
}

/**
 * History's calendar (LOCAL-WORK-AND-CALENDAR.md §5, T3): the week as
 * columns and its entries as blocks over the hours, made to change as a
 * calendar is. A click on an empty slot adds an entry there -- dragging
 * sets its length. The entries are `EntryBlock`s, edited as the day's
 * strip edits them (2.1): select, drag, handles, arrow keys, the row's
 * actions. Each goes through the commands the rows use, with their Undo,
 * and asks first in a closed week as they do. The week's overlaps are
 * listed under it, each with its fixes.
 */
export const WeekCalendar: React.FC<{
  monday: string;
  revision: number;
  onChanged: () => void;
  onAdd: (start: AddTimeStart) => void;
}> = ({ monday, revision, onChanged, onAdd }) => {
  const [read, setRead] = useState<WeekRead | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const { providerName } = useProviderCapabilities();
  const entries = read?.entries ?? [];
  const actions = useEntryActions(entries, onChanged);
  const correction = useEntryCorrection(onChanged);
  const nudges = useEntryNudge(correction.apply);
  const pointer = usePointerDrag('[data-day]');
  const drag = pointer.drag;
  const sunday = addLocalDays(monday, 6);

  useEffect(() => {
    let current = true;
    const api = window.electronAPI;
    const today = localDateKey();
    const thisWeek = today >= monday && today <= sunday;
    Promise.all([
      api?.getWorklogsRange ? api.getWorklogsRange(monday, sunday) : Promise.resolve([]),
      api?.getScheduleSettings ? api.getScheduleSettings().catch(() => null) : Promise.resolve(null),
      thisWeek && api?.getCurrentSession ? api.getCurrentSession().catch(() => null) : Promise.resolve(null)
    ]).then(
      ([logs, schedule, session]) => {
        if (!current) return;
        const readAtMs = Date.now();
        setRead({
          monday,
          entries: logs,
          schedule,
          running: session
            ? { startMs: Date.parse(session.startTimeUtc), endMs: readAtMs, label: session.interruption ? '⚡' : session.taskKey }
            : null,
          readAtMs
        });
      },
      err => {
        console.error('[WeekCalendar] Failed to read the week of', monday, err);
        if (current) setRead({ monday, entries: [], schedule: null, running: null, readAtMs: Date.now() });
      }
    );
    return () => { current = false; };
  }, [monday, sunday, revision]);

  if (!read || read.monday !== monday) return <div className="text-xs text-text-secondary py-4">Loading the week…</div>;

  const allDays = Array.from({ length: 7 }, (_, i) => addLocalDays(monday, i));
  const keyOf = (ms: number) => localDateKey(new Date(ms));
  const withTime = new Set(entries.map(e => keyOf(Date.parse(e.startedAtUtc))));
  const dayKeys = allDays.filter((key, i) => i < WEEKDAYS_SHOWN || withTime.has(key));
  const hours = calendarHours([...entries.map(spanOf), ...(read.running ? [read.running] : [])], workingHours(read.schedule, dayKeys));
  const gridHeight = (hours.end - hours.start) * CALENDAR_HOUR_PX;
  const today = localDateKey();
  const byId = new Map(entries.map(e => [e.id, e]));
  const selectedLog = selected ? byId.get(selected) ?? null : null;

  /** Minutes since the grid's first hour, of a moment on `dayKey`. */
  const minuteOf = (ms: number, dayKey: string) => (ms - dateOf(dayKey).getTime()) / 60_000 - hours.start * 60;

  const run = (log: WorklogDTO, action: EntryAction) => {
    setMenuFor(null);
    actions.run(log, action);
  };
  const apply = correction.apply;

  const endDrag = (e: React.PointerEvent<HTMLElement>) => {
    const final = pointer.end(e);
    if (!final) return;
    const step = stepOf(final);
    if (final.kind === 'new') {
      const top = (Math.min(final.fromY, e.clientY) - final.box.top) / MINUTE_PX;
      const bottom = (Math.max(final.fromY, e.clientY) - final.box.top) / MINUTE_PX;
      // A click starts at the quarter it falls in; a drag, at the step under the pointer.
      const startMinute = final.moved ? snapMinutes(top, step) : snapMinutes(top - CALENDAR_CLICK_SNAP_MINUTES / 2, CALENDAR_CLICK_SNAP_MINUTES);
      const minutes = final.moved ? Math.max(snapMinutes(bottom, step) - startMinute, step) : CALENDAR_CLICK_MINUTES;
      const start = dateOf(dayKeys[final.index]);
      start.setMinutes(hours.start * 60 + startMinute);
      onAdd({ dateKey: dayKeys[final.index], start: toLocalInput(start), durationSeconds: minutes * 60 });
      return;
    }
    if (!final.moved || !final.log) return;
    apply(final.log, draggedEntry(final.log, final.kind, final.dy / MINUTE_PX, daysOf(final), step));
  };

  // The week's overlaps, a day at a time: an entry overlaps only its own day's.
  const overlaps = dayKeys.flatMap(key => findOverlaps(entries.filter(e => keyOf(Date.parse(e.startedAtUtc)) === key)));
  const clock = (ms: number) => formatHoursMinutes(new Date(ms));
  const label = (log: WorklogDTO) => log.taskKey ?? log.taskId;

  return (
    <section
      aria-label="The week as a calendar"
      className="bg-dark-800 border border-border-dark rounded-xl p-6 space-y-3 select-none"
      onKeyDown={e => {
        if (e.key === 'Escape' && pointer.cancel()) return;
        if (e.key === 'Escape' && (selected || menuFor)) {
          setSelected(null);
          setMenuFor(null);
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-text-secondary">
          Click an empty slot to add time, or drag over it for its length. Click an entry to select it; drag it to move it, or drag its edges to change its times, in steps of 5 minutes, or 1 with Alt held. Click it again for Correct, Split, Move and Delete.
        </p>
        <button
          type="button"
          onClick={() => onAdd({ dateKey: today >= monday && today <= sunday ? today : monday })}
          className="px-2.5 py-1 rounded-lg text-xs font-semibold border border-border-dark text-text-secondary hover:text-white hover:border-focus"
        >
          + Add time
        </button>
      </div>
      {correction.problem && <p role="alert" className="text-xs text-accent-red">Not changed: {correction.problem}</p>}
      {actions.moveError && <p role="alert" className="text-xs text-accent-red">Not moved: {actions.moveError}</p>}

      <div className="overflow-x-auto">
        <div className="min-w-[640px]">
          <div className="flex border-b border-border-dark text-xs text-text-secondary">
            <div className="w-12 shrink-0" />
            {dayKeys.map(key => {
              const seconds = entries.filter(e => keyOf(Date.parse(e.startedAtUtc)) === key).reduce((sum, e) => sum + e.durationSeconds, 0);
              return (
                <div key={key} className={`flex-1 px-2 py-2 ${key === today ? 'text-white font-bold' : ''}`}>
                  {formatWeekday(key, 'short')} {dateOf(key).getDate()}
                  {seconds > 0 && <span className="ml-2 font-mono font-normal text-text-secondary">{formatHoursAndMinutes(seconds)}</span>}
                </div>
              );
            })}
          </div>

          <div className="flex">
            <div className="w-12 shrink-0 relative" style={{ height: gridHeight }} aria-hidden="true">
              {Array.from({ length: hours.end - hours.start }, (_, i) => (
                <div key={i} className="absolute right-2 -translate-y-1/2 text-[10px] font-mono text-text-secondary" style={{ top: i * CALENDAR_HOUR_PX }}>
                  {i === 0 ? '' : `${String(hours.start + i).padStart(2, '0')}:00`}
                </div>
              ))}
            </div>

            {dayKeys.map((key, dayIndex) => {
              const dayStart = dateOf(key);
              const dayEntries = entries.filter(e => keyOf(Date.parse(e.startedAtUtc)) === key);
              const window = read.schedule ? workingWindow(dayStart, read.schedule) : null;
              const running = read.running && keyOf(read.running.startMs) === key ? read.running : null;
              const covered = [...dayEntries.map(spanOf), ...(running ? [running] : [])];
              const untilMs = key === today ? read.readAtMs : key > today ? dayStart.getTime() : undefined;
              const gaps = window ? dayGaps(window, covered, untilMs) : [];
              const at = (span: Span) => {
                const top = Math.max(minuteOf(span.startMs, key), 0) * MINUTE_PX;
                const bottom = Math.min(minuteOf(span.endMs, key) * MINUTE_PX, gridHeight);
                return { top, height: Math.max(bottom - top, BLOCK_MIN_PX) };
              };
              return (
                <div
                  key={key}
                  role="group"
                  aria-label={`${formatWeekday(key, 'long')} ${dayStart.getDate()}: click to add time`}
                  data-day={key}
                  className={`relative flex-1 border-l border-border-dark ${key === today ? 'bg-dark-900/40' : ''} cursor-crosshair`}
                  style={{ height: gridHeight }}
                  onPointerDown={e => {
                    setSelected(null);
                    setMenuFor(null);
                    pointer.begin(e, 'new', dayIndex);
                  }}
                  onPointerMove={pointer.move}
                  onPointerUp={endDrag}
                >
                  {Array.from({ length: hours.end - hours.start }, (_, i) => (
                    <div key={i} aria-hidden="true" className="absolute inset-x-0 border-t border-border-dark/60 pointer-events-none" style={{ top: i * CALENDAR_HOUR_PX }} />
                  ))}
                  {gaps.map(gap => (
                    <div
                      key={gap.startMs}
                      aria-hidden="true"
                      title="Not timed"
                      className="absolute inset-x-1 rounded border border-dashed border-border-field pointer-events-none"
                      style={at(gap)}
                    />
                  ))}
                  {drag?.kind === 'new' && drag.index === dayIndex && drag.moved && (
                    <div
                      aria-hidden="true"
                      className="absolute inset-x-1 rounded bg-accent-green/20 border border-accent-green pointer-events-none"
                      style={{ top: Math.min(drag.fromY, drag.fromY + drag.dy) - drag.box.top, height: Math.abs(drag.dy) }}
                    />
                  )}
                  {placeDay<WorklogDTO | (TimedEntry & { runningLabel: string })>(
                    [
                      ...dayEntries,
                      // Placed with the entries, never under them: short blocks
                      // drawn over the running one hid it (2.0.2).
                      ...(running
                        ? [{ id: RUNNING_ID, startedAtUtc: new Date(running.startMs).toISOString(), durationSeconds: (running.endMs - running.startMs) / 1000, runningLabel: running.label }]
                        : [])
                    ],
                    BLOCK_MIN_SECONDS
                  ).map(({ entry, column, columns }) => {
                    if ('runningLabel' in entry && running) {
                      const place = at(running);
                      return (
                        <div
                          key={RUNNING_ID}
                          role="img"
                          aria-label={`${running.label} running since ${clock(running.startMs)}`}
                          className="absolute rounded bg-accent-green/20 border border-accent-green px-1.5 text-[11px] text-white overflow-hidden"
                          style={{ top: place.top, height: place.height, left: `calc(${(column / columns) * 100}% + 2px)`, width: `calc(${100 / columns}% - 4px)` }}
                          onPointerDown={e => e.stopPropagation()}
                        >
                          <span className="font-mono font-bold">{running.label}</span> running
                        </div>
                      );
                    }
                    const log = entry as WorklogDTO;
                    const span = spanOf(log);
                    // What it is becoming, while a drag or the arrows change it: drawn
                    // in its own column, with the days it crossed as a shift.
                    const pending = nudges.pending?.log.id === log.id ? nudges.pending.correction : null;
                    let shown: WorklogCorrectionDTO | null = null;
                    let dayShift = 0;
                    if (drag && drag.kind !== 'new' && drag.moved && drag.log?.id === log.id) {
                      shown = draggedEntry(log, drag.kind, drag.dy / MINUTE_PX, 0, stepOf(drag));
                      dayShift = daysOf(drag);
                    } else if (pending) {
                      dayShift = daysApart(log.startedAtUtc, pending.startedAtUtc);
                      shown = onAnotherDay(pending, -dayShift);
                    }
                    const place = at(shown ? spanOf(shown) : span);
                    const times = `${clock(span.startMs)}–${clock(span.endMs)}`;
                    const held = log.syncState === 'held-overlap';
                    const tone = held
                      ? 'bg-accent-amber/15 border-accent-amber'
                      : log.fromInterruption
                      ? 'bg-dark-700 border-accent-amber/60'
                      : 'bg-dark-700 border-border-field';
                    return (
                      <EntryBlock
                        key={log.id}
                        log={log}
                        axis="y"
                        name={`${label(log)} ${log.taskTitle ?? ''}, ${times}${held ? ', held by an overlap' : ''}`}
                        style={{
                          top: place.top,
                          height: place.height,
                          left: `calc(${(column / columns) * 100}% + 2px)`,
                          width: `calc(${100 / columns}% - 4px)`,
                          transform: dayShift ? `translateX(${dayShift * 100 * columns}%)` : undefined
                        }}
                        buttonClassName={`rounded border px-1.5 text-left text-[11px] leading-tight overflow-hidden ${tone}`}
                        selected={selected === log.id}
                        menuOpen={menuFor === log.id}
                        newTimes={shown ? describeTimes(dayShift ? onAnotherDay(shown, dayShift) : shown, dayShift !== 0) : null}
                        pending={pending !== null}
                        providerName={providerName}
                        onPointerDown={(e, gesture) => pointer.begin(e, gesture, dayIndex, log)}
                        onClick={() => {
                          if (pointer.clickWasDrag()) return;
                          if (selected === log.id) setMenuFor(menuFor === log.id ? null : log.id);
                          else {
                            setSelected(log.id);
                            setMenuFor(null);
                          }
                        }}
                        onAction={action => run(log, action)}
                        onCloseMenu={() => setMenuFor(null)}
                        onNudge={(gesture, direction) => nudges.nudge(log, gesture, direction)}
                        onShiftDay={days => nudges.shiftDays(log, days)}
                        onSaveChange={nudges.commit}
                        onDropChange={nudges.cancel}
                      >
                        <span className="font-mono font-bold text-text-primary">{log.fromInterruption && <span aria-hidden="true">⚡</span>}{label(log)}</span>{' '}
                        <span className="text-text-secondary">{log.comment || log.taskTitle}</span>
                      </EntryBlock>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {overlaps.length > 0 && (
        <section aria-label="Overlaps this week" className="space-y-2 pt-2">
          <h4 className="text-xs font-bold text-accent-amber">Overlaps this week · the later entry is held until one is corrected</h4>
          <ul className="space-y-1.5">
            {overlaps.map(overlap => {
              const fixes = overlapFixes(overlap);
              const first = spanOf(overlap.earlier);
              const second = spanOf(overlap.later);
              const button = 'px-2 py-0.5 rounded-md border border-border-dark text-text-primary hover:text-white hover:border-focus';
              return (
                <li key={`${overlap.earlier.id}-${overlap.later.id}`} className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
                  <span>
                    {formatWeekday(keyOf(first.startMs), 'short')}: <span className="font-mono text-text-primary">{label(overlap.earlier)}</span> {clock(first.startMs)}–{clock(first.endMs)} and{' '}
                    <span className="font-mono text-text-primary">{label(overlap.later)}</span> {clock(second.startMs)}–{clock(second.endMs)} share {formatHoursAndMinutes(overlap.seconds)}
                  </span>
                  {fixes.endFirst && (
                    <button type="button" className={button} onClick={() => apply(overlap.earlier, fixes.endFirst!)}>
                      End {label(overlap.earlier)} at {clock(second.startMs)}
                    </button>
                  )}
                  {fixes.startSecond && (
                    <button type="button" className={button} onClick={() => apply(overlap.later, fixes.startSecond!)}>
                      Start {label(overlap.later)} at {clock(first.endMs)}
                    </button>
                  )}
                  <button type="button" className={button} onClick={() => run(overlap.later, 'edit')}>Correct…</button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {selectedLog && (
        <p className="text-[11px] text-text-secondary">
          Selected: <span className="font-mono text-text-primary">{label(selectedLog)}</span> — ↑ ↓ move it by 5 minutes, ← → to another day, Shift + ↑ ↓ its end, Alt + ↑ ↓ its start; Enter saves. Click it again for its actions, Delete to delete it, Escape to let go.
        </p>
      )}

      {actions.dialogs}
      {correction.dialog}
    </section>
  );
};
