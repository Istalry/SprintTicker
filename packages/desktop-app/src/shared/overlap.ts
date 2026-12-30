import type { PauseIntervalDTO } from './dtos';
import { ROUNDING_MS, sharedWorkMs } from './worked-time';

/**
 * Entries that overlap in time (S15b): the later one is not sent until the
 * overlap is fixed, since the same hour billed twice is the error a
 * timesheet reviewer finds first.
 *
 * The rule, here and in the queue's SQL (`WorklogRepository`):
 * - an entry runs from its start for its duration, as every list shows it;
 * - one with pauses overlaps only where both were really worked
 *   (`shared/worked-time.ts`): an interruption lies in its task's pause;
 * - entries of tasks the user started **alongside** each other
 *   (`session_links`) may overlap, and are all sent -- unless they are now on
 *   the same task, which would have the same minutes twice;
 * - of two entries, the **earlier** is the one that starts first, the lower
 *   id on a tie, and the later one is held;
 * - they overlap when the earlier ends after the later begins -- touching is
 *   not overlapping, so the pieces of a session split at midnight are not;
 * - two pieces of one session never overlap: they come from one timer, and
 *   the rounding settled on the longest piece can stretch it past its
 *   neighbour's start by a second.
 *
 * Only what is not yet sent is held; an entry already at the provider stays
 * there, and Check my week lists both kinds. So of two entries started
 * alongside each other, both sent, the *earlier* moved to the other's task is
 * the one held: the task has those minutes already.
 */
export interface TimedEntry {
  id: string;
  sessionId?: string;
  taskId?: string;
  startedAtUtc: string;
  durationSeconds: number;
  /** The pauses inside it. */
  pauses?: readonly PauseIntervalDTO[];
  /** The sessions its own ran beside. */
  alongside?: readonly string[];
  /** What the provider holds of it; absent when nothing. */
  providerSeconds?: number;
}

export interface Overlap<T extends TimedEntry = TimedEntry> {
  earlier: T;
  later: T;
  /** How long they share, in whole seconds. */
  seconds: number;
}

const startMs = (entry: TimedEntry): number => Date.parse(entry.startedAtUtc);
const endMs = (entry: TimedEntry): number => startMs(entry) + entry.durationSeconds * 1000;

/** Whether `a` counts as earlier than `b`. */
function isEarlier(a: TimedEntry, b: TimedEntry): boolean {
  const byStart = startMs(a) - startMs(b);
  return byStart !== 0 ? byStart < 0 : a.id < b.id;
}

/** Whether the user ran the two at the same time on purpose. */
const ranAlongside = (a: TimedEntry, b: TimedEntry): boolean =>
  b.sessionId !== undefined && (a.alongside?.includes(b.sessionId) ?? false);

/** The overlap of two entries, or null: none, the same entry, one session's pieces, or two tasks run together. */
export function overlapOf<T extends TimedEntry>(a: T, b: T): Overlap<T> | null {
  if (a.id === b.id) return null;
  if (a.sessionId && a.sessionId === b.sessionId) return null;
  const [earlier, later] = isEarlier(a, b) ? [a, b] : [b, a];
  const shared = Math.min(endMs(earlier), endMs(later)) - startMs(later);
  if (!(shared > 0)) return null;
  if (ranAlongside(a, b) && a.taskId !== b.taskId) return null;
  if (!a.pauses?.length && !b.pauses?.length) return { earlier, later, seconds: Math.ceil(shared / 1000) };
  const worked = sharedWorkMs(a, b);
  return worked >= ROUNDING_MS ? { earlier, later, seconds: Math.ceil(worked / 1000) } : null;
}

/** Every overlapping pair, each once, the earlier entry first. */
export function findOverlaps<T extends TimedEntry>(entries: readonly T[]): Overlap<T>[] {
  const found: Overlap<T>[] = [];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const overlap = overlapOf(entries[i], entries[j]);
      if (overlap) found.push(overlap);
    }
  }
  return found;
}

/** The entry that holds `entry` back, or null when nothing does: an earlier one, or one its task's provider has. */
export function heldByOverlap<T extends TimedEntry>(entry: T, sameDay: readonly T[]): T | null {
  for (const other of sameDay) {
    const overlap = overlapOf(entry, other);
    if (!overlap) continue;
    if (overlap.later.id === entry.id) return overlap.earlier;
    if (ranAlongside(entry, other) && other.providerSeconds !== undefined) return other;
  }
  return null;
}
