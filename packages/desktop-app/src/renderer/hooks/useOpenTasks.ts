import { useEffect, useMemo, useRef, useState } from 'react';
import type { ActiveSessionDTO } from '../../shared/dtos';
import { openTasksBeside, SessionAction, StartAlongsideDTO } from '../../shared/open-tasks';
import { alreadyStopped, MAIN_TASK, ALONGSIDE_STARTED } from '../../shared/words';
import { announce } from '../components/LiveAnnouncer';

/**
 * How long the buttons do nothing after another task took the place of the
 * one they were for. A stop takes its row away and the next one moves up
 * under the pointer: the second click of a double click would stop that one.
 */
const SETTLE_MS = 400;

export interface OpenTasks {
  /** The open tasks beside the main one, the running ones first. */
  others: ActiveSessionDTO[];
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

  const others = useMemo(() => openTasksBeside(session, open), [session, open]);

  const order = [session?.sessionId ?? '', ...others.map(other => other.sessionId)].join(' ').trim();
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

  const startAlongside = async (start: StartAlongsideDTO): Promise<void> => {
    const already = open.some(task => task.taskId === start.taskId);
    const started = await window.electronAPI.startAlongside(start);
    announce(already ? `${started.taskKey}: ${MAIN_TASK.toLowerCase()}` : `${started.taskKey} ${ALONGSIDE_STARTED}`);
  };

  return { others, act, settling, startAlongside, gone, clearGone: () => setGone(null) };
}
