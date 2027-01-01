import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpToLine, Pause, Play, Square, X } from 'lucide-react';
import type { ActiveSessionDTO } from '../../shared/dtos';
import { openTaskName, SessionAction, TaskDuringInterruption } from '../../shared/open-tasks';
import { MINI_ICON_PX, MINI_LIST_MAX_PX, MINI_ROW_END_PX, MINI_TASK_ROW_PX } from '../../shared/mini-window';
import { finishNeedsConfirmation } from '../../shared/task-left';
import { formatHoursAndMinutes } from '../../shared/time-format';
import { StateWord, Verb, WaitWord } from '../../shared/words';
import { formatSeconds } from '../utils/formatters';

type Step = 'choose' | 'discard' | 'finish';

const ICON = 'p-1.5 rounded-md text-text-secondary hover:text-white hover:bg-dark-700 transition-colors [-webkit-app-region:no-drag]';
const CHOICE = 'px-1.5 py-1 rounded-md text-[11px] font-bold whitespace-nowrap transition-colors [-webkit-app-region:no-drag]';
const QUIET = `${CHOICE} text-text-secondary hover:text-white hover:bg-dark-700`;

/** A task's row: its colour, its state when it does not run, its name; then its time and buttons. */
const MiniTaskRow: React.FC<{ task: ActiveSessionDTO; state?: string; rowEnd: number; children: React.ReactNode }> = ({
  task, state = StateWord.PAUSED, rowEnd, children
}) => {
  const tracking = task.status === 'TRACKING';
  return (
    <li className="flex items-center gap-3 border-t border-border-dark" style={{ height: MINI_TASK_ROW_PX, paddingRight: rowEnd }}>
      <span className={`self-stretch w-1.5 shrink-0 ${tracking ? 'bg-accent-green' : 'bg-accent-amber'}`} aria-hidden="true" />
      <span className="flex-1 min-w-0 truncate text-xs text-text-primary" title={`${task.taskKey} ${task.taskTitle}`}>
        {tracking
          ? <span className="font-mono font-bold">{task.taskKey}</span>
          : (
            <span className="text-[11px] font-bold text-accent-amber">
              <span aria-hidden="true">❚❚</span> {state} · <span className="font-mono">{task.taskKey}</span>
            </span>
          )}
        {' '}{task.taskTitle}
      </span>
      {children}
    </li>
  );
};

const MiniTime: React.FC<{ task: ActiveSessionDTO }> = ({ task }) => (
  <span className="text-sm font-bold font-mono tabular-nums text-white">{formatSeconds(task.elapsedSeconds)}</span>
);

/**
 * Every open task while an interruption runs, in the mini timer: which wait
 * and which run on, each with the one button that changes it, under the main
 * row's last one. A task the user had paused before has none.
 */
export const MiniInterruptionRows: React.FC<{
  tasks: TaskDuringInterruption[];
  listRef: React.RefObject<HTMLUListElement | null>;
  onSetWaits: (task: ActiveSessionDTO, waits: boolean) => void;
}> = ({ tasks, listRef, onSetWaits }) => (
  <ul
    ref={listRef}
    tabIndex={-1}
    aria-label={WaitWord.YOUR_TASKS}
    className="shrink-0 overflow-y-auto overflow-x-hidden focus:outline-none"
    style={{ maxHeight: MINI_LIST_MAX_PX }}
  >
    {tasks.map(({ task, is }) => {
      const waits = is === 'waiting';
      const name = openTaskName(task);
      const label = waits ? `Keep ${name} running` : `${Verb.PAUSE} ${name} until the interruption stops`;
      return (
        <MiniTaskRow key={task.sessionId} task={task} state={waits ? WaitWord.WAITING : StateWord.PAUSED} rowEnd={MINI_ROW_END_PX}>
          <MiniTime task={task} />
          {is === 'paused'
            ? <span className="shrink-0" style={{ width: MINI_ICON_PX }} />
            : (
              <button type="button" title={label} aria-label={label} className={ICON} onClick={() => onSetWaits(task, !waits)}>
                {waits ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
              </button>
            )}
        </MiniTaskRow>
      );
    })}
  </ul>
);

/**
 * The tasks timed beside the main one, in the mini timer: a row each, with
 * the same controls as in the window -- tasks are managed here, not on the
 * bar. Stop asks which end in the row itself, in the devices' order, as the
 * main row does: the window has no room for a menu.
 */
export const MiniTaskRows: React.FC<{
  tasks: ActiveSessionDTO[];
  onAct: (task: ActiveSessionDTO, action: SessionAction) => void;
  /**
   * How many buttons the main row has after its Stop. A row has one, so the
   * others are left empty: its Pause and Stop then sit under the main ones,
   * and never under Interrupt or Switch.
   */
  mainButtonsAfterStop: number;
}> = ({ tasks, onAct, mainButtonsAfterStop }) => {
  // Bound to its task: one that ends elsewhere takes the question with it.
  const [ending, setEnding] = useState<{ sessionId: string; step: Step } | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  /** The task whose Stop takes the focus back, once its question is put away. */
  const returnTo = useRef<string | null>(null);
  const actedHere = useRef(false);
  const ids = tasks.map(task => task.sessionId).join(' ');
  useEffect(() => {
    if (!actedHere.current) return;
    actedHere.current = false;
    // The row that had the focus is gone: the list keeps it, not the page.
    if (document.activeElement === document.body) listRef.current?.focus();
  }, [ids]);

  const act = (task: ActiveSessionDTO, action: SessionAction) => {
    actedHere.current = action !== 'pause' && action !== 'resume';
    setEnding(null);
    onAct(task, action);
  };
  const goBack = (task: ActiveSessionDTO) => {
    returnTo.current = task.sessionId;
    setEnding(null);
  };

  const controls = (task: ActiveSessionDTO): React.ReactNode => {
    const { sessionId, taskKey } = task;
    const step = ending?.sessionId === sessionId ? ending.step : null;
    const ask = (next: Step) => () => setEnding({ sessionId, step: next });
    const time = formatHoursAndMinutes(task.elapsedSeconds);
    // A key each: without one React reuses the last question's buttons, and the
    // answer meant to take the focus never gets it.
    if (step === 'choose') {
      return (
        <div key="choose" role="group" aria-label={`${Verb.STOP} ${taskKey}`} className="flex items-center gap-1">
          <span className="text-[11px] text-text-secondary whitespace-nowrap">{Verb.STOP} {time}:</span>
          <button type="button" title="Log the time and mark the task done" className={`${CHOICE} text-accent-green hover:bg-accent-green/15`} onClick={finishNeedsConfirmation(task) ? ask('finish') : () => act(task, 'done')}>
            {Verb.DONE}
          </button>
          <button type="button" title="Log the time; the task stays open" className={`${CHOICE} bg-primary text-dark-900 hover:bg-white`} onClick={() => act(task, 'stop')}>
            {Verb.STOP}
          </button>
          <button type="button" title="Keep nothing: no entry, nothing sent" className={`${CHOICE} text-text-secondary hover:text-accent-red hover:bg-accent-red/15`} onClick={ask('discard')}>
            {Verb.DISCARD}…
          </button>
          <button type="button" title="Keep timing" aria-label={`Keep timing ${taskKey}`} className={ICON} onClick={() => goBack(task)} autoFocus>
            <X className="w-4 h-4" />
          </button>
        </div>
      );
    }
    if (step === 'discard') {
      return (
        <div key="discard" role="alertdialog" aria-label={`${Verb.DISCARD} ${time} of ${taskKey}?`} className="flex items-center gap-1">
          <span className="text-[11px] text-accent-red font-bold whitespace-nowrap">{Verb.DISCARD} {time}?</span>
          <button type="button" title="Nothing kept, nothing sent; the other tasks continue" className={`${CHOICE} bg-accent-red-fill hover:bg-accent-red-fill-hover text-white`} onClick={() => act(task, 'discard')}>
            {Verb.DISCARD}
          </button>
          <button type="button" className={QUIET} onClick={ask('choose')} autoFocus>Keep it</button>
        </div>
      );
    }
    if (step === 'finish') {
      return (
        <div key="finish" role="alertdialog" aria-label={`${taskKey} is not yours: mark it done anyway?`} className="flex items-center gap-1">
          <span className="text-[11px] text-accent-amber font-bold whitespace-nowrap" title="Reassigned, closed or moved since you started it">Not yours. {Verb.DONE}?</span>
          <button type="button" className={`${CHOICE} bg-accent-green/90 hover:bg-accent-green text-dark-900`} onClick={() => act(task, 'done')}>Yes</button>
          <button type="button" className={QUIET} onClick={ask('choose')} autoFocus>No</button>
        </div>
      );
    }
    const tracking = task.status === 'TRACKING';
    return (
      <>
        <MiniTime task={task} />
        <div className="flex items-center">
          <button
            type="button"
            title={`${tracking ? Verb.PAUSE : Verb.RESUME} ${taskKey}`}
            aria-label={`${tracking ? Verb.PAUSE : Verb.RESUME} ${taskKey}`}
            className={ICON}
            onClick={() => act(task, tracking ? 'pause' : 'resume')}
          >
            {tracking ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
          </button>
          <button
            type="button"
            title={`${Verb.STOP} ${taskKey}: ${Verb.DONE}, ${Verb.STOP} or ${Verb.DISCARD}`}
            aria-label={`${Verb.STOP} ${taskKey}`}
            className={ICON}
            ref={button => {
              if (!button || returnTo.current !== sessionId) return;
              returnTo.current = null;
              button.focus();
            }}
            onClick={ask('choose')}
          >
            <Square className="w-4 h-4" />
          </button>
          <button
            type="button"
            title={`Make ${taskKey} the main task: in the first row, on the bar and on the Stream Deck`}
            aria-label={`Make ${taskKey} the main task`}
            className={ICON}
            onClick={() => act(task, 'main')}
          >
            <ArrowUpToLine className="w-4 h-4" />
          </button>
        </div>
      </>
    );
  };

  // The questions keep the same end, so a second click on Stop lands where it
  // always did: on Discard…, which asks again, and never on Done or Stop.
  const rowEnd = MINI_ROW_END_PX + (mainButtonsAfterStop - 1) * MINI_ICON_PX;
  return (
    <ul
      ref={listRef}
      tabIndex={-1}
      aria-label="Tasks running alongside"
      className="shrink-0 overflow-y-auto overflow-x-hidden focus:outline-none"
      style={{ maxHeight: MINI_LIST_MAX_PX }}
    >
      {tasks.map(task => (
        <MiniTaskRow key={task.sessionId} task={task} rowEnd={rowEnd}>{controls(task)}</MiniTaskRow>
      ))}
    </ul>
  );
};
