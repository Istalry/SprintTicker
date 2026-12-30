import React, { useState } from 'react';
import { ScheduleSettingsDTO, WorklogDTO } from '../../shared/dtos';
import { draggedEntry, placeDay } from '../../shared/calendar';
import { dayGaps, gapSeconds, Span, spanOf, workingWindow } from '../../shared/day-gaps';
import type { WorklogCorrectionDTO } from '../../shared/worklog-correction';
import { workTimeSeconds } from '../../shared/worked-time';
import { formatHoursAndMinutes, formatHoursMinutes } from '../utils/formatters';
import { describeTimes, PointerDrag, stepOf, useEntryCorrection, useEntryNudge, usePointerDrag } from '../hooks/useEntryEditing';
import { EntryAction } from './EntryActions';
import { EntryBlock } from './EntryBlock';
import type { RunningSpan } from '../utils/running-spans';

/** Hours between the axis's marks. */
const TICK_HOURS = 2;
/** A mark this close to the end is dropped, so the end's label has room. */
const TICK_MIN_GAP_MS = 60 * 60_000;
/** A block narrower than this share of the strip has no label, only its tooltip. */
const LABEL_MIN_SHARE = 0.04;
/** The narrowest block drawn, as a share of the strip in percent, so a short entry can still be hit. */
const BLOCK_MIN_PERCENT = 0.4;

/** The untracked stretches' look: hatched, as in the mockup and the legend. */
const HATCH: React.CSSProperties = {
  backgroundImage: 'repeating-linear-gradient(135deg, rgba(255,255,255,0.14) 0 3px, transparent 3px 7px)'
};

/** The strip's height for one lane, and what each further one adds, in pixels. */
const STRIP_PX = 40;
const LANE_PX = 24;

interface DayTimelineProps {
  /** The day, at local midnight or any time in it. */
  day: Date;
  entries: readonly WorklogDTO[];
  schedule: ScheduleSettingsDTO | null;
  /** What is timed now, on today: covered, not untracked. */
  running?: readonly RunningSpan[];
  /** On today, now: the rest of the day is not missing yet. */
  untilMs?: number;
  onGap: (gap: Span) => void;
  /** The entry selected, shared with the day's table: its block has handles. */
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Correct, Split in two, Move, Delete: the row's actions. */
  onAction: (entry: WorklogDTO, action: EntryAction) => void;
  /** After a drag or the arrow keys changed an entry, to read the day again. */
  onChanged: () => void;
  providerName?: string;
}

const clock = (ms: number) => formatHoursMinutes(new Date(ms));
const lengthOf = (span: Span) => ({ durationSeconds: (span.endMs - span.startMs) / 1000 });

/**
 * The day as a strip (S14b, P9b): its working hours, each entry a block
 * named by its task, ⚡ for time that began as an interruption, lunch, and
 * the untracked stretches hatched. A click on a stretch opens Add time at
 * its times. Nothing is guessed or logged from a gap.
 *
 * Its entries are edited as the calendar's are (2.1): a click selects one
 * -- the same entry as the table's row -- with a handle on each end; a
 * drag moves it or an end along the day; a second click opens the row's
 * actions; the arrows move it by five minutes. It used to open Correct on
 * the first click, the one view of three that did.
 */
export const DayTimeline: React.FC<DayTimelineProps> = ({
  day, entries, schedule, running = [], untilMs, onGap, selectedId, onSelect, onAction, onChanged, providerName
}) => {
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const correction = useEntryCorrection(onChanged);
  const nudges = useEntryNudge(correction.apply);
  const pointer = usePointerDrag('[data-track]');

  const window = schedule ? workingWindow(day, schedule) : null;
  const spans = entries.map(entry => ({ entry, ...spanOf(entry) }));
  const covered: Span[] = [...spans, ...running];
  if (!window && covered.length === 0) return null;

  const fromMs = Math.min(window?.startMs ?? Infinity, ...covered.map(s => s.startMs));
  const toMs = Math.max(window?.endMs ?? -Infinity, ...covered.map(s => s.endMs));
  const length = toMs - fromMs;
  if (!(length > 0)) return null;
  // Kept inside the strip: a block dragged past an end stops at it.
  const place = (span: Span): React.CSSProperties => {
    const from = Math.min(Math.max(span.startMs, fromMs), toMs);
    const to = Math.max(Math.min(span.endMs, toMs), from);
    return {
      left: `${((from - fromMs) / length) * 100}%`,
      width: `${Math.max(((to - from) / length) * 100, BLOCK_MIN_PERCENT)}%`
    };
  };
  const wide = (span: Span) => (span.endMs - span.startMs) / length >= LABEL_MIN_SHARE;
  /** The minutes a drag went along the strip: its width is the day shown. */
  const minutesOf = (drag: PointerDrag) => (drag.box.width > 0 ? (drag.dx / drag.box.width) * (length / 60_000) : 0);

  // What ran at the same time has a lane each, one above the other: drawn on
  // one line, the second entry covered the first.
  const lanes = new Map(placeDay([
    ...entries.map(entry => ({ ...entry, ...lengthOf(spanOf(entry)) })),
    ...running.map(r => ({ id: r.sessionId, startedAtUtc: new Date(r.startMs).toISOString(), ...lengthOf(r) }))
  ]).map(({ entry, column, columns }) => [entry.id, { column, columns }]));
  const deepest = Math.max(1, ...[...lanes.values()].map(lane => lane.columns));
  /** Its lane's place in the strip; alone, the whole height. */
  const laneOf = (id: string): React.CSSProperties => {
    const { column, columns } = lanes.get(id) ?? { column: 0, columns: 1 };
    return { top: `calc(${(column / columns) * 100}% + ${column === 0 ? 4 : 1}px)`, height: `calc(${100 / columns}% - ${columns === 1 ? 8 : 5}px)` };
  };

  const gaps = window ? dayGaps(window, covered, untilMs) : [];
  const logged = workTimeSeconds(entries);
  const ticks = [fromMs];
  const firstHour = new Date(fromMs);
  firstHour.setMinutes(0, 0, 0);
  for (let t = firstHour.getTime() + TICK_HOURS * 3600_000; t < toMs - TICK_MIN_GAP_MS; t += TICK_HOURS * 3600_000) ticks.push(t);
  ticks.push(toMs);

  const drag = pointer.drag;
  const selected = entries.find(entry => entry.id === selectedId) ?? null;
  const endDrag = (e: React.PointerEvent<HTMLElement>) => {
    const final = pointer.end(e);
    if (!final || !final.moved || !final.log || final.kind === 'new') return;
    correction.apply(final.log, draggedEntry(final.log, final.kind, minutesOf(final), 0, stepOf(final)));
  };
  const run = (entry: WorklogDTO, action: EntryAction) => {
    setMenuFor(null);
    onAction(entry, action);
  };

  return (
    <div
      aria-label="The day as a timeline"
      role="group"
      className="space-y-2 select-none"
      onKeyDown={e => {
        if (e.key !== 'Escape') return;
        if (pointer.cancel()) e.stopPropagation();
        else if (menuFor === null && selectedId) onSelect(null);
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary">
        <span>
          <span className="font-mono text-text-primary">{formatHoursAndMinutes(logged)}</span> logged
          {window && <> · <span className="font-mono text-text-primary">{formatHoursAndMinutes(gapSeconds(gaps))}</span> not timed in working hours</>}
        </span>
        {window && <span className="font-mono">{clock(window.startMs)} – {clock(window.endMs)}</span>}
      </div>
      {correction.problem && <p role="alert" className="text-xs text-accent-red">Not changed: {correction.problem}</p>}

      <div
        data-track
        className="relative rounded-lg bg-dark-900 border border-border-dark"
        style={{ height: STRIP_PX + (deepest - 1) * LANE_PX }}
        onPointerDown={() => {
          onSelect(null);
          setMenuFor(null);
        }}
        onPointerMove={pointer.move}
        onPointerUp={endDrag}
      >
        {window?.lunch && (
          <div
            title="Lunch"
            style={place(window.lunch)}
            className="absolute inset-y-0 bg-dark-700/60 text-[10px] text-text-secondary flex items-center justify-center"
          >
            {wide(window.lunch) && 'Lunch'}
          </div>
        )}
        {gaps.map(gap => (
          <button
            key={gap.startMs}
            type="button"
            aria-label={`${clock(gap.startMs)}–${clock(gap.endMs)} not timed: add time`}
            title={`${clock(gap.startMs)}–${clock(gap.endMs)} not timed`}
            onClick={() => onGap(gap)}
            style={{ ...place(gap), ...HATCH }}
            className="absolute inset-y-1 rounded border border-dashed border-border-dark hover:border-focus"
          />
        ))}
        {spans.map(({ entry, ...span }) => {
          const pending = nudges.pending?.log.id === entry.id ? nudges.pending.correction : null;
          const shown: WorklogCorrectionDTO | null =
            drag && drag.kind !== 'new' && drag.moved && drag.log?.id === entry.id
              ? draggedEntry(entry, drag.kind, minutesOf(drag), 0, stepOf(drag))
              : pending;
          const times = `${clock(span.startMs)}–${clock(span.endMs)}`;
          return (
            <EntryBlock
              key={entry.id}
              log={entry}
              axis="x"
              name={`${entry.taskKey ?? entry.taskId} ${entry.taskTitle ?? ''}, ${times}`}
              style={{ ...place(shown ? spanOf(shown) : span), ...laneOf(entry.id) }}
              column={lanes.get(entry.id)?.column}
              buttonClassName={`block rounded border text-[10px] font-mono font-bold truncate px-1 ${
                entry.fromInterruption
                  ? 'bg-accent-amber/15 border-accent-amber/40 text-accent-amber hover:bg-accent-amber/25'
                  : 'bg-dark-700 border-border-dark text-text-primary hover:border-focus'
              }`}
              selected={selectedId === entry.id}
              menuOpen={menuFor === entry.id}
              newTimes={shown ? describeTimes(shown) : null}
              pending={pending !== null}
              providerName={providerName}
              onPointerDown={(e, gesture) => pointer.begin(e, gesture, 0, entry)}
              onClick={() => {
                if (pointer.clickWasDrag()) return;
                if (selectedId === entry.id) setMenuFor(menuFor === entry.id ? null : entry.id);
                else {
                  onSelect(entry.id);
                  setMenuFor(null);
                }
              }}
              onAction={action => run(entry, action)}
              onCloseMenu={() => setMenuFor(null)}
              onNudge={(gesture, direction) => nudges.nudge(entry, gesture, direction)}
              onSaveChange={nudges.commit}
              onDropChange={nudges.cancel}
            >
              <span title={`${entry.taskKey ?? entry.taskId} · ${entry.taskTitle ?? entry.comment ?? ''} · ${times}`}>
                {wide(span) ? `${entry.fromInterruption ? '⚡ ' : ''}${entry.taskKey ?? entry.taskId}` : entry.fromInterruption ? '⚡' : ''}
              </span>
            </EntryBlock>
          );
        })}
        {running.map(task => (
          <div
            key={task.sessionId}
            title={`${task.label} · ${task.paused ? 'paused' : 'running'}`}
            style={{ ...place(task), ...laneOf(task.sessionId) }}
            className={`absolute rounded border text-[10px] font-mono font-bold truncate px-1 flex items-center ${task.paused ? 'border-accent-amber/60 bg-accent-amber/10 text-accent-amber' : 'border-accent-green/50 bg-accent-green/15 text-accent-green'}`}
          >
            {wide(task) && task.label}
          </div>
        ))}
      </div>

      <div className="relative h-4 text-[10px] text-text-secondary font-mono">
        {ticks.map((t, i) => (
          <span
            key={t}
            className="absolute"
            style={i === 0 ? { left: 0 } : i === ticks.length - 1 ? { right: 0 } : { left: `${((t - fromMs) / length) * 100}%`, transform: 'translateX(-50%)' }}
          >
            {clock(t)}
          </span>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
        {gaps.map(gap => (
          <button
            key={gap.startMs}
            type="button"
            onClick={() => onGap(gap)}
            className="hover:text-white underline-offset-2 hover:underline"
          >
            <span aria-hidden="true">▨</span> {clock(gap.startMs)}–{clock(gap.endMs)} not timed · add time
          </button>
        ))}
        <span className="ml-auto">
          {selected
            ? <>Selected: <span className="font-mono text-text-primary">{selected.taskKey ?? selected.taskId}</span> — drag it or its ends; ← → move it by 5 minutes, Shift + ← → its end, Alt + ← → its start; Enter saves. Click it again for its actions.</>
            : 'Click an entry to select it, then drag it or its ends: 5 minutes a step, 1 with Alt. Click it again for its actions. ⚡ marks an interruption; hatched is not timed.'}
        </span>
      </div>
      {correction.dialog}
    </div>
  );
};
