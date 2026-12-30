import type { ActiveSessionDTO } from '../../shared/dtos';
import type { StartSideEffectsSetting } from '../../shared/flow-settings';

/** What the scheduler reads of a session. */
type TimedSession = Pick<ActiveSessionDTO, 'sessionId' | 'elapsedSeconds' | 'status'>;

/**
 * What starting a task does to it at the provider -- In Progress, and taking
 * an unassigned one -- waits until the session has been timed for a while
 * (`start_side_effects.afterSeconds`, two minutes by default): "a glance
 * moves nothing" (S20). A start to look at a task, stopped or switched
 * within seconds, used to move it to In Progress and assign it to the user
 * all the same.
 *
 * Owned by the engine, which hands it every tick. Timed is the session's
 * `elapsedSeconds`, which leaves pauses out; a paused session waits. Each
 * open session has its own wait: several tasks run at once, and one stopped
 * or switched cancels only its own. Turned off, nothing ever runs.
 *
 * Side effects run from here, never from `startTask` (CLAUDE.md §7).
 */
export class SideEffectScheduler {
  private readonly _setting: () => StartSideEffectsSetting;
  /** What waits, by session. */
  private readonly _pending = new Map<string, () => void>();

  constructor(setting: () => StartSideEffectsSetting) {
    this._setting = setting;
  }

  /**
   * Waits to run `run` for this session, replacing what waited for it. Runs
   * at once when the setting asks for no wait, or when the session has
   * already been timed that long -- an interruption assigned to a task after
   * ten minutes.
   */
  public schedule(session: TimedSession, run: () => void): void {
    if (!this._setting().enabled) {
      this._pending.delete(session.sessionId);
      return;
    }
    this._pending.set(session.sessionId, run);
    this.runIfDue(session);
  }

  /** Drops what waits for this session. */
  public cancel(sessionId: string): void {
    this._pending.delete(sessionId);
  }

  /** Whether something waits for this session. */
  public isWaiting(sessionId: string): boolean {
    return this._pending.has(sessionId);
  }

  /** Runs what waits for each open session timed long enough; drops what waits for one no longer open. */
  public onTick(open: readonly TimedSession[]): void {
    if (this._pending.size === 0) return;
    const openIds = new Set(open.map(session => session.sessionId));
    for (const id of [...this._pending.keys()]) if (!openIds.has(id)) this._pending.delete(id);
    for (const session of open) this.runIfDue(session);
  }

  private runIfDue(session: TimedSession): void {
    const run = this._pending.get(session.sessionId);
    if (!run || session.status !== 'TRACKING') return;
    if (session.elapsedSeconds < this._setting().afterSeconds) return;
    this._pending.delete(session.sessionId);
    run();
  }
}
