/** How long a drain waits for the provider before going on anyway, entries kept. */
export const QUEUE_DRAIN_TIMEOUT_MS = 30_000;
/** Between two passes over the queue while it drains. */
export const QUEUE_DRAIN_POLL_MS = 1_000;

export interface QueueDrainDeps {
  /**
   * One pass over the queue: sends what is due, and answers whether anything
   * is still due to go -- held only by the undo window, not by an overlap or
   * a backoff, which no wait would end.
   */
  drainOnce: () => Promise<boolean>;
  /** False once whoever asked for the drain no longer wants it: the drain stops there. */
  stillWanted: () => boolean;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

/**
 * Sends the day's time before the app goes away: End my day's shutdown and
 * an update's restart (P10a, U2). Every user send is held ten seconds for
 * Undo, so a quit right after a stop took those sends down with it. This
 * passes over the queue until nothing is held any more, for at most
 * `QUEUE_DRAIN_TIMEOUT_MS`; what is not sent by then stays queued and goes
 * at the next start.
 *
 * Resolves 'done' when it has waited enough, 'cancelled' when `stillWanted`
 * turned false.
 */
export async function drainQueue(deps: QueueDrainDeps): Promise<'done' | 'cancelled'> {
  const now = deps.now ?? Date.now;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const deadline = now() + QUEUE_DRAIN_TIMEOUT_MS;
  for (;;) {
    let waiting = true;
    try {
      waiting = await deps.drainOnce();
    } catch (err) {
      // A failed pass is the provider not answering: the deadline still holds.
      console.warn('[QueueDrain] A pass over the queue failed:', err);
    }
    if (!deps.stillWanted()) return 'cancelled';
    if (!waiting || now() >= deadline) return 'done';
    await wait(QUEUE_DRAIN_POLL_MS);
    if (!deps.stillWanted()) return 'cancelled';
  }
}
