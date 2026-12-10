import React, { useRef, useState } from 'react';
import { useModal } from '../hooks/useModal';
import type { TaskDTO } from '../../shared/dtos';
import type { InterruptionSource, InterruptionToPlaceDTO } from '../../shared/interruption';
import { localDateKey } from '../../shared/local-date';
import { closedWeekWarning, isInClosedWeek } from '../../shared/closed-week';
import { KEEP_AS_OWN_ENTRY, Verb, keepAsOwnEntryMeaning } from '../../shared/words';
import { formatHoursMinutes, formatDay, formatHoursAndMinutes, ipcErrorMessage } from '../utils/formatters';
import { DISMISS_BUTTON } from './button-classes';
import { TaskPicker } from './TaskPicker';
import { ConfirmDialog } from './ConfirmPanel';

/** Where an unnamed one was started, said beside it: the place helps recall it. */
const STARTED_FROM: Partial<Record<InterruptionSource, string>> = {
  mini: 'from the mini timer',
  tray: 'from the tray',
  bar: 'from the bar',
  deck: 'from the Stream Deck',
  shortcut: 'from the shortcut'
};

/** What one row is set to: a task, or kept off the provider. Unset rows are left. */
type Choice = { kind: 'task'; task: TaskDTO } | { kind: 'off' };

export interface PlaceInterruptionsDialogProps {
  /** The interruptions waiting, in the list's order. */
  waiting: InterruptionToPlaceDTO[];
  providerName: string;
  /** No provider receives time (This computer): keeping one is not "never sent". */
  localOnly?: boolean;
  /** Fills its own small window (the Place window after a Stop) instead of floating over the dashboard. */
  asWindow?: boolean;
  /** The Monday of the last week closed, for the closed-week question. */
  lastWeekClosed: string | null;
  onClose: () => void;
  /** A refusal from main, said by the list under it. */
  onError: (message: string) => void;
}

/**
 * Placing interruptions, one row at a time (redesign P7c, S12b): one or
 * several -- Today's ↳ Place…, Place all, and the Place window a Stop opens
 * (2026-11-12). Each row has its own choice, made in the place picker:
 * Starred first, then Recent with the tasks just chosen above, so a talk
 * that came back is one click from its first part. Nothing is chosen until
 * the user clicks, and a row left unchosen stays to place. Every row can be
 * named here (2026-11-12: placing without naming read as the only way) --
 * the provider would otherwise show "Interruption 14:02" as the entry's note
 * -- and a name typed is kept whether or not the row is placed.
 *
 * Mounted only while open, so every opening starts with nothing chosen.
 */
export const PlaceInterruptionsDialog: React.FC<PlaceInterruptionsDialogProps> = ({
  waiting,
  providerName,
  localOnly = false,
  asWindow = false,
  lastWeekClosed,
  onClose,
  onError
}) => {
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [choosing, setChoosing] = useState<InterruptionToPlaceDTO | null>(null);
  // The tasks chosen, the latest first: the picker lists them first.
  const [justChosen, setJustChosen] = useState<TaskDTO[]>([]);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const chosen = waiting.filter(item => choices[item.id]);
  const total = waiting.reduce((sum, item) => sum + item.durationSeconds, 0);
  const chosenSeconds = chosen.reduce((sum, item) => sum + item.durationSeconds, 0);
  const today = localDateKey();

  const choose = (item: InterruptionToPlaceDTO, choice: Choice): void => {
    setChoices(current => ({ ...current, [item.id]: choice }));
    if (choice.kind === 'task') {
      setJustChosen(current => [choice.task, ...current.filter(t => t.id !== choice.task.id)]);
    }
  };

  /** The one before it in its run, while it is still here to name: "after 'Call with Marc'". */
  const before = (item: InterruptionToPlaceDTO): InterruptionToPlaceDTO | undefined =>
    item.index > 1
      ? waiting
          .filter(o => o.ofRun === item.ofRun && o.index === item.index - 1 && o.interruptedTaskKey === item.interruptedTaskKey
            && o.endedAtUtc <= item.startedAtUtc)
          .sort((a, b) => b.endedAtUtc.localeCompare(a.endedAtUtc))[0]
      : undefined;

  const nameOf = (item: InterruptionToPlaceDTO): string => names[item.id]?.trim() || item.title;

  /** Every name typed and changed, placed or not: a name is never lost to Close. */
  const saveNames = async (): Promise<void> => {
    for (const item of waiting) {
      const name = names[item.id]?.trim();
      if (name && name !== item.title) await window.electronAPI.renameInterruption(item.id, name);
    }
  };

  const close = (): void => {
    saveNames().catch(err => onError(ipcErrorMessage(err))).finally(onClose);
  };

  const place = async (): Promise<void> => {
    setBusy(true);
    const api = window.electronAPI;
    try {
      // Names first: the entry's note is the name when it is placed.
      await saveNames();
      const byTask = new Map<string, string[]>();
      for (const item of chosen) {
        const choice = choices[item.id];
        if (choice.kind === 'task') byTask.set(choice.task.id, [...(byTask.get(choice.task.id) ?? []), item.id]);
      }
      for (const [taskId, ids] of byTask) {
        await (ids.length === 1 ? api.placeInterruption(ids[0], taskId) : api.placeInterruptions(ids, taskId));
      }
      for (const item of chosen) {
        if (choices[item.id].kind === 'off') await api.keepInterruptionOff(item.id);
      }
      onClose();
    } catch (err) {
      // What went through stays done; main sends the list that is left.
      onError(ipcErrorMessage(err));
      onClose();
    }
  };

  const confirmPlace = (): void => {
    if (chosen.some(item => isInClosedWeek(item.startedAtUtc, lastWeekClosed))) setAsking(true);
    else void place();
  };

  const panelRef = useRef<HTMLDivElement | null>(null);
  useModal(panelRef, () => { if (!choosing) close(); });

  return (
    <div className={asWindow
      ? 'fixed inset-0 z-50 flex select-none'
      : 'fixed inset-0 z-50 flex items-center justify-center bg-dark-900/80 backdrop-blur-sm p-4 select-none'}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={waiting.length === 1 ? `${Verb.PLACE} ${waiting[0].title}` : `${Verb.PLACE} ${waiting.length} interruptions`}
        className={asWindow
          ? 'w-full h-full bg-dark-800 overflow-hidden flex flex-col'
          : 'w-full max-w-2xl max-h-[85vh] bg-dark-800 border border-border-dark rounded-xl shadow-2xl overflow-hidden flex flex-col'}
      >
        <div className="px-5 pt-4 pb-3 border-b border-border-dark">
          <h2 className="text-sm font-bold text-white">
            {waiting.length === 1
              ? <>{Verb.PLACE} &ldquo;{nameOf(waiting[0])}&rdquo; · {formatHoursAndMinutes(total)}</>
              : <>{Verb.PLACE} {waiting.length} interruptions · {formatHoursAndMinutes(total)}</>}
          </h2>
          <p className="text-[11px] text-text-secondary mt-1">
            Name {waiting.length === 1 ? 'it' : 'each'} and choose a task, or keep {waiting.length === 1 ? 'it' : 'one'} as its own entry. Leave {waiting.length === 1 ? 'it' : 'one'}, and it waits on Today.
          </p>
        </div>

        <div className="overflow-y-auto px-5 py-3 space-y-1.5">
          {waiting.map(item => {
            const dateKey = localDateKey(new Date(item.startedAtUtc));
            const when = dateKey === today
              ? formatHoursMinutes(new Date(item.startedAtUtc))
              : `${formatDay(dateKey)} ${formatHoursMinutes(new Date(item.startedAtUtc))}`;
            const previous = before(item);
            const choice = choices[item.id];
            const unnamed = item.name === null;
            return (
              <div key={item.id} className="flex items-start justify-between gap-3 py-2 px-3 bg-dark-900/60 border border-border-dark rounded-lg text-xs">
                <div className="min-w-0 flex-1 space-y-1">
                  <input
                    aria-label={`Name ${item.title}`}
                    value={names[item.id] ?? (unnamed ? '' : item.title)}
                    onChange={e => setNames(current => ({ ...current, [item.id]: e.target.value }))}
                    placeholder={choice?.kind === 'task'
                      ? `What was it? Sent as the note on ${choice.task.key}`
                      : `${item.title} — what was it?`}
                    className="w-full bg-dark-800 border border-border-field focus:border-focus rounded px-2 py-1 font-bold text-white outline-none"
                  />
                  <div className="text-[10px] text-text-secondary truncate">
                    {when} · {formatHoursAndMinutes(item.durationSeconds)}
                    {item.interruptedTaskKey && <> · during <span className="font-mono">{item.interruptedTaskKey}</span></>}
                    {previous ? <> · after &ldquo;{nameOf(previous)}&rdquo;</> : item.ofRun > 1 && <> · {item.index} of {item.ofRun}</>}
                    {unnamed && STARTED_FROM[item.source] && <> · {STARTED_FROM[item.source]}</>}
                  </div>
                </div>
                <button
                  type="button"
                  aria-label={`Choose a task for ${nameOf(item)}`}
                  onClick={() => setChoosing(item)}
                  className={`shrink-0 max-w-[45%] truncate px-2.5 py-1 rounded-lg border border-border-field text-left ${
                    choice ? 'text-white' : 'text-text-secondary'
                  } hover:border-focus`}
                >
                  {choice?.kind === 'task'
                    ? <><span className="font-mono">{choice.task.key}</span> {choice.task.title} ▾</>
                    : choice?.kind === 'off' ? `${KEEP_AS_OWN_ENTRY} ▾` : 'Choose a task ▾'}
                </button>
              </div>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-border-dark">
          <span id="place-progress" className="text-[11px] text-text-secondary">
            {chosen.length === 0 ? 'Choose a task for each' : `${chosen.length} chosen`} · {waiting.length - chosen.length} left
          </span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={close} className={DISMISS_BUTTON}>
              {asWindow ? 'Later' : 'Close'}
            </button>
            <button
              type="button"
              disabled={chosen.length === 0 || busy}
              onClick={confirmPlace}
              aria-describedby={chosen.length === 0 ? 'place-progress' : undefined}
              // The main button only once it can place (2.1): a grey fill
              // reading "choose a task for each" was an instruction on a
              // button that could not be pressed. What to do is beside it.
              className={`px-3 py-1.5 text-xs font-bold rounded-lg ${chosen.length === 0
                ? 'border border-border-dark text-text-secondary disabled:opacity-60'
                : 'bg-primary text-dark-900 hover:bg-primary/90 disabled:opacity-40'}`}
            >
              {chosen.length === 0 ? Verb.PLACE : `${Verb.PLACE} ${chosen.length} · ${formatHoursAndMinutes(chosenSeconds)}`}
            </button>
          </div>
        </div>
      </div>

      <TaskPicker
        isOpen={choosing !== null}
        mode="place"
        title={choosing ? `${Verb.PLACE} "${nameOf(choosing)}" on a task` : undefined}
        subtitle="Chosen for this row only. Nothing is sent until you place the ones chosen."
        justChosen={justChosen}
        onClose={() => setChoosing(null)}
        onPick={picked => { if (choosing && picked.task) choose(choosing, { kind: 'task', task: picked.task }); }}
        onKeepOff={choosing ? () => choose(choosing, { kind: 'off' }) : undefined}
        keepOffMeaning={keepAsOwnEntryMeaning(providerName, localOnly)}
      />

      {asking && (
            <ConfirmDialog
              title={chosen.length === 1 ? `${Verb.PLACE} "${nameOf(chosen[0])}"?` : `${Verb.PLACE} ${chosen.length} interruptions?`}
              message={closedWeekWarning(providerName)}
              confirmLabel={`${Verb.PLACE} anyway`}
              onConfirm={() => { setAsking(false); void place(); }}
              onCancel={() => setAsking(false)}
            />
      )}
    </div>
  );
};
