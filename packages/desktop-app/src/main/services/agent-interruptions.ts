import { ActiveSessionDTO } from '../../shared/dtos';
import { AgentAnswer } from '../../shared/agent-protocol';
import { checkAdHocTitle, InterruptionToPlaceDTO } from '../../shared/interruption';
import { formatHoursAndMinutes } from '../../shared/time-format';
import {
  afterUndo, AgentContext, AgentRefusal, askForClosedWeek, ASK_THEN_CONFIRM, clock, codeOf, dayAndClock, duration, isCodeOf, need, UNDO_ONLY
} from './agent-context';

/** An interruption that waits to be placed, a line: when, how long, its name, and the code that names it. */
export function describeWaiting(item: InterruptionToPlaceDTO): string {
  return `- ${dayAndClock(item.startedAtUtc)}-${clock(new Date(item.endedAtUtc))} ${formatHoursAndMinutes(item.durationSeconds)} ${item.title}`
    + `${item.interruptedTaskKey ? ` (during ${item.interruptedTaskKey})` : ''} [code ${codeOf(item.id)}]`;
}

/**
 * Interruptions from an AI agent: what the window's Interrupt, its "Which
 * tasks should wait?" and its list to place do, through the same commands.
 */
export class AgentInterruptions {
  constructor(private readonly _context: AgentContext) {}

  /** Refused during another: the window's own ⚡ there ends the first one, which the caller did not ask for. */
  public start(name: string | undefined): AgentAnswer {
    const desk = this.desk();
    // Before it starts: refused after, one with no name would run on.
    const title = name === undefined ? null : checkAdHocTitle(name);
    if (this.running()) {
      throw new AgentRefusal('refused', `An interruption runs already, so nothing changed: stop it first. ${this._context.describeNow()}`);
    }
    desk.start();
    const started = this.running();
    if (title && started) desk.rename(started.interruption!.id, title);
    const held = started?.interruption?.waiting.length ?? 0;
    return this.now(held > 1 ? '\nTo let one of them run through it, use keeps.' : '', '');
  }

  /** The running one, unless a code names one that waits; the only one that waits when none runs. */
  public rename(name: string | undefined, code: string | undefined): AgentAnswer {
    if (!name) throw new AgentRefusal('invalid-request', 'Name the interruption: what it was about.');
    const title = checkAdHocTitle(name);
    const running = this.running();
    const id = !code && running ? running.interruption!.id : this.waiting(code).id;
    this.desk().rename(id, title);
    return this.now('', `The interruption is now "${title}". `);
  }

  public setWaits(taskName: string | undefined, waits: boolean): AgentAnswer {
    if (!taskName) throw new AgentRefusal('invalid-request', 'Name the open task: its key, or its id.');
    const running = this.running();
    if (!running) throw new AgentRefusal('refused', 'No interruption is running, so no task waits for one.');
    const task = this._context.openTask(taskName);
    const { id, waiting } = running.interruption!;
    if (waits && task.status === 'PAUSED') throw new AgentRefusal('refused', `${task.taskKey} is paused already.`);
    if (!waits && task.status === 'TRACKING') throw new AgentRefusal('refused', `${task.taskKey} runs through the interruption already.`);
    if (!waits && !waiting.some(held => held.sessionId === task.sessionId)) {
      throw new AgentRefusal('refused', `${task.taskKey} was paused before the interruption, which does not hold it: it stays paused.`);
    }
    if (!this.desk().setWaits(id, task.sessionId, waits)) throw new AgentRefusal('refused', `Nothing changed. ${this._context.describeNow()}`);
    return this.now('', `${task.taskKey} ${task.taskTitle} ${waits
      ? 'waits for the interruption to end'
      : 'runs through the interruption, from its beginning'}. `);
  }

  public place(taskName: string | undefined, code: string | undefined, confirmed: boolean): AgentAnswer {
    if (!taskName) throw new AgentRefusal('invalid-request', 'Name the task the time goes to: its key, or its id.');
    const item = this.waiting(code);
    const task = this._context.findTask(taskName);
    askForClosedWeek(this._context, confirmed, item.startedAtUtc);
    this.desk().place(item.id, task.id);
    return this._context.answer(
      `"${item.title}" is placed on ${task.key} ${task.title}: ${formatHoursAndMinutes(item.durationSeconds)}, from ${dayAndClock(item.startedAtUtc)}. ${afterUndo(this._context.actions())}`,
      { placed: item.title, on: task.key, ...duration(item.durationSeconds) }
    );
  }

  public keepOff(code: string | undefined): AgentAnswer {
    const item = this.waiting(code);
    this.desk().keepOff(item.id);
    return this._context.answer(
      `"${item.title}" is kept in SprintTicker: ${formatHoursAndMinutes(item.durationSeconds)}, never sent to ${this._context.sources.providerName()}. This cannot be undone.`,
      { kept: item.title, ...duration(item.durationSeconds) }
    );
  }

  /** One that waits, always by its code: a plain discard is about what is timed now. */
  public discard(code: string, confirmed: boolean): AgentAnswer {
    const item = this.waiting(code);
    const time = formatHoursAndMinutes(item.durationSeconds);
    if (!confirmed) {
      throw new AgentRefusal('needs-confirmation', `Discarding the interruption "${item.title}" loses ${time}: it is logged nowhere. ${ASK_THEN_CONFIRM}`);
    }
    if (!this.desk().discard(item.id)) throw new AgentRefusal('refused', 'SprintTicker did not discard it.');
    return this._context.answer(`Discarded the interruption "${item.title}": ${time}, logged nowhere. ${UNDO_ONLY}`,
      { discarded: item.title, lost: duration(item.durationSeconds) });
  }

  /**
   * The one a command acts on: named by its code, or the only one that waits.
   * While another runs, the only one that waits is no answer either: "this
   * call" may mean the one the user is in.
   */
  private waiting(code: string | undefined): InterruptionToPlaceDTO {
    const all = this._context.sources.toPlace();
    const list = () => all.map(describeWaiting).join('\n');
    if (code) {
      const named = all.filter(item => isCodeOf(code, item.id));
      if (named.length === 1) return named[0];
      const why = named.length > 1 ? `Several interruptions wait under the code ${code}` : `No interruption waits under the code ${code}`;
      throw new AgentRefusal(named.length > 1 ? 'invalid-request' : 'not-found',
        `${why}, so nothing changed.${all.length ? ` These wait:\n${list()}` : ' None waits to be placed.'}`);
    }
    if (all.length === 0) {
      throw new AgentRefusal('refused', this.running() ? 'The interruption is still running: stop it first.' : 'No interruption waits to be placed.');
    }
    if (all.length === 1 && !this.running()) return all[0];
    throw new AgentRefusal('invalid-request', `${all.length === 1 ? 'One interruption waits and another runs' : `${all.length} interruptions wait`}`
      + `, so nothing changed: say which one, with --interruption <code>.\n${list()}`);
  }

  private running(): ActiveSessionDTO | null {
    const session = this._context.sources.session();
    return session?.interruption ? session : null;
  }

  private desk() {
    return need(this._context.actions().interruptions);
  }

  private now(after: string, before: string): AgentAnswer {
    return this._context.answer(`${before}${this._context.describeNow()}${after}`, this._context.nowData());
  }
}
