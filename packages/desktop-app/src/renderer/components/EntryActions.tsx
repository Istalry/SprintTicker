import React, { useEffect, useState } from 'react';
import { WorklogDTO } from '../../shared/dtos';
import { closedWeekWarning, isInClosedWeek } from '../../shared/closed-week';
import { formatHoursMinutes, ipcErrorMessage } from '../utils/formatters';
import { useProviderCapabilities } from '../hooks/useProviderCapabilities';
import { EditWorklogModal } from './EditWorklogModal';
import { SPLIT_MIN_SECONDS, SplitWorklogDialog } from './SplitWorklogDialog';
import { TaskPicker } from './TaskPicker';
import { ConfirmDialog } from './ConfirmPanel';
import { RowMenu, RowMenuItem } from './RowMenu';
import { keepOffLabel, Verb } from '../../shared/words';

export type EntryAction = 'edit' | 'split' | 'move' | 'delete' | 'keep-off';

interface Moving {
  worklogIds: string[];
  label: string;
}

/**
 * Correct, Split in two, Move and Delete on an entry, with their dialogs: History's rows
 * and Today's (P8e) share this, so the closed-week warning and the move's
 * one-after-another rule live once.
 *
 * `sameDay` is the day's entries, which a correction checks for overlaps;
 * `onChanged` runs after anything changed, to read the day again.
 */
export function useEntryActions(sameDay: WorklogDTO[], onChanged: () => void) {
  const [editing, setEditing] = useState<{ worklog: WorklogDTO; mode: 'edit' | 'delete' } | null>(null);
  // Split in two (S16c), from the entry's menu or from Correct.
  const [splitting, setSplitting] = useState<WorklogDTO | null>(null);
  const [moving, setMoving] = useState<Moving | null>(null);
  // A move of closed-week time, waiting for the user to say go on.
  const [askingMove, setAskingMove] = useState<Moving | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [lastWeekClosed, setLastWeekClosed] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const { providerName } = useProviderCapabilities();

  useEffect(() => {
    let current = true;
    const read = window.electronAPI?.getLastWeekClosed;
    if (!read) return undefined;
    read().then(
      monday => { if (current) setLastWeekClosed(monday); },
      err => console.error('[EntryActions] Failed to read the last week closed:', err)
    );
    return () => { current = false; };
  }, [revision]);

  const changed = () => {
    setRevision(r => r + 1);
    onChanged();
  };

  /** Opens the picker for these entries -- after asking, when any is closed-week time. */
  const startMove = (logs: WorklogDTO[], label: string) => {
    const request = { worklogIds: logs.map(log => log.id), label };
    if (logs.some(log => isInClosedWeek(log.startedAtUtc, lastWeekClosed))) setAskingMove(request);
    else setMoving(request);
  };

  /**
   * Moves the entries to the task picked, one after the other: each is its
   * own deletion and send. A refusal stops there and is shown; the ones
   * moved before it stay moved. New own work is made by the first move, and
   * the others follow it there rather than each making its own.
   */
  const moveTo = async (worklogIds: string[], target: string | { ownTitle: string; ownProject?: string }) => {
    setMoving(null);
    setMoveError(null);
    let to = target;
    try {
      for (const id of worklogIds) to = (await window.electronAPI.moveWorklog(id, to)).taskId;
    } catch (err) {
      setMoveError(ipcErrorMessage(err));
    } finally {
      changed();
    }
  };

  /** Keeps a refused entry off its provider (P11c): local time on its task, undoable. */
  const keepOff = (log: WorklogDTO) => {
    setMoveError(null);
    window.electronAPI.keepWorklogOff(log.id).then(
      () => changed(),
      err => setMoveError(ipcErrorMessage(err))
    );
  };

  const run = (log: WorklogDTO, action: EntryAction) => {
    if (action === 'move') startMove([log], log.taskTitle ?? log.taskKey ?? log.taskId);
    else if (action === 'keep-off') keepOff(log);
    else if (action === 'split') setSplitting(log);
    else setEditing({ worklog: log, mode: action });
  };

  const dialogs = (
    <>
      {askingMove && (
            <ConfirmDialog
              title="Move time from a closed week?"
              message={<><strong className="text-white">{askingMove.label}</strong>. {closedWeekWarning(providerName)}</>}
              confirmLabel="Choose a task"
              cancelLabel="Cancel"
              onConfirm={() => { setMoving(askingMove); setAskingMove(null); }}
              onCancel={() => setAskingMove(null)}
            />
      )}

      <TaskPicker
        isOpen={moving !== null}
        mode="move"
        ownWork
        subtitle={moving ? `${moving.label}: its time goes to the task you pick` : undefined}
        onClose={() => setMoving(null)}
        onPick={picked => {
          if (!moving) return;
          if (picked.task) void moveTo(moving.worklogIds, picked.task.id);
          else if (picked.ownTitle) void moveTo(moving.worklogIds, { ownTitle: picked.ownTitle, ...(picked.ownProject ? { ownProject: picked.ownProject } : {}) });
        }}
      />

      {editing && (
        <EditWorklogModal
          key={`${editing.worklog.id}-${editing.mode}`}
          worklog={editing.worklog}
          mode={editing.mode}
          sameDay={sameDay}
          lastWeekClosed={lastWeekClosed}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            changed();
          }}
          onSplit={() => {
            setSplitting(editing.worklog);
            setEditing(null);
          }}
        />
      )}

      {splitting && (
        <SplitWorklogDialog
          key={splitting.id}
          worklog={splitting}
          lastWeekClosed={lastWeekClosed}
          onClose={() => setSplitting(null)}
          onDone={() => {
            setSplitting(null);
            changed();
          }}
        />
      )}
    </>
  );

  return { run, startMove, dialogs, moveError, providerName };
}

/**
 * An entry's actions, in one order wherever it is drawn: the row's ⋯, and
 * the menu of a block selected in the calendar or the day's strip (2.1).
 * Correct, Rename (ad-hoc work, where the row can name it), Split in two,
 * ↳ Move, Keep off on one its provider refused (P11c), Delete.
 */
export function entryMenuItems(
  log: WorklogDTO,
  onAction: (action: EntryAction) => void,
  providerName = '',
  onRename?: () => void
): RowMenuItem[] {
  return [
    { label: 'Correct…', run: () => onAction('edit') },
    ...(onRename ? [{ label: 'Rename…', run: onRename, title: 'Name this work' }] : []),
    ...(log.durationSeconds >= SPLIT_MIN_SECONDS ? [{ label: 'Split in two…', run: () => onAction('split') }] : []),
    { label: `↳ ${Verb.MOVE}…`, run: () => onAction('move') },
    ...(log.syncState === 'refused' ? [{ label: keepOffLabel(providerName), run: () => onAction('keep-off') }] : []),
    { label: 'Delete…', run: () => onAction('delete'), danger: true }
  ];
}

/**
 * ⋯ on an entry (S5). Split was only a quiet link inside Correct, and a
 * user looking for it never found it (2.0.1); Rename was a pencil on the
 * note, which read as a way to edit the entry (2.1).
 */
export const EntryMenu: React.FC<{ log: WorklogDTO; onAction: (action: EntryAction) => void; providerName?: string; onRename?: () => void }> = ({
  log,
  onAction,
  providerName = '',
  onRename
}) => {
  const name = `${log.taskKey ?? log.taskId} at ${formatHoursMinutes(new Date(log.startedAtUtc))}`;
  return <RowMenu name={name} menuName={`Entry ${name}`} items={entryMenuItems(log, onAction, providerName, onRename)} />;
};
