import { useEffect, useMemo, useRef, useState } from 'react';
import type { ActiveSessionDTO } from '../../shared/dtos';
import { openTaskName, openTasksBeside, SessionAction, StartAlongsideDTO, TaskDuringInterruption, tasksDuringInterruption } from '../../shared/open-tasks';
import { alreadyStopped, MAIN_TASK, ALONGSIDE_STARTED, Verb } from '../../shared/words';
import { announce } from '../components/LiveAnnouncer';

/**
 * How long the buttons do nothing after another task took the place of the
 * one they were for. A stop takes its row away and the next one moves up
 * under the pointer: the second click of a double click would stop that one.
 */
const SETTLE_MS = 400;

const NONE: ActiveSessionDTO[] = [];

/** "Which tasks should wait?": none of them, the first one alone, or all. */
export type WhichWait = 'none' | 'only' | 'all';

export interface OpenTasks {
  /** The open tasks beside the main one, the running ones first, each with its buttons. None during an interruption. */
  others: ActiveSessionDTO[];
  /** The tasks timed beside the session shown: `others`, or the ones kept running during an interruption. */
  beside: ActiveSessionDTO[];
  /** Every open task while an interruption runs, the main one first. */
  during: TaskDuringInterruption[];
  /** Answers "Which tasks should wait?". */
  answerWhichWait: (answer: WhichWait) => Promise<void>;
  /** Keeps one task running through the interruption, or makes it wait. */
  setWaits: (task: ActiveSessionDTO, waits: boolean) => Promise<void>;
  /** Does one thing to one task, named; true when it was still open. */
  act: (target: ActiveSessionDTO, action: SessionAction) => Promise<boolean>;
  /** Whether a button's task has just changed under the pointer. */
  settling: () => boolean;
  startAlongside: (start: StartAlongsideDTO) => Promise<void>;
  /** The task a button was for, when it had already been stopped somewhere else. */
  gone: string | null;
  clearGone: () => void;
}

/**
 * The tasks timed beside the main one, and what the buttons do to each. The
 * list and its times are main's, pushed once a second: nothing is counted
 * here. Every action names its task, and main refuses one that is no longer
 * open rather than fall through to another.
 */
export function useOpenTasks(session: ActiveSessionDTO | null): OpenTasks {
  const [open, setOpen] = useState<ActiveSessionDTO[]>([]);
  const [gone, setGone] = useState<string | null>(null);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.getOpenSessions) return undefined;
    // An update that came while the first read was on its way is the newer one.
    let told = false;
    const unsubscribe = api.onOpenSessionsUpdated(next => {
      told = true;
      setOpen(next);
    });
    api.getOpenSessions()
      .then(first => { if (!told) setOpen(first); })
      .catch(err => console.warn('[useOpenTasks] Could not read the open tasks:', err));
    return () => {
      told = true;
      unsubscribe();
    };
  }, []);

  const beside = useMemo(() => openTasksBeside(session, open), [session, open]);
  const during = useMemo(() => tasksDuringInterruption(session, open), [session, open]);
  const interruption = session?.interruption ?? null;
  // Their own buttons -- Stop, Done, "Make main" -- come back after the interruption.
  const others = interruption ? NONE : beside;

  // The question is a row too: answered, the tasks move up under the pointer.
  const order = [
    session?.sessionId ?? '',
    ...(interruption?.asksWhichWait ? ['?'] : []),
    ...(interruption ? during.map(row => row.task) : others).map(task => task.sessionId)
  ].join(' ').trim();
  const shown = useRef(order);
  const shiftedAt = useRef(-Infinity);
  useEffect(() => {
    // A row added at the end moves nothing under the pointer.
    if (!`${order} `.startsWith(shown.current && `${shown.current} `)) shiftedAt.current = performance.now();
    shown.current = order;
  }, [order]);
  const settling = () => performance.now() - shiftedAt.current < SETTLE_MS;

  const act = async (target: ActiveSessionDTO, action: SessionAction): Promise<boolean> => {
    if (settling()) return true;
    const { success } = await window.electronAPI.actOnSession(target.sessionId, action);
    if (!success) {
      setGone(target.taskKey);
      announce(alreadyStopped(target.taskKey));
      return false;
    }
    setGone(null);
    // A stop is announced by the Undo it opens; what is left to say is which task the card shows now.
    const next = others[0];
    if (action === 'pause') announce(`${target.taskKey} paused`);
    else if (action === 'resume') announce(`${target.taskKey} resumed`);
    else if (action === 'main') announce(`${target.taskKey}: ${MAIN_TASK.toLowerCase()}`);
    else if (target.sessionId === session?.sessionId && next) announce(`${next.taskKey}: ${MAIN_TASK.toLowerCase()}`);
    return true;
  };

  // Both name the interruption the button was drawn for: main refuses them
  // once it is over, or answered in the other window, and the state it sends
  // is all there is to show.
  const answerWhichWait = async (answer: WhichWait): Promise<void> => {
    if (settling() || !interruption?.asksWhichWait) return;
    const [first, ...rest] = interruption.waiting;
    const keep = answer === 'none' ? interruption.waiting : answer === 'only' ? rest : [];
    if (!await window.electronAPI.answerWhichWait(interruption.id, keep.map(task => task.sessionId))) return;
    if (answer === 'none') announce('No task waits. The interruption runs alongside them, with no gap');
    else if (answer === 'only') announce(`Only ${first.name} waits. The others keep running, with no gap`);
    else announce(`Every task waits until you press ${Verb.STOP}`);
  };

  const setWaits = async (task: ActiveSessionDTO, waits: boolean): Promise<void> => {
    if (settling() || !interruption) return;
    if (!await window.electronAPI.setTaskWaits(interruption.id, task.sessionId, waits)) return;
    announce(waits ? `${openTaskName(task)} waits until you press ${Verb.STOP}` : `${openTaskName(task)} keeps running, with no gap`);
  };

  const startAlongside = async (start: StartAlongsideDTO): Promise<void> => {
    const already = open.some(task => task.taskId === start.taskId);
    const started = await window.electronAPI.startAlongside(start);
    announce(already ? `${started.taskKey}: ${MAIN_TASK.toLowerCase()}` : `${started.taskKey} ${ALONGSIDE_STARTED}`);
  };

  return { others, beside, during, answerWhichWait, setWaits, act, settling, startAlongside, gone, clearGone: () => setGone(null) };
}
