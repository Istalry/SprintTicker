import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, Plus } from 'lucide-react';
import type { ActiveSessionDTO } from '../../shared/dtos';
import { OPEN_TASKS_SHOWN, SessionAction } from '../../shared/open-tasks';
import { ALONGSIDE, MAKE_MAIN, START_ALONGSIDE, StateWord, Verb } from '../../shared/words';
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

/**
 * The tasks timed beside the main one, under its card: each with its own
 * time, Pause, Stop ▾ and "Make main". Five open tasks show, the main one
 * counted, then a button for the rest, so the card never fills the window.
 */
export const OpenTaskList: React.FC<OpenTaskListProps> = ({ tasks, onAct, onStartAlongside, stopWords }) => {
  const [all, setAll] = useState(false);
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

  const beside = OPEN_TASKS_SHOWN - 1;
  const hidden = tasks.length - beside;
  const shown = all ? tasks : tasks.slice(0, beside);

  return (
    <section aria-label="Tasks running alongside" className="border-t border-border-dark pt-4">
      <div className="flex items-center justify-between gap-3">
        <h4 ref={headingRef} tabIndex={-1} className="text-sm font-bold text-white focus:outline-none">{ALONGSIDE} <span className="font-normal text-text-secondary">· {tasks.length}</span></h4>
        <button type="button" onClick={onStartAlongside} title="Start another task; nothing stops" className={SMALL}>
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{START_ALONGSIDE}…</span>
        </button>
      </div>
      <ul className="mt-1 divide-y divide-border-dark">
        {shown.map(task => {
          const tracking = task.status === 'TRACKING';
          const { offerDone, doneMeans } = stopWords(task);
          return (
            <li key={task.sessionId} className={ROW}>
              <span className={`text-xs font-semibold whitespace-nowrap ${tracking ? 'text-accent-green' : 'text-accent-amber'}`}>
                <span aria-hidden="true">{tracking ? '●' : '❚❚'}</span> {tracking ? StateWord.RUNNING : StateWord.PAUSED}
              </span>
              <span className="text-sm text-white truncate" title={`${task.taskKey} ${task.taskTitle}`}>
                <span className="font-mono font-bold">{task.taskKey}</span> {task.taskTitle}
              </span>
              <span className="text-sm font-bold font-mono tabular-nums text-right text-white">
                {formatSeconds(task.elapsedSeconds)}
              </span>
              <span className="col-span-3 lg:col-span-1 flex items-center justify-end gap-2">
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
              </span>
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
