import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, Plus } from 'lucide-react';
import type { ActiveSessionDTO } from '../../shared/dtos';
import { OPEN_TASKS_SHOWN, openTaskName, SessionAction, TaskDuringInterruption } from '../../shared/open-tasks';
import { ALONGSIDE, MAKE_MAIN, START_ALONGSIDE, StateWord, Verb, WaitWord } from '../../shared/words';
import { triggerDesktopConfetti } from '../utils/confetti-fx';
import { formatSeconds } from '../utils/formatters';
import { StopMenu } from './StopMenu';

export interface OpenTaskListProps {
  /** The open tasks beside the main one, the running ones first. */
  tasks: ActiveSessionDTO[];
  onAct: (task: ActiveSessionDTO, action: SessionAction) => void;
  onStartAlongside: () => void;
  /** Whether Done is offered for a task, and what it does there. */
  stopWords: (task: ActiveSessionDTO) => { offerDone: boolean; doneMeans: string };
}

const SMALL = 'flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold bg-dark-700 hover:bg-dark-600 text-white border-border-dark';
const QUIET = 'flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-semibold text-text-secondary hover:text-white hover:bg-dark-700';
/** State, name, time and actions; the actions take a line of their own in a narrow window. */
const ROW = 'grid items-center gap-x-3 gap-y-1.5 py-2 grid-cols-[84px_minmax(0,1fr)_88px] lg:grid-cols-[84px_minmax(0,1fr)_88px_auto]';

interface TaskRowsProps {
  label: string;
  heading: string;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  /** At the right of the heading: a button, or a line of help. */
  aside: React.ReactNode;
  tasks: ActiveSessionDTO[];
  /** How many show before the button for the rest. */
  shownFirst: number;
  /** What a task that is not running is called: held by the interruption, or paused by the user. */
  stateOf: (task: ActiveSessionDTO) => string;
  controls: (task: ActiveSessionDTO) => React.ReactNode;
}

/** A row's buttons. As wide as "Keep running" at least, so the times line up whatever each row offers. */
const Controls: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className={`${children ? 'flex' : 'hidden lg:flex'} col-span-3 lg:col-span-1 lg:min-w-[7.5rem] items-center justify-end gap-2`}>{children}</span>
);

/** The list under the session card: a state, a name, a time and its buttons for each task. */
const TaskRows: React.FC<TaskRowsProps> = ({ label, heading, headingRef, aside, tasks, shownFirst, stateOf, controls }) => {
  const [all, setAll] = useState(false);
  const hidden = tasks.length - shownFirst;
  const shown = all ? tasks : tasks.slice(0, shownFirst);
  return (
    <section aria-label={label} className="border-t border-border-dark pt-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
        <h4 ref={headingRef} tabIndex={-1} className="text-sm font-bold text-white whitespace-nowrap focus:outline-none">{heading} <span className="font-normal text-text-secondary">· {tasks.length}</span></h4>
        {aside}
      </div>
      <ul className="mt-1 divide-y divide-border-dark">
        {shown.map(task => {
          const tracking = task.status === 'TRACKING';
          return (
            <li key={task.sessionId} className={ROW}>
              <span className={`text-xs font-semibold whitespace-nowrap ${tracking ? 'text-accent-green' : 'text-accent-amber'}`}>
                <span aria-hidden="true">{tracking ? '●' : '❚❚'}</span> {stateOf(task)}
              </span>
              <span className="text-sm text-white truncate" title={`${task.taskKey} ${task.taskTitle}`}>
                <span className="font-mono font-bold">{task.taskKey}</span> {task.taskTitle}
              </span>
              <span className="text-sm font-bold font-mono tabular-nums text-right text-white">
                {formatSeconds(task.elapsedSeconds)}
              </span>
              <Controls>{controls(task)}</Controls>
            </li>
          );
        })}
      </ul>
      {hidden > 0 && (
        <button type="button" aria-expanded={all} onClick={() => setAll(current => !current)} className={QUIET}>
          {all ? 'Show less' : `Show ${hidden} more`}
        </button>
      )}
    </section>
  );
};

/**
 * Every open task while an interruption runs: which wait for it, and which
 * run on beside it. A task that waits has only "Keep running", and a kept one
 * only Pause; one the user had paused before has neither -- the interruption
 * did not pause it, so there is nothing here to take back.
 */
export const InterruptionTaskList: React.FC<{
  tasks: TaskDuringInterruption[];
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onSetWaits: (task: ActiveSessionDTO, waits: boolean) => void;
}> = ({ tasks, headingRef, onSetWaits }) => {
  const is = new Map(tasks.map(row => [row.task.sessionId, row.is]));
  const any = (state: TaskDuringInterruption['is']) => tasks.some(row => row.is === state);
  return (
    <TaskRows
      label={WaitWord.YOUR_TASKS}
      heading={WaitWord.YOUR_TASKS}
      headingRef={headingRef}
      aside={
        <span className="text-xs text-text-secondary">
          {any('waiting')
            ? `The ones that wait run again when you press ${Verb.STOP}.`
            : any('running')
            ? 'None waits. The interruption runs alongside.'
            : `Paused before the interruption: ${Verb.STOP} leaves it so.`}
        </span>
      }
      tasks={tasks.map(row => row.task)}
      shownFirst={OPEN_TASKS_SHOWN}
      stateOf={task => ({ waiting: WaitWord.WAITING, running: StateWord.RUNNING, paused: StateWord.PAUSED })[is.get(task.sessionId)!]}
      controls={task => {
        const state = is.get(task.sessionId);
        if (state === 'paused') return null;
        const waits = state === 'waiting';
        const name = openTaskName(task);
        return (
          <button
            type="button"
            aria-label={waits ? `Keep ${name} running` : `${Verb.PAUSE} ${name}`}
            title={waits
              ? `${name} also counts the time since the interruption began`
              : `${name} waits from now, and runs again when you press ${Verb.STOP}`}
            onClick={() => onSetWaits(task, !waits)}
            className={SMALL}
          >
            {waits ? <Play className="w-3.5 h-3.5" aria-hidden="true" /> : <Pause className="w-3.5 h-3.5" aria-hidden="true" />}
            <span>{waits ? WaitWord.KEEP_RUNNING : Verb.PAUSE}</span>
          </button>
        );
      }}
    />
  );
};

/**
 * The tasks timed beside the main one, under its card: each with its own
 * time, Pause, Stop ▾ and "Make main". Five open tasks show, the main one
 * counted, then a button for the rest, so the card never fills the window.
 */
export const OpenTaskList: React.FC<OpenTaskListProps> = ({ tasks, onAct, onStartAlongside, stopWords }) => {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  // An action asked here can take its button away: a stop its whole row, and
  // "Make main" the row it raises. The focus then goes to the list's name
  // instead of the top of the page.
  const actedHere = useRef(false);
  const ids = tasks.map(task => task.sessionId).join(' ');
  useEffect(() => {
    if (!actedHere.current) return;
    actedHere.current = false;
    if (document.activeElement === document.body) headingRef.current?.focus();
  }, [ids]);
  const act = (task: ActiveSessionDTO, action: SessionAction) => {
    actedHere.current = action !== 'pause' && action !== 'resume';
    onAct(task, action);
  };

  return (
    <TaskRows
      label="Tasks running alongside"
      heading={ALONGSIDE}
      headingRef={headingRef}
      aside={
        <button type="button" onClick={onStartAlongside} title="Start another task; nothing stops" className={`${SMALL} ml-auto`}>
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{START_ALONGSIDE}…</span>
        </button>
      }
      tasks={tasks}
      shownFirst={OPEN_TASKS_SHOWN - 1}
      stateOf={task => (task.status === 'TRACKING' ? StateWord.RUNNING : StateWord.PAUSED)}
      controls={task => {
        const tracking = task.status === 'TRACKING';
        const { offerDone, doneMeans } = stopWords(task);
        return (
          <>
            <button
              type="button"
              aria-label={`${tracking ? Verb.PAUSE : Verb.RESUME} ${task.taskKey}`}
              onClick={() => act(task, tracking ? 'pause' : 'resume')}
              className={SMALL}
            >
              {tracking ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{tracking ? Verb.PAUSE : Verb.RESUME}</span>
            </button>
            <StopMenu
              compact
              othersContinue
              session={task}
              offerDone={offerDone}
              doneMeans={doneMeans}
              onComplete={(_comment, markDone) => act(task, markDone ? 'done' : 'stop')}
              onDiscard={() => act(task, 'discard')}
              onDoneCelebrate={triggerDesktopConfetti}
            />
            <button
              type="button"
              aria-label={`${MAKE_MAIN}: ${task.taskKey}`}
              title="Show it in the big card, on the bar and on the Stream Deck"
              onClick={() => act(task, 'main')}
              className={QUIET}
            >
              {MAKE_MAIN}
            </button>
          </>
        );
      }}
    />
  );
};
