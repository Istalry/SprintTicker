import type { ActiveSessionDTO } from '../../shared/dtos';
import type { Span } from '../../shared/day-gaps';
import { openTasksBeside } from '../../shared/open-tasks';

/** An open task on a day's strip or in the calendar: covered time, not a gap. */
export interface RunningSpan extends Span {
  sessionId: string;
  label: string;
  paused: boolean;
}

/** What is timed now, the main task first and the ones beside it after. A paused one ends at its pause. */
export async function readRunning(): Promise<{ session: ActiveSessionDTO | null; others: ActiveSessionDTO[] }> {
  const api = window.electronAPI;
  const [session, open] = await Promise.all([
    api?.getCurrentSession ? api.getCurrentSession().catch(() => null) : null,
    api?.getOpenSessions ? api.getOpenSessions().catch(() => []) : []
  ]);
  return { session, others: openTasksBeside(session, open) };
}

export function runningSpans({ session, others }: Awaited<ReturnType<typeof readRunning>>, readAtMs: number): RunningSpan[] {
  if (!session) return [];
  return [
    { sessionId: session.sessionId, startMs: Date.parse(session.startTimeUtc), endMs: readAtMs, label: session.interruption ? '⚡' : session.taskKey, paused: session.status === 'PAUSED' },
    ...others.map(other => ({
      sessionId: other.sessionId,
      startMs: Date.parse(other.startTimeUtc),
      endMs: other.status === 'PAUSED' && other.lastPauseStartUtc ? Date.parse(other.lastPauseStartUtc) : readAtMs,
      label: other.taskKey,
      paused: other.status === 'PAUSED'
    }))
  ];
}
