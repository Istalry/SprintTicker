import { WorklogDTO } from '../../shared/dtos';
import { AgentAnswer } from '../../shared/agent-protocol';
import { closedWeekWarning, isInClosedWeek } from '../../shared/closed-week';
import { localDateKey } from '../../shared/local-date';
import { findOverlaps, Overlap } from '../../shared/overlap';
import { formatHoursAndMinutes } from '../../shared/time-format';
import { pausesAfterCorrection } from '../../shared/worked-time';
import { checkWorklogCorrection, splitPieces, WorklogCorrectionDTO } from '../../shared/worklog-correction';
import {
  afterUndo, AgentContext, AgentRefusal, ASK_THEN_CONFIRM, clock, codeOf, dayAndClock, duration, need, UNDO_ONLY
} from './agent-context';

/** What a correction changes: left out, each stays as it is. */
export interface EntryChange {
  from?: string;
  to?: string;
  note?: string;
}

const CLOCK = /^([01]?\d|2[0-3]):([0-5]\d)$/;
/** The end of a day, which only an entry's end may be. */
const MIDNIGHT = '24:00';
/** An entry not written yet, among those of its day. */
const NEW_ENTRY = '~new';

/**
 * Time added, corrected, moved, split and deleted by an AI agent, through the
 * window's own edits: the same checks, the same queue, the same Undo. What
 * the window warns about before saving -- a closed week, an overlap -- is
 * asked first here too, since nobody reads a warning the agent was given.
 */
export class AgentCorrections {
  constructor(private readonly _context: AgentContext) {}

  public add(taskName: string | undefined, dayName: string | undefined, change: EntryChange, confirmed: boolean): AgentAnswer {
    const { from, to, note } = change;
    if (!taskName || !from || !to) throw new AgentRefusal('invalid-request', 'Added time needs a task, from and to.');
    const task = this._context.findTask(taskName);
    const day = this._context.resolveDay(dayName ?? 'today');
    const startMs = momentOf(day, from);
    const times = { startedAtUtc: new Date(startMs).toISOString(), durationSeconds: lengthBetween(startMs, momentOf(day, to, true)) };
    // Its own refusals first: nobody is asked about time that cannot be added.
    this.check({ ...times, comment: note ?? '' });
    const clash = this.askFirst(confirmed, null, { id: NEW_ENTRY, taskId: task.id, ...times });
    const added = this.entries().add({ taskId: task.id, ...times, comment: note ?? '' });
    return this.changed(
      `Added ${formatHoursAndMinutes(added.durationSeconds)} on ${nameOf(added)}, ${span(added)} [code ${codeOf(added.id)}].`, added, false, clash
    );
  }

  public correct(code: string | undefined, change: EntryChange, confirmed: boolean): AgentAnswer {
    const entry = this.entry(code);
    const { from, to, note } = change;
    if (from === undefined && to === undefined && note === undefined) {
      throw new AgentRefusal('invalid-request', 'Say what changes: from, to or note. Nothing changed.');
    }
    const correction: WorklogCorrectionDTO = { ...this.timesOf(entry, from, to), comment: note ?? entry.comment };
    this.check(correction);
    const clash = this.askFirst(confirmed, entry, { ...entry, ...correction, pauses: pausesAfterCorrection(entry, correction) });
    const keeps = this.entries().providerKeeps(entry.id);
    const corrected = this.entries().correct(entry.id, correction);
    return this.changed(`Corrected ${nameOf(corrected)}: now ${formatHoursAndMinutes(corrected.durationSeconds)}, ${span(corrected)}.`, corrected, keeps, clash);
  }

  public move(code: string | undefined, taskName: string | undefined, confirmed: boolean): AgentAnswer {
    const entry = this.entry(code);
    if (!taskName) throw new AgentRefusal('invalid-request', 'Name the task the entry goes to: its key, or its id.');
    const task = this._context.findTask(taskName);
    const clash = this.askFirst(confirmed, entry, { ...entry, taskId: task.id });
    const moved = this.entries().move(entry.id, task.id);
    return this.changed(`Moved ${formatHoursAndMinutes(moved.durationSeconds)} from ${entry.taskKey ?? entry.taskId} to ${nameOf(moved)}, ${span(moved)}.`, moved, false, clash);
  }

  public split(code: string | undefined, at: string | undefined, taskName: string | undefined, confirmed: boolean): AgentAnswer {
    const entry = this.entry(code);
    if (!at || !taskName) throw new AgentRefusal('invalid-request', 'A split needs a time and the task the rest goes to.');
    const task = this._context.findTask(taskName);
    const atUtc = new Date(momentOf(dayOf(entry), at)).toISOString();
    const pieces = splitPieces(entry, atUtc);
    if (typeof pieces === 'string') throw new AgentRefusal('refused', pieces);
    const clash = this.askFirst(confirmed, entry, { ...entry, taskId: task.id, startedAtUtc: atUtc, durationSeconds: pieces.secondSeconds });
    const keeps = this.entries().providerKeeps(entry.id);
    const { first, second } = this.entries().split(entry.id, { atUtc, taskId: task.id });
    return this.changed(
      `Split at ${clock(new Date(atUtc))}: ${formatHoursAndMinutes(first.durationSeconds)} stays on ${nameOf(first)}, `
        + `${formatHoursAndMinutes(second.durationSeconds)} goes to ${nameOf(second)}.`,
      second, keeps, clash
    );
  }

  public remove(code: string | undefined, confirmed: boolean): AgentAnswer {
    const entry = this.entry(code);
    const time = formatHoursAndMinutes(entry.durationSeconds);
    if (!confirmed) {
      throw new AgentRefusal('needs-confirmation', [
        `Deleting this entry loses ${time}: ${nameOf(entry)}, ${span(entry)}${entry.comment ? `, "${entry.comment}"` : ''}.`,
        ...this.closedWeek(entry.startedAtUtc),
        ASK_THEN_CONFIRM
      ].join(' '));
    }
    const keeps = this.entries().providerKeeps(entry.id);
    this.entries().remove(entry.id);
    const provider = this._context.sources.providerName();
    const after = keeps
      ? `${UNDO_ONLY} ${provider} keeps its copy: it cannot be deleted from here.`
      : this.sends() ? `The user can undo it in SprintTicker for ten seconds; after that it is deleted at ${provider} too.` : UNDO_ONLY;
    return this._context.answer(`Deleted ${time} of ${nameOf(entry)}, ${span(entry)}. ${after}`, { deleted: dataOf(entry) });
  }

  /** The entry a code names, and no other: unknown, or shared by two, nothing changes. */
  private entry(code: string | undefined): WorklogDTO {
    if (!code) throw new AgentRefusal('invalid-request', 'Name the entry by its code: day with codes shows them.');
    const named = this.entries().find(code);
    if (named.length === 1) return named[0];
    if (named.length === 0) throw new AgentRefusal('not-found', `No entry has the code ${code}, so nothing changed: day with codes shows them.`);
    throw new AgentRefusal('invalid-request', `Several entries have the code ${code}, so nothing changed: name one by its id.\n`
      + named.map(entry => `- ${span(entry)} ${nameOf(entry)}; id ${entry.id}`).join('\n'));
  }

  /** The start and the length a correction leaves: what is not given stays where the day shows it. */
  private timesOf(entry: WorklogDTO, from: string | undefined, to: string | undefined): Pick<WorklogCorrectionDTO, 'startedAtUtc' | 'durationSeconds'> {
    if (from === undefined && to === undefined) return { startedAtUtc: entry.startedAtUtc, durationSeconds: entry.durationSeconds };
    const startMs = from === undefined ? Date.parse(entry.startedAtUtc) : momentOf(dayOf(entry), from);
    const endMs = to === undefined ? endOf(entry) : momentOf(dayOf(entry), to, true);
    return { startedAtUtc: from === undefined ? entry.startedAtUtc : new Date(startMs).toISOString(), durationSeconds: lengthBetween(startMs, endMs) };
  }

  private check(correction: WorklogCorrectionDTO): void {
    const refusal = checkWorklogCorrection(correction, (this._context.sources.now?.() ?? new Date()).getTime());
    if (refusal) throw new AgentRefusal('refused', refusal);
  }

  /**
   * Asks about a closed week, and about an overlap this change would make or
   * lengthen; one that was there already is not this change's to ask about.
   *
   * @returns the overlap the user said yes to, or null.
   */
  private askFirst(confirmed: boolean, before: WorklogDTO | null, after: Comparable): Overlap<Comparable> | null {
    const others = this._context.sources.worklogsOn(dayOf(after)).filter(entry => entry.id !== after.id);
    const clashes = (entry: Comparable) => findOverlaps<Comparable>([entry, ...others]).filter(o => o.earlier.id === entry.id || o.later.id === entry.id);
    const otherOf = (overlap: Overlap<Comparable>) => (overlap.earlier.id === after.id ? overlap.later : overlap.earlier);
    const had = before ? clashes(before) : [];
    const clash = clashes(after).find(now => !had.some(was => otherOf(was).id === otherOf(now).id && was.seconds >= now.seconds)) ?? null;
    if (confirmed) return clash;
    const reasons = this.closedWeek(...(before ? [before.startedAtUtc] : []), after.startedAtUtc);
    if (clash) {
      const other = otherOf(clash);
      reasons.push(`It overlaps ${other.taskKey ?? other.taskId} ${clock(new Date(other.startedAtUtc))}-${clock(new Date(endOf(other)))} by `
        + `${formatHoursAndMinutes(clash.seconds)}: the later of the two waits, and is not sent to ${this._context.sources.providerName()} until this is fixed.`);
    }
    if (reasons.length > 0) throw new AgentRefusal('needs-confirmation', `${reasons.join(' ')} ${ASK_THEN_CONFIRM}`);
    return null;
  }

  private closedWeek(...startsUtc: string[]): string[] {
    const closed = this._context.actions().lastWeekClosed?.() ?? null;
    return startsUtc.some(start => isInClosedWeek(start, closed)) ? [closedWeekWarning(this._context.sources.providerName())] : [];
  }

  /** What was done, and what becomes of it: sent after Undo, kept here, or not what the provider will hold. */
  private changed(text: string, entry: WorklogDTO, providerKeeps: boolean, clash: Overlap<Comparable> | null): AgentAnswer {
    const provider = this._context.sources.providerName();
    const after = providerKeeps
      ? `${UNDO_ONLY} ${provider} keeps the entry as it was sent: it cannot be corrected from here.`
      : afterUndo(this._context.actions());
    return this._context.answer(`${text} ${after}${clash ? ' The later of the two entries waits until the overlap is fixed.' : ''}`, { entry: dataOf(entry) });
  }

  /** Whether the change just made has something to send once Undo has passed. */
  private sends(): boolean {
    return this._context.actions().undo?.current()?.outcome === 'sent';
  }

  private entries() {
    return need(this._context.actions().entries);
  }
}

/** What an overlap is read from: an entry of the day, or the one a change would leave. */
type Comparable = Pick<WorklogDTO, 'id' | 'taskId' | 'startedAtUtc' | 'durationSeconds'> & Partial<WorklogDTO>;

/**
 * `09:30` on that day, as its clock shows it. Refused when the day has no
 * such time: the hour the clocks jump over in spring would else be another.
 */
function momentOf(day: string, typed: string, isEnd = false): number {
  const [year, month, date] = day.split('-').map(Number);
  if (isEnd && typed === MIDNIGHT) return new Date(year, month - 1, date + 1).getTime();
  const match = CLOCK.exec(typed);
  const at = match ? new Date(year, month - 1, date, Number(match[1]), Number(match[2])) : null;
  if (!match || !at || at.getHours() !== Number(match[1]) || at.getMinutes() !== Number(match[2])) {
    throw new AgentRefusal('invalid-request', `"${typed}" is not a time of that day: write it as 09:30.`);
  }
  return at.getTime();
}

function lengthBetween(startMs: number, endMs: number): number {
  const seconds = Math.round((endMs - startMs) / 1000);
  if (seconds < 1) {
    throw new AgentRefusal('refused', 'It ends before it starts. An entry ends on the day it starts: add the time after midnight as another.');
  }
  return seconds;
}

const dayOf = (entry: Pick<WorklogDTO, 'startedAtUtc'>): string => localDateKey(new Date(entry.startedAtUtc));
/** Where the day shows its end: its start plus its time, the pauses left out. */
const endOf = (entry: Pick<WorklogDTO, 'startedAtUtc' | 'durationSeconds'>): number => Date.parse(entry.startedAtUtc) + entry.durationSeconds * 1000;
const nameOf = (entry: WorklogDTO): string => `${entry.taskKey ?? entry.taskId} ${entry.taskTitle ?? ''}`.trimEnd();
const span = (entry: WorklogDTO): string => `${dayAndClock(entry.startedAtUtc)}-${clock(new Date(endOf(entry)))}`;

function dataOf(entry: WorklogDTO) {
  return { code: codeOf(entry.id), taskKey: entry.taskKey ?? entry.taskId, day: dayOf(entry), ...duration(entry.durationSeconds), note: entry.comment };
}
