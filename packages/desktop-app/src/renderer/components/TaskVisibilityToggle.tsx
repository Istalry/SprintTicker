import React from 'react';
import { WhoseWord } from '../../shared/words';
import { User } from 'lucide-react';
import { TaskVisibility, ownerLabel } from '../../shared/task-visibility';
import { TaskDTO } from '../../shared/dtos';
import { TaskOwnership } from '../../shared/task-ownership';

interface TaskVisibilityToggleProps {
  visibility: TaskVisibility;
  onChange: (visibility: TaskVisibility) => void;
  /** How many tasks of the list on screen the setting hides, when there is one. */
  hiddenCount?: number;
}

const PILL = 'rounded-full border px-2.5 py-1 text-[11px]';
const PILL_ON = 'border-focus/40 bg-select text-text-primary';
const PILL_OFF = 'border-border-dark text-text-secondary hover:text-text-primary';

/**
 * Whose tasks the lists show, as chips in Tasks and in the task picker
 * alike (2.1): the picker had checkboxes and Tasks chips for the one
 * setting. Mine is always on, so it is shown, never pressed. Beside the
 * list's count of what they hide, so a short list does not read as tasks
 * lost.
 */
export const TaskVisibilityToggle: React.FC<TaskVisibilityToggleProps> = ({ visibility, onChange, hiddenCount = 0 }) => (
  <div role="group" aria-label="Whose tasks" className="flex items-center gap-1 select-none"
    title="Your own tasks are always listed. The bar's own picker follows the same setting.">
    <span className={`${PILL} ${PILL_ON}`}>✓ {WhoseWord.MINE}</span>
    {([['unassigned', WhoseWord.UNASSIGNED], ['others', WhoseWord.TEAMMATES]] as const).map(([field, label]) => (
      <button key={field} type="button" aria-pressed={visibility[field]}
        onClick={() => onChange({ ...visibility, [field]: !visibility[field] })}
        className={`${PILL} ${visibility[field] ? PILL_ON : PILL_OFF}`}>
        {visibility[field] ? '✓ ' : ''}{label}
      </button>
    ))}
    {hiddenCount > 0 && <span className="text-[11px] text-text-secondary">{hiddenCount} hidden</span>}
  </div>
);

/** Whose a task is, beside its key; nothing for the user's own. */
export const TaskOwnerBadge: React.FC<{ task: Pick<TaskDTO, 'ownership' | 'assigneeName'> }> = ({ task }) => {
  const label = ownerLabel(task);
  if (!label) return null;
  const free = task.ownership === TaskOwnership.UNASSIGNED;
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${
        free ? 'text-accent-amber border-accent-amber/40 bg-accent-amber/10' : 'text-text-primary border-focus/40 bg-select'
      }`}
      data-testid="task-owner"
    >
      <User className="w-3 h-3" />
      {label}
    </span>
  );
};
