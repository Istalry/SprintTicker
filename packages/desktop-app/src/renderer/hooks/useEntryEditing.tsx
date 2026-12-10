import React, { useEffect, useRef, useState } from 'react';
import { WorklogDTO } from '../../shared/dtos';
import {
  asCorrection,
  CALENDAR_FINE_SNAP_MINUTES,
  CALENDAR_SNAP_MINUTES,
  changesNothing,
  EntryGesture,
  nudgedEntry,
  onAnotherDay
} from '../../shared/calendar';
import { closedWeekWarning, isInClosedWeek } from '../../shared/closed-week';
import { checkWorklogCorrection, WorklogCorrectionDTO } from '../../shared/worklog-correction';
import { ConfirmDialog } from '../components/ConfirmPanel';
import { formatHoursAndMinutes, formatHoursMinutes, formatWeekday, ipcErrorMessage } from '../utils/formatters';
import { localDateKey } from '../../shared/local-date';
import { useProviderCapabilities } from './useProviderCapabilities';

/**
 * Editing an entry where it is drawn (2.1): History's calendar and its
 * day's strip share these, so a handle, a drag, an arrow key and the
 * closed-week question behave the same in both. What a gesture writes is
 * worked out in `shared/calendar.ts`; the views only turn pixels into
 * minutes along their own axis.
 */

/** A pointer that moved less than this clicked; more, it drags. */
export const DRAG_THRESHOLD_PX = 4;

/** What the pointer is doing: drawing a new entry, or moving or resizing one. */
export type DragKind = 'new' | EntryGesture;

export interface PointerDrag {
  kind: DragKind;
  log?: WorklogDTO;
  /** Which of the view's columns it began in: the calendar's day. */
  index: number;
  fromX: number;
  fromY: number;
  dx: number;
  dy: number;
  /** The container's box when the drag began: its size turns pixels into time. */
  box: { left: number; top: number; width: number; height: number };
  moved: boolean;
  /** Alt held: the drag lands on the minute rather than on five. */
  fine: boolean;
}

/**
 * What a change comes to, shown over the block while it is made:
 * "10:05 – 11:20 · 1h 15m", with the day when it moved to another.
 */
export function describeTimes(correction: WorklogCorrectionDTO, withDay = false): string {
  const start = new Date(correction.startedAtUtc);
  const end = new Date(start.getTime() + correction.durationSeconds * 1000);
  const day = withDay ? `${formatWeekday(localDateKey(start))} ` : '';
  return `${day}${formatHoursMinutes(start)} – ${formatHoursMinutes(end)} · ${formatHoursAndMinutes(correction.durationSeconds)}`;
}

/** The step a drag lands on: the minute with Alt held, five minutes without. */
export const stepOf = (drag: Pick<PointerDrag, 'fine'>): number => (drag.fine ? CALENDAR_FINE_SNAP_MINUTES : CALENDAR_SNAP_MINUTES);

const movedPast = (dx: number, dy: number) => Math.abs(dx) > DRAG_THRESHOLD_PX || Math.abs(dy) > DRAG_THRESHOLD_PX;

/**
 * A drag inside the element matching `container`: its state while it runs,
 * and the click that follows it swallowed, so dropping a block never also
 * selects it or opens its menu.
 */
export function usePointerDrag(container: string) {
  const [drag, setDrag] = useState<PointerDrag | null>(null);
  const swallowClick = useRef(false);
  /**
   * The click a release fires comes in the same task as the release; one
   * that never comes -- a release off the block -- must not leave the flag
   * to eat the user's next click.
   */
  const swallowWithin = () => {
    swallowClick.current = true;
    setTimeout(() => { swallowClick.current = false; }, 0);
  };

  const begin = (e: React.PointerEvent<HTMLElement>, kind: DragKind, index: number, log?: WorklogDTO) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    swallowClick.current = false;
    const rect = (e.currentTarget.closest(container) as HTMLElement | null)?.getBoundingClientRect();
    setDrag({
      kind, index, log,
      fromX: e.clientX, fromY: e.clientY, dx: 0, dy: 0,
      box: { left: rect?.left ?? 0, top: rect?.top ?? 0, width: rect?.width ?? 0, height: rect?.height ?? 0 },
      moved: false,
      fine: e.altKey
    });
  };

  const move = (e: React.PointerEvent<HTMLElement>) => {
    if (!drag) return;
    const dx = e.clientX - drag.fromX;
    const dy = e.clientY - drag.fromY;
    setDrag({ ...drag, dx, dy, moved: drag.moved || movedPast(dx, dy), fine: e.altKey });
  };

  /**
   * The drag as it ended, or null when none was running. Dropped back where
   * it began, it moved nothing: that is how a drag is let go of, and an
   * entry off the five-minute marks would otherwise land on one.
   */
  const end = (e: React.PointerEvent<HTMLElement>): PointerDrag | null => {
    if (!drag) return null;
    const dx = e.clientX - drag.fromX;
    const dy = e.clientY - drag.fromY;
    const final = { ...drag, dx, dy, moved: movedPast(dx, dy), fine: e.altKey };
    setDrag(null);
    if ((drag.moved || final.moved) && final.log) swallowWithin();
    return final;
  };

  /** Escape during a drag: nothing changes, and the release that follows is not a click. */
  const cancel = (): boolean => {
    if (!drag) return false;
    setDrag(null);
    swallowClick.current = true;
    return true;
  };

  /** True once for the click that ends a drag: that click is the drag's. */
  const clickWasDrag = (): boolean => {
    if (!swallowClick.current) return false;
    swallowClick.current = false;
    return true;
  };

  return { drag, begin, move, end, cancel, clickWasDrag };
}

/**
 * Arrow keys on the selected entry: each press moves it, or one edge, to
 * the next five minutes, and the change waits until Enter or leaving the
 * entry saves it -- one correction for six presses, not six, each its own
 * send and its own Undo. Escape drops it.
 */
export function useEntryNudge(apply: (log: WorklogDTO, correction: WorklogCorrectionDTO) => void) {
  const [pending, setPending] = useState<{ log: WorklogDTO; correction: WorklogCorrectionDTO } | null>(null);

  const baseOf = (log: WorklogDTO) => (pending?.log.id === log.id ? pending.correction : asCorrection(log));

  const nudge = (log: WorklogDTO, gesture: EntryGesture, direction: 1 | -1) =>
    setPending({ log, correction: nudgedEntry(baseOf(log), gesture, direction) });

  const shiftDays = (log: WorklogDTO, days: number) =>
    setPending({ log, correction: onAnotherDay(baseOf(log), days) });

  const commit = () => {
    if (!pending) return;
    setPending(null);
    apply(pending.log, pending.correction);
  };

  const cancel = (): boolean => {
    if (!pending) return false;
    setPending(null);
    return true;
  };

  return { pending, nudge, shiftDays, commit, cancel };
}

/**
 * Saves a gesture's correction the way Correct does: refused when it is no
 * entry, asked first when it touches a closed week, then `updateWorklog`
 * with its Undo. A gesture that ends where it began sends nothing.
 */
export function useEntryCorrection(onChanged: () => void) {
  const [asking, setAsking] = useState<{ log: WorklogDTO; correction: WorklogCorrectionDTO } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [lastWeekClosed, setLastWeekClosed] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const { providerName } = useProviderCapabilities();

  useEffect(() => {
    let current = true;
    const read = window.electronAPI?.getLastWeekClosed;
    if (!read) return undefined;
    read().then(
      monday => { if (current) setLastWeekClosed(monday); },
      err => console.error('[useEntryCorrection] Failed to read the last week closed:', err)
    );
    return () => { current = false; };
  }, [revision]);

  const save = (log: WorklogDTO, correction: WorklogCorrectionDTO) => {
    setProblem(null);
    window.electronAPI.updateWorklog(log.id, correction).then(
      () => {
        setRevision(r => r + 1);
        onChanged();
      },
      err => setProblem(ipcErrorMessage(err))
    );
  };

  const apply = (log: WorklogDTO, correction: WorklogCorrectionDTO) => {
    if (changesNothing(log, correction)) return;
    const refusal = checkWorklogCorrection(correction, Date.now());
    if (refusal) {
      setProblem(refusal);
      return;
    }
    if (isInClosedWeek(log.startedAtUtc, lastWeekClosed) || isInClosedWeek(correction.startedAtUtc, lastWeekClosed)) {
      setAsking({ log, correction });
      return;
    }
    save(log, correction);
  };

  const dialog = asking && (
    <ConfirmDialog
      title="Change closed-week time?"
      message={closedWeekWarning(providerName || 'your provider')}
      confirmLabel="Change it"
      cancelLabel="Leave it"
      onConfirm={() => {
        save(asking.log, asking.correction);
        setAsking(null);
      }}
      onCancel={() => setAsking(null)}
    />
  );

  return { apply, problem, dialog };
}
