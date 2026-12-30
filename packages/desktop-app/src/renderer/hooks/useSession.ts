import { useState, useEffect } from 'react';
import { ActiveSessionDTO } from '../../shared/dtos';
import type { InterruptionSource } from '../../shared/interruption';
import type { OwnWork } from '../../shared/own-work';
import type { SessionAction } from '../../shared/open-tasks';
import { useOpenTasks } from './useOpenTasks';

/**
 * Custom React hook subscribing to active time-tracking session state and local stopwatch ticking.
 */
export function useSession() {
  const [session, setSession] = useState<ActiveSessionDTO | null>(null);
  // Without the bridge there is nothing to wait for.
  const [loading, setLoading] = useState<boolean>(() => Boolean(window.electronAPI));

  useEffect(() => {
    // 1. Initial fetch
    if (window.electronAPI) {
      window.electronAPI.getCurrentSession().then(curr => {
        setSession(curr);
        setLoading(false);
      }).catch(err => {
        console.error('[useSession] Failed to fetch current session:', err);
        setLoading(false);
      });

      // 2. Subscribe to Main process IPC updates
      const unsubscribe = window.electronAPI.onSessionUpdated((updatedSession) => {
        setSession(updatedSession);
      });

      return () => unsubscribe();
    }
    return undefined;
  }, []);

  // Local 1-second interval to update elapsed seconds UI when TRACKING
  useEffect(() => {
    if (!session || session.status !== 'TRACKING') return;

    const timer = setInterval(() => {
      setSession(prev => {
        if (!prev || prev.status !== 'TRACKING') return prev;
        return {
          ...prev,
          elapsedSeconds: prev.elapsedSeconds + 1
        };
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [session]);

  // Several tasks timed at once: each button then names its task, the main
  // one's too, so a click that comes late never acts on the next main task.
  const openTasks = useOpenTasks(session);
  const { others, act, settling } = openTasks;
  /** Does it to the main task, named; null when it is the only one, and main is asked as ever. */
  const actOnMain = (action: SessionAction): Promise<boolean> | null =>
    session && others.length > 0 ? act(session, action) : null;

  const pause = async () => {
    if (settling()) return;
    const named = actOnMain('pause');
    if (named) {
      await named;
      return;
    }
    if (window.electronAPI) {
      const res = await window.electronAPI.pauseSession();
      setSession(res);
    }
  };

  const resume = async () => {
    if (settling()) return;
    const named = actOnMain('resume');
    if (named) {
      await named;
      return;
    }
    if (window.electronAPI) {
      const res = await window.electronAPI.resumeSession();
      setSession(res);
    }
  };

  const complete = async (comment?: string, markDone?: boolean) => {
    if (settling()) return { success: false, loggedSeconds: 0 };
    const named = actOnMain(markDone ? 'done' : 'stop');
    if (named) return { success: await named, loggedSeconds: 0 };
    if (window.electronAPI) {
      const res = await window.electronAPI.completeSession(comment, markDone);
      setSession(null);
      return res;
    }
    return { success: false, loggedSeconds: 0 };
  };

  /** Ends the session keeping nothing. The caller has already asked the user. */
  const discard = async () => {
    if (settling()) return { success: false, discardedSeconds: 0 };
    const named = actOnMain('discard');
    if (named) return { success: await named, discardedSeconds: 0 };
    if (window.electronAPI) {
      const res = await window.electronAPI.discardSession();
      setSession(null);
      return res;
    }
    return { success: false, discardedSeconds: 0 };
  };

  const startTask = async (taskId: string, isAdHoc?: boolean, customTitle?: string) => {
    if (window.electronAPI) {
      const res = await window.electronAPI.startTask(taskId, isAdHoc, customTitle);
      setSession(res);
      return res;
    }
    return null;
  };

  /** Work of the user's own, named on the fly: in a project of theirs, with a note. */
  const startOwnWork = async (work: OwnWork) => {
    if (window.electronAPI) {
      const res = await window.electronAPI.startOwnWork(work);
      setSession(res);
      return res;
    }
    return null;
  };

  /**
   * Interrupt: a timer at once, placed on a task afterwards. The task running
   * waits, paused, until Back. During an interruption main makes it Another.
   */
  const interrupt = async (source: InterruptionSource = 'window') => {
    if (window.electronAPI) {
      const res = await window.electronAPI.interrupt({ source });
      setSession(res);
      return res;
    }
    return null;
  };

  /** Ends the interruption and resumes the task it interrupted. */
  const back = async () => {
    if (window.electronAPI) {
      const res = await window.electronAPI.backFromInterruption();
      setSession(res);
      return res;
    }
    return null;
  };

  /** Ends the interruption; it waits to be placed, and the task stays paused. */
  const stopInterruption = async () => {
    if (window.electronAPI) {
      const res = await window.electronAPI.stopInterruption();
      setSession(res);
      return res;
    }
    return null;
  };

  return {
    session,
    loading,
    openTasks,
    pause,
    resume,
    complete,
    discard,
    startTask,
    startOwnWork,
    interrupt,
    back,
    stopInterruption
  };
}
