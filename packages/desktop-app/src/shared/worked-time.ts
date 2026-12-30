import type { ActiveSessionDTO, PauseIntervalDTO } from './dtos';
import { OWN_PROJECT_PROVIDER_ID } from './local-provider';
import type { Span } from './day-gaps';

/**
 * When an entry was really worked, and how much of a day that makes.
 *
 * An entry has a start and a length. That length leaves its pauses out, so
 * its start plus its length is not its end: worked from 10:00 to 11:00 with
 * five minutes away, it reads 10:00 to 10:55. Its pauses are kept with it
 * for that reason, and every question about real time is answered here.
 *
 * Two totals, never to be mixed:
 * - the **work time** of a day or a week counts each hour once, however many
 *   tasks ran in it (`workTimeSeconds`);
 * - the time of a task, a project or a provider is the sum of its entries.
 *   What was sent is compared with that sum, never with the work time.
 */

/** What is read of an entry, or of a task still open. */
export interface WorkedEntry {
  /** Without a start, the entry shares no time with any other. */
  startedAtUtc?: string;
  durationSeconds: number;
  /** The pauses inside it; none when it ran without one, or was made by hand. */
  pauses?: readonly PauseIntervalDTO[];
}

/**
 * Two stretches that share less than this follow each other. A length is in
 * whole seconds and a pause is not, so an entry can end a fraction of a
 * second after the next one starts.
 */
export const ROUNDING_MS = 1000;

/** A pause in milliseconds, cut to whole seconds as a session's time counts it. */
function pauseSpan(pause: PauseIntervalDTO): Span {
  const startMs = Date.parse(pause.fromUtc);
  return { startMs, endMs: startMs + Math.floor((Date.parse(pause.toUtc) - startMs) / 1000) * 1000 };
}

/** Walks the entry from its start, hopping its pauses, until its length is worked. */
function walk(entry: WorkedEntry): { spans: Span[]; hopped: PauseIntervalDTO[] } {
  const startMs = Date.parse(entry.startedAtUtc ?? '');
  if (!Number.isFinite(startMs)) return { spans: [], hopped: [] };
  const spans: Span[] = [];
  const hopped: PauseIntervalDTO[] = [];
  let cursor = startMs;
  let left = entry.durationSeconds * 1000;
  const pauses = (entry.pauses ?? [])
    .map(pause => ({ pause, ...pauseSpan(pause) }))
    // One begun before the entry is not its own: the user said when it started.
    .filter(p => p.endMs > p.startMs && p.startMs >= startMs)
    .sort((a, b) => a.startMs - b.startMs);
  for (const { pause, startMs: from, endMs: to } of pauses) {
    if (from >= cursor + left) break;
    if (to <= cursor) continue;
    if (from > cursor) {
      spans.push({ startMs: cursor, endMs: from });
      left -= from - cursor;
    }
    cursor = to;
    hopped.push(pause);
  }
  if (left > 0) spans.push({ startMs: cursor, endMs: cursor + left });
  return { spans, hopped };
}

/** The stretches the entry was worked, in order, its pauses left out. */
export function workedSpans(entry: WorkedEntry): Span[] {
  return walk(entry).spans;
}

/** When the entry really ended, or null without a start. */
export function workedUntilMs(entry: WorkedEntry): number | null {
  const spans = workedSpans(entry);
  return spans.length > 0 ? spans[spans.length - 1].endMs : null;
}

/** Those of `pauses` that fall inside the entry: what is kept with it. */
export function pausesInside(entry: WorkedEntry, pauses: readonly PauseIntervalDTO[]): PauseIntervalDTO[] {
  return walk({ ...entry, pauses }).hopped;
}

/**
 * The entry's pauses once the user has corrected it. Minutes added fill the
 * pauses first, the last one first: "I worked through it" ends the entry when
 * it did, not later. A shorter entry keeps those still inside it.
 */
export function pausesAfterCorrection(
  before: WorkedEntry,
  after: Pick<WorkedEntry, 'startedAtUtc' | 'durationSeconds'>
): PauseIntervalDTO[] {
  const until = workedUntilMs(before);
  const kept = pausesInside(after, before.pauses ?? []);
  for (;;) {
    const end = workedUntilMs({ ...after, pauses: kept });
    const last = kept[kept.length - 1];
    if (until === null || end === null || !last || end <= until) return kept;
    const { startMs, endMs } = pauseSpan(last);
    kept.pop();
    const left = endMs - (end - until);
    if (left > startMs) kept.push({ fromUtc: last.fromUtc, toUtc: new Date(left).toISOString() });
  }
}

/**
 * The pauses of the second piece of an entry split at `secondStartUtc`. The
 * cut is a length of work, so the first piece's pauses push its end past the
 * second's start: that much is a pause of the second, or the same minutes
 * would be on both.
 */
export function pausesOfRest(first: WorkedEntry, secondStartUtc: string): PauseIntervalDTO[] {
  const firstEnd = workedUntilMs(first);
  const pushed = firstEnd !== null && firstEnd > Date.parse(secondStartUtc)
    ? [{ fromUtc: secondStartUtc, toUtc: new Date(firstEnd).toISOString() }]
    : [];
  const after = (first.pauses ?? []).filter(pause => firstEnd !== null && Date.parse(pause.fromUtc) >= firstEnd);
  return [...pushed, ...after];
}

/** How long two entries were worked at the same time, in milliseconds. */
export function sharedWorkMs(a: WorkedEntry, b: WorkedEntry): number {
  let shared = 0;
  const others = workedSpans(b);
  for (const span of workedSpans(a)) {
    for (const other of others) shared += Math.max(0, Math.min(span.endMs, other.endMs) - Math.max(span.startMs, other.startMs));
  }
  return shared;
}

/**
 * The work time of these entries: each hour once, however many of them were
 * worked in it. Without two at the same time, it is their sum.
 */
export function workTimeSeconds(entries: readonly WorkedEntry[]): number {
  const spans: Span[] = [];
  let totalMs = 0;
  for (const entry of entries) {
    const worked = workedSpans(entry);
    if (worked.length > 0) spans.push(...worked);
    else totalMs += entry.durationSeconds * 1000;
  }
  spans.sort((a, b) => a.startMs - b.startMs);
  let until = Number.NEGATIVE_INFINITY;
  for (const span of spans) {
    totalMs += span.endMs - span.startMs;
    const shared = Math.min(until, span.endMs) - span.startMs;
    const follows = span.endMs > until && shared < ROUNDING_MS;
    if (shared > 0 && !follows) totalMs -= shared;
    until = Math.max(until, span.endMs);
  }
  return Math.round(totalMs / 1000);
}

/**
 * Whether tasks were timed together here, on purpose: entries of sessions
 * started alongside each other, or several tasks open now. Two entries that
 * overlap by mistake are not: their day keeps one figure, and its warning.
 */
export function ranTogether(entries: readonly { alongside?: readonly string[] }[], openTasks = 0): boolean {
  return openTasks > 1 || entries.some(entry => (entry.alongside?.length ?? 0) > 0);
}

/** The time on tasks: every entry's own, added up. What a provider holds, never a day's work. */
export function timeOnTasksSeconds(entries: readonly WorkedEntry[]): number {
  return entries.reduce((sum, entry) => sum + entry.durationSeconds, 0);
}

/**
 * An open task as the entry it would make now. The day counts it before it is
 * stopped, beside the others that run.
 */
export interface OpenWork extends WorkedEntry {
  sessionId: string;
  startedAtUtc: string;
  /** Its time goes to a provider: not ad-hoc work, nor a project made here. */
  sendable: boolean;
}

/**
 * What is open now, from the session every window is given: each open task,
 * and the interruption that runs. A session without the list is the only one,
 * with the task it holds put just before it.
 */
export function openWorkOf(session: ActiveSessionDTO | null | undefined): OpenWork[] {
  if (!session) return [];
  const { sessionId, startTimeUtc, elapsedSeconds, interruption } = session;
  const own = { sessionId, startedAtUtc: startTimeUtc, durationSeconds: elapsedSeconds, sendable: isSendable(session) };
  if (session.openWork) {
    // The window ticks the session it shows: its own time is the latest.
    return session.openWork.map(work => (work.sessionId === sessionId ? { ...work, durationSeconds: elapsedSeconds } : work));
  }
  const heldSeconds = interruption?.heldElapsedSeconds ?? 0;
  if (heldSeconds === 0) return [own];
  const heldStart = new Date(Date.parse(startTimeUtc) - heldSeconds * 1000).toISOString();
  return [{ sessionId: `${sessionId}-held`, startedAtUtc: heldStart, durationSeconds: heldSeconds, sendable: false }, own];
}

/** Whether a session's time goes to a provider. */
export function isSendable(session: Pick<ActiveSessionDTO, 'isAdHoc' | 'providerId'>): boolean {
  return !session.isAdHoc && session.providerId !== OWN_PROJECT_PROVIDER_ID;
}

/** The pauses as the database keeps them with an entry; null when there is none. */
export function storePauses(pauses: readonly PauseIntervalDTO[] | undefined): string | null {
  return pauses?.length ? JSON.stringify(pauses.map(({ fromUtc, toUtc }) => ({ fromUtc, toUtc }))) : null;
}

/** The pauses read back. */
export function readPauses(stored: string | null | undefined): PauseIntervalDTO[] {
  return stored ? (JSON.parse(stored) as PauseIntervalDTO[]) : [];
}
