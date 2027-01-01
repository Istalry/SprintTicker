import { ActiveSessionDTO } from '../../shared/dtos';
import { AgentAnswer } from '../../shared/agent-protocol';
import { formatHoursAndMinutes } from '../../shared/time-format';
import {
  afterUndo, AgentContext, AgentRefusal, ASK_THEN_CONFIRM, duration, need, plural
} from './agent-context';
import { describeWaiting } from './agent-interruptions';

const nameOf = (task: ActiveSessionDTO): string => `${task.taskKey} ${task.taskTitle}`;
const keysOf = (tasks: readonly ActiveSessionDTO[]): string => tasks.map(task => task.taskKey).join(', ');

/**
 * Lunch, Away, the stand-up, the end of the day and what failed to be sent,
 * from an AI agent: the mode chip's, Join's and End my day's own commands.
 *
 * The schedule still decides after them. A lunch outside its hours, or a
 * return before they end, lasts until its next look at the clock, and the
 * answer says so rather than promise a mode that is about to change.
 */
export class AgentDay {
  constructor(private readonly _context: AgentContext) {}

  public lunch(): AgentAnswer {
    const day = this.desk();
    if (day.mode() === 'LUNCH') return this.nothing('It is lunch already');
    const session = this._context.sources.session();
    const standup = this.standup() !== null;
    day.chooseMode('LUNCH');
    const ended = session?.interruption
      ? ` It ended the interruption "${session.interruption.title}", which waits to be placed.`
      : standup ? ' It ended the stand-up, logged.' : '';
    const hours = day.lunchHours();
    return this.now(`Lunch${hours.isNow ? `, until ${hours.to}` : ''}.${ended}`,
      hours.isNow ? '' : `Your lunch is ${hours.from} to ${hours.to}, so SprintTicker ends this one by itself within a minute.`);
  }

  public away(): AgentAnswer {
    const day = this.desk();
    if (day.mode() === 'AWAY') return this.nothing('The user is away already');
    day.chooseMode('AWAY');
    return this.now('Away. What runs goes on.');
  }

  /** The question "Back at your desk?" stays in the window: which time was work is the user's to say. */
  public back(): AgentAnswer {
    const day = this.desk();
    if (day.mode() === 'WORK') return this.nothing('The user is at work already');
    day.chooseMode('WORK');
    const paused = this._context.sources.session()?.interruption ? [] : this.open().filter(task => task.status === 'PAUSED');
    const hours = day.lunchHours();
    return this.now('Back at work.', [
      paused.length > 0 ? `Still paused: ${keysOf(paused)}. To go on with one, use resume.` : '',
      hours.returns ? `Your lunch is ${hours.from} to ${hours.to}, so SprintTicker goes back to it by itself within a minute, unless a task starts or resumes.` : ''
    ].filter(Boolean).join('\n'));
  }

  public joinStandup(): AgentAnswer {
    const day = this.desk();
    // Joining would end it, as the window's Join does; here nobody sees it end.
    if (this._context.sources.session()?.interruption) {
      throw new AgentRefusal('refused', `An interruption is running, so nothing changed: stop it first. ${this._context.describeNow()}`);
    }
    if (this.standup()) return this._context.answer(`The stand-up is being timed already. ${this._context.describeNow()}`, this._context.nowData());
    const before = this.open();
    day.joinStandup();
    const back = this.standup() ?? [];
    // A paused task makes way too, and does not come back.
    const left = new Set(this.open().map(task => task.sessionId));
    const ended = before.filter(task => !left.has(task.sessionId) && !back.includes(task.taskKey));
    return this.now([
      'The stand-up is being timed.',
      back.length > 0 ? `Stopped and logged until it ends: ${back.join(', ')}.` : '',
      ended.length > 0 ? `Stopped and logged: ${keysOf(ended)}.` : ''
    ].filter(Boolean).join(' '));
  }

  public endDay(confirmed: boolean): AgentAnswer {
    const day = this.desk();
    const open = this.open();
    const interruption = this._context.sources.session()?.interruption ?? null;
    const before = this._context.sources.session();
    if (!confirmed) {
      const waiting = this._context.sources.toPlace();
      throw new AgentRefusal('needs-confirmation', [
        open.length > 0 ? 'Ending the day stops and logs every open task:' : 'No task is open, so ending the day logs nothing.',
        ...open.map(task => `- ${nameOf(task)}${task.status === 'PAUSED' ? ', paused' : ''}: ${formatHoursAndMinutes(task.elapsedSeconds)}`),
        ...(interruption && before ? [`It ends the interruption "${interruption.title}", ${formatHoursAndMinutes(before.elapsedSeconds)} so far, which then waits to be placed.`] : []),
        ...(waiting.length > 0 ? [`${plural(waiting.length, 'interruption waits', 'interruptions wait')} to be placed:`, ...waiting.map(describeWaiting)] : []),
        ASK_THEN_CONFIRM
      ].join('\n'));
    }
    day.end();
    const waiting = this._context.sources.toPlace().length;
    const text = [
      open.length > 0
        ? `The day is ended: ${open.map(task => `${task.taskKey} ${formatHoursAndMinutes(task.elapsedSeconds)}`).join(', ')}, logged.`
        : 'The day is ended. No task was open.',
      interruption && before ? `The interruption "${interruption.title}" ended after ${formatHoursAndMinutes(before.elapsedSeconds)}.` : '',
      waiting > 0 ? `${plural(waiting, 'interruption waits', 'interruptions wait')} to be placed.` : '',
      open.length > 0 || interruption ? afterUndo(this._context.actions()) : '',
      'The computer stays on.'
    ].filter(Boolean).join(' ');
    return this._context.answer(text, {
      stopped: open.map(task => ({ taskKey: task.taskKey, title: task.taskTitle, ...duration(task.elapsedSeconds) })),
      toPlace: waiting
    });
  }

  /** Answers at once; the sending goes on in the app, as after the window's button. */
  public sendAgain(): AgentAnswer {
    const provider = this._context.sources.providerName();
    const { requeued, refused } = need(this._context.actions().sendAgain)();
    const text = [
      requeued > 0
        ? `${plural(requeued, 'entry that failed is', 'entries that failed are')} being sent to ${provider} again: day says later whether they arrived.`
        : 'No entry failed, so there is nothing to send again.',
      refused > 0
        ? `${provider} refused ${plural(refused, 'entry', 'entries')} for good, so ${refused === 1 ? 'it is' : 'they are'} not sent again: move ${refused === 1 ? 'it' : 'them'} to another task.`
        : ''
    ].filter(Boolean).join(' ');
    return this._context.answer(text, { requeued, refused });
  }

  private nothing(why: string): AgentAnswer {
    return this._context.answer(`${why}, so nothing changed. ${this._context.describeNow()}`, this.data());
  }

  private now(before: string, after = ''): AgentAnswer {
    return this._context.answer(`${before} ${this._context.describeNow()}${after ? `\n${after}` : ''}`, this.data());
  }

  private data(): object {
    return { mode: this.desk().mode(), ...this._context.nowData() };
  }

  private open(): ActiveSessionDTO[] {
    return this._context.sources.openSessions();
  }

  /** The tasks the stand-up's end starts again, when it runs; null when it does not. */
  private standup(): string[] | null {
    return this.desk().standupReturns();
  }

  private desk() {
    return need(this._context.actions().day);
  }
}
