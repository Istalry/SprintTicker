import React, { useRef } from 'react';
import { WorklogDTO } from '../../shared/dtos';
import type { EntryGesture } from '../../shared/calendar';
import { useMenu } from '../hooks/useMenu';
import { EntryAction, entryMenuItems } from './EntryActions';

/** Which way time runs across the block: down the calendar's columns, along the day's strip. */
export type TimeAxis = 'x' | 'y';

/**
 * An edge's grab zone, 8 px deep across the whole edge, and the small pill
 * that marks it (2.1). The pill alone, 8 × 24 px, was the only place a drag
 * could start, and the user missed it.
 */
const EDGE: Record<TimeAxis, Record<'start' | 'end', { zone: string; pill: string }>> = {
  y: {
    start: { zone: 'inset-x-0 -top-1 h-2 cursor-ns-resize', pill: 'h-1.5 w-6' },
    end: { zone: 'inset-x-0 -bottom-1 h-2 cursor-ns-resize', pill: 'h-1.5 w-6' }
  },
  x: {
    start: { zone: 'inset-y-0 -left-1 w-2 cursor-ew-resize', pill: 'w-1.5 h-5' },
    end: { zone: 'inset-y-0 -right-1 w-2 cursor-ew-resize', pill: 'w-1.5 h-5' }
  }
};

/** Where the menu and the new times sit: beside a calendar block, under and over a strip's. */
const MENU_AT: Record<TimeAxis, string> = { y: 'left-full top-0 ml-2', x: 'left-0 top-full mt-1' };
const TIMES_AT: Record<TimeAxis, string> = { y: 'left-0 bottom-full mb-1', x: 'left-1/2 -translate-x-1/2 bottom-full mb-1' };

export interface EntryBlockProps {
  log: WorklogDTO;
  axis: TimeAxis;
  /** Its accessible name: the task, its title and its times. */
  name: string;
  /** Where it is drawn, and how: the wrapper's place and the button's look. */
  style: React.CSSProperties;
  className?: string;
  /** Its lane among the entries of the same time, 0 the first. */
  column?: number;
  buttonClassName: string;
  selected: boolean;
  menuOpen: boolean;
  /** Its new times while a drag or the arrow keys change it, shown over it; null otherwise. */
  newTimes: string | null;
  /** Arrow keys have changed it and Enter has not saved it yet. */
  pending: boolean;
  providerName?: string;
  children: React.ReactNode;
  onPointerDown: (e: React.PointerEvent<HTMLElement>, gesture: EntryGesture) => void;
  onClick: () => void;
  onAction: (action: EntryAction) => void;
  onCloseMenu: () => void;
  onNudge: (gesture: EntryGesture, direction: 1 | -1) => void;
  /** The calendar's Left and Right: the same hours on another day. */
  onShiftDay?: (days: 1 | -1) => void;
  onSaveChange: () => void;
  onDropChange: () => void;
}

/**
 * One entry where it is drawn (2.1): the calendar's blocks and the day
 * strip's are this one component, so both edit an entry the same way. A
 * click selects it, with a handle on each edge; dragging moves it or an
 * edge; a click on it selected opens the row's actions. On the selected
 * block the arrows move it by five minutes, Shift + arrows its end and
 * Alt + arrows its start; Enter or leaving it saves, Escape drops the
 * change, Delete asks to delete it.
 */
export const EntryBlock: React.FC<EntryBlockProps> = ({
  log, axis, name, style, className = '', column = 0, buttonClassName, selected, menuOpen, newTimes, pending, providerName,
  children, onPointerDown, onClick, onAction, onCloseMenu, onNudge, onShiftDay, onSaveChange, onDropChange
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  useMenu(menuOpen, onCloseMenu, { root: rootRef, menu: menuRef, trigger: triggerRef });
  const later = axis === 'y' ? 'ArrowDown' : 'ArrowRight';
  const earlier = axis === 'y' ? 'ArrowUp' : 'ArrowLeft';

  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!selected) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      onAction('delete');
    } else if (e.key === 'Enter' && pending) {
      e.preventDefault();
      onSaveChange();
    } else if (e.key === 'Escape' && pending) {
      // Only the change: the selection stays for another try.
      e.preventDefault();
      e.stopPropagation();
      onDropChange();
    } else if (e.key === later || e.key === earlier) {
      e.preventDefault();
      onNudge(e.shiftKey ? 'end' : e.altKey ? 'start' : 'move', e.key === later ? 1 : -1);
    } else if (onShiftDay && !e.shiftKey && !e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      onShiftDay(e.key === 'ArrowRight' ? 1 : -1);
    }
  };

  const items = menuOpen ? entryMenuItems(log, onAction, providerName) : [];
  const item = 'block w-full text-left px-3 py-1.5 rounded-md';
  return (
    <div ref={rootRef} className={`absolute ${newTimes ? 'z-30' : selected ? 'z-20' : 'z-10'} ${className}`} style={style} data-column={column}>
      <button
        ref={triggerRef}
        type="button"
        aria-pressed={selected}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label={name}
        aria-keyshortcuts={selected ? 'ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Alt+ArrowUp Enter Escape Delete' : undefined}
        onPointerDown={e => onPointerDown(e, 'move')}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onBlur={() => { if (pending) onSaveChange(); }}
        className={`w-full h-full cursor-grab ${buttonClassName} ${selected ? 'ring-2 ring-focus' : ''}`}
      >
        {children}
      </button>
      {selected && (['start', 'end'] as const).map(edge => (
        <div
          key={edge}
          aria-hidden="true"
          data-handle={edge}
          className={`absolute flex items-center justify-center ${EDGE[axis][edge].zone}`}
          onPointerDown={e => onPointerDown(e, edge)}
        >
          <span className={`rounded bg-focus pointer-events-none ${EDGE[axis][edge].pill}`} />
        </div>
      ))}
      {newTimes && (
        <div
          role="status"
          className={`absolute ${TIMES_AT[axis]} z-40 whitespace-nowrap rounded border border-focus bg-dark-900 px-1.5 py-0.5 text-[11px] font-mono text-white pointer-events-none`}
        >
          {newTimes}
        </div>
      )}
      {menuOpen && (
        <div ref={menuRef} role="menu" aria-label={`Actions for ${log.taskKey ?? log.taskId}`} className={`absolute ${MENU_AT[axis]} z-40 w-44 rounded-lg border border-border-dark bg-dark-800 p-1 text-xs shadow-xl`}>
          {items.map(entry => (
            <button
              key={entry.label}
              type="button"
              role="menuitem"
              title={entry.title}
              onClick={() => { onCloseMenu(); entry.run(); }}
              className={`${item} ${entry.danger ? 'text-text-secondary hover:text-accent-red hover:bg-accent-red/10' : 'text-text-secondary hover:text-white hover:bg-dark-700'}`}
            >
              {entry.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
