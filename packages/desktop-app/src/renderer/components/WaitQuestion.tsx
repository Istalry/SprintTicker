import React, { useEffect, useLayoutEffect, useRef } from 'react';
import type { WaitingTaskDTO } from '../../shared/interruption';
import { MINI_QUESTION_ROW_PX } from '../../shared/mini-window';
import { onlyThisWaits, Verb, WaitWord } from '../../shared/words';
import type { WhichWait } from '../hooks/useOpenTasks';
import { useAnnounce } from './LiveAnnouncer';

interface WaitQuestionProps {
  /** The tasks that wait until it is answered, the main one first. */
  waiting: WaitingTaskDTO[];
  /** The first of them is the main task. */
  firstIsMain: boolean;
  onAnswer: (answer: WhichWait) => void;
  /** Takes the focus once an answer given here has taken the buttons away. */
  returnFocusTo: React.RefObject<HTMLElement | null>;
  /** True when Interrupt was pressed in this window, whose button is now gone: the keyboard goes on from here. */
  askedHere?: React.RefObject<boolean>;
  /** One row, for the mini timer. */
  mini?: boolean;
}

const BIG = 'max-w-[18rem] truncate px-4 py-2.5 rounded-lg text-sm font-semibold border';
const SMALL = 'max-w-[9.5rem] truncate px-2 py-1 rounded-md text-[11px] font-bold border whitespace-nowrap [-webkit-app-region:no-drag]';
const PLAIN = 'bg-dark-700 hover:bg-dark-600 text-white border-border-field';
const FILLED = 'bg-primary hover:bg-primary/90 text-dark-900 border-primary';

/**
 * "Which tasks should wait?", in both windows once an interruption has begun
 * with several tasks running (the user's choice, 2026-12-30: after it starts).
 * It opens no window and takes the focus from nothing: only an Interrupt
 * pressed in this same window hands it over. The live region says it once.
 * Every task waits until it is answered, which the filled answer keeps.
 */
export const WaitQuestion: React.FC<WaitQuestionProps> = ({ waiting, firstIsMain, onAnswer, returnFocusTo, askedHere, mini = false }) => {
  useAnnounce('which-wait', `Interruption started. Every running task waits. ${WaitWord.QUESTION}`);
  const answered = useRef(false);
  const all = useRef<HTMLButtonElement | null>(null);
  // With the button itself, not after it: a key pressed in between was lost.
  useLayoutEffect(() => {
    if (askedHere?.current) all.current?.focus();
  }, [askedHere]);
  // The list keeps the focus a button here had, not the top of the page.
  useEffect(() => () => {
    if (answered.current && (document.activeElement === document.body || !document.activeElement)) returnFocusTo.current?.focus();
  }, [returnFocusTo]);

  const { name } = waiting[0];
  const only = onlyThisWaits(name, firstIsMain);
  const button = mini ? SMALL : BIG;
  const answer = (value: WhichWait) => () => {
    answered.current = true;
    onAnswer(value);
  };
  const answers = (
    <div className={`flex items-center ${mini ? 'gap-1.5' : 'flex-wrap gap-2'}`}>
      <button
        type="button"
        aria-label={WaitWord.NONE}
        title="No task pauses. The interruption runs alongside them, with no time lost"
        onClick={answer('none')}
        className={`${button} ${PLAIN}`}
      >
        {mini ? 'None' : WaitWord.NONE}
      </button>
      <button
        type="button"
        aria-label={only}
        title={`${name} waits. The others keep running, with no time lost`}
        onClick={answer('only')}
        className={`${button} ${PLAIN}`}
      >
        {only}
      </button>
      <button
        ref={all}
        type="button"
        aria-label={WaitWord.ALL}
        title={`Every running task waits until you press ${Verb.STOP}`}
        onClick={answer('all')}
        className={`${button} ${FILLED}`}
      >
        {mini ? 'All' : WaitWord.ALL}
      </button>
    </div>
  );

  if (mini) {
    return (
      <div
        role="group"
        aria-label={WaitWord.QUESTION}
        style={{ height: MINI_QUESTION_ROW_PX }}
        className="shrink-0 flex items-center gap-3 pr-2 border-t border-border-dark bg-accent-amber/10"
      >
        <span className="self-stretch w-1.5 shrink-0 bg-accent-amber" aria-hidden="true" />
        <strong className="flex-1 min-w-0 truncate text-xs text-text-primary">{WaitWord.QUESTION}</strong>
        {answers}
      </div>
    );
  }
  return (
    <div
      role="group"
      aria-label={WaitWord.QUESTION}
      className="flex flex-wrap items-center gap-3 px-4 py-3.5 rounded-lg border border-accent-amber bg-accent-amber/10"
    >
      <div className="flex-[1_1_260px]">
        <strong className="text-sm text-white">{WaitWord.QUESTION}</strong>
        <p className="text-xs text-text-secondary">The interruption is already timing. Your {waiting.length} running tasks wait until you choose.</p>
      </div>
      {answers}
    </div>
  );
};
