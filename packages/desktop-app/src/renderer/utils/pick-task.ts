import type { ActiveSessionDTO } from '../../shared/dtos';
import type { PickedTask } from '../components/TaskPicker';
import { END_THE_INTERRUPTION_FIRST } from '../../shared/interruption';
import type { OwnWork } from '../../shared/own-work';
import type { StartAlongsideDTO } from '../../shared/open-tasks';

/**
 * What the picker was opened for: a task to time, one to assign the ad-hoc
 * session to, or the one the running interruption's time goes to (P12d).
 */
export type PickPurpose = 'start' | 'assign' | 'place';

/** The user's own work as picked: main makes the task, and the project when it is new. */
function ownWorkOf(picked: PickedTask): OwnWork | null {
  if (!picked.ownTitle) return null;
  return {
    title: picked.ownTitle,
    ...(picked.ownProject ? { project: picked.ownProject } : {}),
    ...(picked.ownNote ? { note: picked.ownNote } : {})
  };
}

/** Starts what was picked while the open tasks go on. A failure is logged, as in `pickTask`. */
export async function pickAlongside(picked: PickedTask, start: (what: StartAlongsideDTO) => Promise<unknown>): Promise<void> {
  const own = ownWorkOf(picked);
  const what = own ? { own } : picked.task ? { taskId: picked.task.id } : null;
  if (!what) return;
  await start(what).catch(err => console.warn('[Picker] Starting alongside failed:', err));
}

/**
 * What a pick from the task picker does, in the window or in the picker's
 * own window (P7b). During an interruption a task picked starts nothing
 * (the user's choice, 2026-11-12): it ends first, and main refuses the
 * start too. A picker left open from before it began says so. Settles once main has
 * answered, so the picker window closes only after its request is made; a
 * failed start is logged, never thrown -- the picker has closed by then.
 */
export async function pickTask(
  purpose: PickPurpose,
  session: ActiveSessionDTO | null,
  picked: PickedTask,
  startTask: (taskId: string, isAdHoc?: boolean, customTitle?: string) => Promise<unknown>,
  startOwnWork: (work: OwnWork) => Promise<unknown> = work => window.electronAPI.startOwnWork(work)
): Promise<void> {
  const warn = (what: string) => (err: unknown) => console.warn(`[Picker] ${what} failed:`, err);
  if (purpose === 'place') {
    // The timer runs on; only where its time goes is chosen. The one failure
    // that is the caller's: a task that ran through the interruption is
    // refused, and the user has to be told why.
    if (picked.task) await window.electronAPI.chooseInterruptionTask(picked.task.id);
    return;
  }
  if (session?.interruption && purpose === 'start') {
    console.warn(`[Picker] ${END_THE_INTERRUPTION_FIRST}`);
    return;
  }
  const work = ownWorkOf(picked);
  if (work) {
    await startOwnWork(work).catch(warn('Starting own work'));
    return;
  }
  const task = picked.task;
  if (!task) return;
  if (purpose === 'assign') {
    await window.electronAPI.assignSession(task.id).catch(warn('Assigning the session'));
  } else {
    await startTask(task.id, false, task.title).catch(warn('Starting the task'));
  }
}
