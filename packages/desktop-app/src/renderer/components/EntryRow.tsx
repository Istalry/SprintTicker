import React, { useState } from 'react';
import { WorklogDTO } from '../../shared/dtos';
import { StateWord } from '../../shared/words';
import { formatHoursMinutes, formatHoursAndMinutes } from '../utils/formatters';
import { EntryAction, EntryMenu } from './EntryActions';
import { InlineRename } from './InlineRename';
import { SyncBadge } from './SyncBadge';
import { TaskPageButton } from './TaskPageButton';

/** One cell's padding, for every entries table. */
export const ENTRY_CELL = 'py-2.5 px-3';

/** The badge of an interruption's entry still to place. */
const TO_PLACE_BADGE = 'px-1.5 py-0.5 border rounded text-[10px] text-accent-amber border-accent-amber/40';

/** Task, Note, Time, Started, the provider's name, and ⋯: Today's and History's columns. */
export const EntriesHead: React.FC<{ providerName: string }> = ({ providerName }) => (
  <thead>
    <tr className="border-b border-border-dark text-text-secondary text-xs">
      <th className={`${ENTRY_CELL} font-semibold`}>Task</th>
      <th className={`${ENTRY_CELL} font-semibold`}>Note</th>
      <th className={`${ENTRY_CELL} font-semibold`}>Time</th>
      <th className={`${ENTRY_CELL} font-semibold`}>Started</th>
      <th className={`${ENTRY_CELL} font-semibold`}>{providerName || 'Sent'}</th>
      <th className={ENTRY_CELL}><span className="sr-only">Actions</span></th>
    </tr>
  </thead>
);

/** A click on one of these in a row is theirs, not a selection of the row. */
const OWN_CLICK = 'button, a, input, textarea, [role="menu"]';

/**
 * One entry (S5, S14): ⚡ for time that started as an interruption, its
 * task's key and title -- as End my day and the week write it, so an
 * entry reads the same everywhere (2.1) -- the note the provider shows,
 * or a dash, where it stands there, and ⋯ for
 * Correct, ↳ Move and Delete. Ad-hoc work is renamed from ⋯ when
 * `onRename` is given: a pencil on the note read as a way to edit the
 * entry (2.1). With `onSelect`, a click on the row selects it, and History's
 * strip shows the same entry selected.
 */
export const EntryRow: React.FC<{
  log: WorklogDTO;
  onAction: (action: EntryAction) => void;
  onRename?: (name: string) => Promise<void>;
  /** The provider's name, for "Keep off Jira" on a refused entry. */
  providerName?: string;
  selected?: boolean;
  onSelect?: () => void;
}> = ({ log, onAction, onRename, providerName, selected = false, onSelect }) => {
  // Counted rather than flagged, so each Rename opens the field afresh.
  const [renaming, setRenaming] = useState(0);
  const rename = log.adHoc && onRename && log.taskTitle ? onRename : undefined;
  // The note alone: ad-hoc work's comment is its name, already in Task.
  const note = log.comment && log.comment !== log.taskTitle ? log.comment : null;
  const tone = selected
    ? 'bg-select outline outline-1 -outline-offset-1 outline-focus'
    : log.fromInterruption
    ? 'bg-accent-amber/5 hover:bg-accent-amber/10'
    : 'hover:bg-dark-700/50';
  return (
    <tr
      data-selected={selected || undefined}
      onClick={onSelect ? e => { if (!(e.target as HTMLElement).closest(OWN_CLICK)) onSelect(); } : undefined}
      className={`transition-colors ${onSelect ? 'cursor-pointer' : ''} ${tone}`}
    >
      <td className={`${ENTRY_CELL} text-text-primary`}>
        <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1">
          {log.fromInterruption && <span title="Started as an interruption" className="text-accent-amber"><span aria-hidden="true">⚡</span><span className="sr-only">Started as an interruption:</span></span>}
          <span className="font-mono font-bold whitespace-nowrap">{log.taskKey ?? log.taskId}</span>
          {rename && renaming > 0 && log.taskTitle ? (
            <InlineRename
              key={renaming}
              title={log.taskTitle}
              ownerId={log.taskId}
              startEditing
              onRename={rename}
              onClose={() => setRenaming(0)}
              className="text-text-primary"
              inputClassName="bg-dark-800 border border-focus rounded px-2 py-0.5 text-white outline-none"
            />
          ) : (
            log.taskTitle && <span>{log.taskTitle}</span>
          )}
          {log.hasTaskPage && <TaskPageButton taskId={log.taskId} taskKey={log.taskKey ?? log.taskId} />}
          {log.unsorted && <span className={TO_PLACE_BADGE} title="An interruption not placed on a task yet.">{StateWord.TO_PLACE}</span>}
        </span>
      </td>
      <td className={`${ENTRY_CELL} ${note ? 'text-text-primary' : 'text-text-secondary'}`}>
        {note ?? <><span aria-hidden="true">—</span><span className="sr-only">No note</span></>}
      </td>
      <td className={`${ENTRY_CELL} font-mono text-text-primary font-bold whitespace-nowrap`}>{formatHoursAndMinutes(log.durationSeconds)}</td>
      <td className={`${ENTRY_CELL} text-xs text-text-secondary font-mono`}>{formatHoursMinutes(new Date(log.startedAtUtc))}</td>
      <td className={ENTRY_CELL}><SyncBadge log={log} /></td>
      <td className={`${ENTRY_CELL} text-right`}>
        <EntryMenu log={log} onAction={onAction} providerName={providerName} onRename={rename ? () => setRenaming(n => n + 1) : undefined} />
      </td>
    </tr>
  );
};
