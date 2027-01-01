import { ActiveSessionDTO, ArgumentException, ArgumentNullException, ProjectDTO, TaskDTO, WorklogDTO } from '../../shared/dtos';
import {
  AGENT_PROTOCOL_VERSION,
  AgentAnswer,
  AgentRequest,
  agentCommand
} from '../../shared/agent-protocol';
import { addLocalDays, localDateKey } from '../../shared/local-date';
import { formatHoursAndMinutes } from '../../shared/time-format';
import { describeSends, summarizeDay } from '../../shared/day-summary';
import { openWorkOf, ranTogether, timeOnTasksSeconds, WorkedEntry, workTimeSeconds } from '../../shared/worked-time';
import { twoTotals, WORK_TIME } from '../../shared/words';
import { buildWeekSheet, WEEK_NO_PROJECT } from '../../shared/week-sheet';
import { checkWeek, describeWeekCheck } from '../../shared/week-issues';
import { openSpans } from '../../shared/open-tasks';
import { weekStartKey } from '../../shared/working-days';
import { SYNC_STATE_WORDS } from '../../shared/sync-state-words';
import { matchesSearch } from '../../shared/task-picker';
import { END_THE_INTERRUPTION_FIRST, taskToGoBackTo } from '../../shared/interruption';
import { finishNeedsConfirmation } from '../../shared/task-left';
import { ADHOC_PROJECT_ID } from '../../shared/adhoc-project';
import { OWN_PROJECT_PROVIDER_ID } from '../../shared/local-provider';
import { checkOwnWork, OWN_WORK_FIELD_MAX } from '../../shared/own-work';
import {
  afterUndo, AgentActions, AgentContext, AgentReadSources, AgentRefusal, ASK_THEN_CONFIRM, clock, codeOf, duration, localIso, need, plural, UNDO_ONLY
} from './agent-context';
import { AgentCorrections } from './agent-corrections';
import { AgentDay } from './agent-day';
import { AgentInterruptions, describeWaiting } from './agent-interruptions';

export { AgentRefusal, localIso };
export type { AgentActions, AgentDesk, AgentReadSources } from './agent-context';

/** How far back "last-working-day" looks before giving up: a fortnight off. */
const WORKING_DAY_LOOKBACK = 14;
/** Tasks a search names before "and N more": enough to choose from, short enough to read. */
const SEARCH_SHOWN = 15;
/** What `ArgumentException` adds for a developer, and a reader of the answer has no use for. */
const PARAMETER_SUFFIX = / \(Parameter '[^']*'\)$/;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Answers an AI agent's questions (AGENT-INTERFACE.md §3) from what the
 * window reads, worded as the window words it. Every rule the answer needs --
 * which day "yesterday" is, the totals, a state's word -- is decided here, so
 * the command-line tool and the MCP server only forward and print.
 *
 * The reads go through `AgentReadSources`, readers only; the writes through
 * `AgentActions`, the window's own commands. Without actions, every write
 * is refused.
 */
export class AgentService {
  private readonly _now: () => Date;
  private readonly _interruptions: AgentInterruptions;
  private readonly _corrections: AgentCorrections;
  private readonly _day: AgentDay;

  constructor(private readonly _sources: AgentReadSources, private readonly _actions: AgentActions | null = null) {
    if (!_sources) throw new ArgumentNullException('sources');
    this._now = _sources.now ?? (() => new Date());
    const context: AgentContext = {
      sources: _sources,
      actions: () => this.actions(),
      answer: (text, data) => this.answer(text, data),
      describeNow: () => this.describeNow(),
      nowData: () => this.nowData(),
      openTask: name => this.target(name).session,
      findTask: name => this.findTask(name),
      resolveDay: name => this.resolveDay(name)
    };
    this._interruptions = new AgentInterruptions(context);
    this._corrections = new AgentCorrections(context);
    this._day = new AgentDay(context);
  }

  /**
   * Runs the command named `name` with `request`'s parameters.
   *
   * @throws AgentRefusal for an unknown command, a parameter it cannot read,
   * or what the app refuses: its reason is the answer, never "it failed".
   */
  public run(name: string, request: AgentRequest = {}): AgentAnswer {
    try {
      return this.dispatch(name, request);
    } catch (err) {
      if (err instanceof ArgumentException) throw new AgentRefusal('refused', err.message.replace(PARAMETER_SUFFIX, ''));
      throw err;
    }
  }

  private dispatch(name: string, request: AgentRequest): AgentAnswer {
    const command = agentCommand(name);
    if (!command) throw new AgentRefusal('not-found', `No command "${name}".`);
    const text = (key: string): string | undefined => {
      const value = request[key];
      if (value === undefined || value === null || value === '') return undefined;
      if (typeof value !== 'string') throw new AgentRefusal('invalid-request', `"${key}" is text.`);
      return value.trim();
    };
    const flag = (key: string): boolean => {
      const value = request[key];
      // Refused rather than read as no: "alongside" misread stops a task.
      if (value !== undefined && value !== null && typeof value !== 'boolean') throw new AgentRefusal('invalid-request', `"${key}" is true or false.`);
      return value === true;
    };
    const openTask = (): string | undefined => {
      const name = text('task');
      // Empty, as from a script's unset variable, is no way to say "the one running".
      if (!name && request.task !== undefined && request.task !== null) throw new AgentRefusal('invalid-request', '--task needs a task: its key, or its id.');
      return name;
    };
    const interruption = (): string | undefined => {
      const code = text('interruption');
      if (!code && request.interruption !== undefined && request.interruption !== null) throw new AgentRefusal('invalid-request', '--interruption needs a code, from to-place.');
      return code;
    };
    switch (command.name) {
      case 'now': return this.now();
      case 'day': return this.day(text('day'), flag('codes'));
      case 'week': return this.week(text('week'));
      case 'check': return this.check(text('week'));
      case 'to-place': return this.toPlace();
      case 'tasks': return this.tasks(text('search'));
      case 'start': return this.start(text('task'), flag('alongside'));
      case 'stop': return this.stop(text('note'), openTask());
      case 'done': return this.done(request.confirmed === true, openTask());
      case 'pause': return this.pause(openTask());
      case 'resume': return this.resume(openTask());
      case 'main': return this.main(text('task'));
      case 'start-own': return this.startOwn(text('name'), text('project'), text('note'));
      case 'discard': {
        const code = interruption();
        if (code) return this._interruptions.discard(code, flag('confirmed'));
        return this.discard(flag('confirmed'), openTask());
      }
      case 'interrupt': return this._interruptions.start(text('name'));
      case 'name': return this._interruptions.rename(text('name'), interruption());
      case 'keeps': return this._interruptions.setWaits(text('task'), false);
      case 'waits': return this._interruptions.setWaits(text('task'), true);
      case 'place': return this._interruptions.place(text('task'), interruption(), flag('confirmed'));
      case 'add-time':
        return this._corrections.add(text('task'), text('day'), { from: text('from'), to: text('to'), note: text('note') }, flag('confirmed'));
      case 'correct':
        return this._corrections.correct(text('code'), { from: text('from'), to: text('to'), note: text('note') }, flag('confirmed'));
      case 'move': return this._corrections.move(text('code'), text('task'), flag('confirmed'));
      case 'split': return this._corrections.split(text('code'), text('at'), text('task'), flag('confirmed'));
      case 'delete': return this._corrections.remove(text('code'), flag('confirmed'));
      case 'lunch': return this._day.lunch();
      case 'away': return this._day.away();
      case 'back': return this._day.back();
      case 'stand-up': return this._day.joinStandup();
      case 'end-day': return this._day.endDay(flag('confirmed'));
      case 'send-again': return this._day.sendAgain();
      case 'keep-off': return this._interruptions.keepOff(interruption());
      case 'undo': return this.undo();
      default: throw new AgentRefusal('not-found', `No command "${name}".`);
    }
  }

  private answer<T>(text: string, data: T): AgentAnswer<T> {
    return { protocol: AGENT_PROTOCOL_VERSION, readAt: localIso(this._now()), text, data };
  }

  // ---- now

  private now(): AgentAnswer {
    return this.answer(this.describeNow(), this.nowData());
  }

  /**
   * What is timed now. One task, or an interruption and the task it holds, is
   * a sentence; several tasks are a line each, the main one named. A task kept
   * running through an interruption is listed too: "it holds" says paused.
   */
  private describeNow(): string {
    const session = this._sources.session();
    const open = this._sources.openSessions();
    const listed = open.length > 1 || Boolean(session?.interruption && open.some(task => task.status === 'TRACKING'));
    if (!session || !listed) return describeSession(session);
    const running = open.filter(task => task.status === 'TRACKING').length;
    return `${session.interruption ? `${describeInterruption(session)} ` : ''}`
      + `${plural(open.length, 'task is', 'tasks are')} open, ${running || 'none'} running:\n${describeOpen(open)}`;
  }

  /** `running` is what commands act on without a name, as before several tasks; `openTasks` is every one open. */
  private nowData() {
    const session = this._sources.session();
    return {
      running: session ? sessionData(session) : null,
      openTasks: this._sources.openSessions().map((task, i) => ({ ...sessionData(task), id: task.taskId, main: i === 0 }))
    };
  }

  // ---- day

  /** `codes` adds to each entry the code that names it, for a correction; left out, the answer is easier to read. */
  private day(name: string | undefined, codes = false): AgentAnswer {
    const dateKey = this.resolveDay(name ?? 'today');
    const entries = [...this._sources.worklogsOn(dateKey)].sort((a, b) => a.startedAtUtc.localeCompare(b.startedAtUtc));
    const summary = summarizeDay(entries);
    const sends = describeSends(entries);
    const session = dateKey === localDateKey(this._now()) ? this._sources.session() : null;
    const provider = this._sources.providerName();
    const two = bothTotals(summary.totalSeconds, entries);
    const withRunning = session && this._sources.openSessions().length > 1 ? this.todayWithRunning(dateKey, entries, session) : null;

    const lines = [
      `${weekdayName(dateKey)} ${dateKey}: ${entries.length === 0
        ? 'nothing logged.'
        : `${two ? `${two.text},` : `${formatHoursAndMinutes(summary.totalSeconds)} logged`} over ${plural(summary.tasks.length, 'task', 'tasks')}, ${plural(entries.length, 'entry', 'entries')}${sends ? ` (${sends})` : ''}.${two ? ` ${two.note}` : ''}`}`
    ];
    if (summary.tasks.length > 0) {
      lines.push('', 'By task:');
      for (const share of summary.tasks) lines.push(`- ${share.key} ${share.title}: ${formatHoursAndMinutes(share.seconds)}`);
      lines.push('', 'Entries, in the order worked:');
      for (const entry of entries) lines.push(`- ${describeEntry(entry)}${codes ? ` [code ${codeOf(entry.id)}]` : ''}`);
    }
    if (session) lines.push('', `Running now, not in the total: ${this.describeNow()}`);
    if (withRunning) lines.push('', `With what runs now, today is ${withRunning.text}.`);

    return this.answer(lines.join('\n'), {
      day: dateKey,
      weekday: weekdayName(dateKey),
      provider,
      total: duration(summary.totalSeconds),
      onTasks: two ? duration(two.onTasksSeconds) : null,
      sends,
      tasks: summary.tasks.map(share => ({ key: share.key, title: share.title, ...duration(share.seconds) })),
      entries: entries.map(entry => ({ ...(codes ? { code: codeOf(entry.id) } : {}), ...entryData(entry) })),
      ...(session ? this.nowData() : { running: null, openTasks: [] }),
      withRunning: withRunning ? { total: duration(withRunning.seconds), onTasks: withRunning.onTasksSeconds === null ? null : duration(withRunning.onTasksSeconds) } : null
    });
  }

  /**
   * Today as the window's Today counts it: the entries, the interruptions to
   * place and every task open. Given when several are, since adding their
   * times to the total would count the same hour twice.
   */
  private todayWithRunning(dateKey: string, entries: readonly WorklogDTO[], session: ActiveSessionDTO) {
    const open = openWorkOf(session);
    const waiting = this._sources.toPlace().filter(item => localDateKey(new Date(item.startedAtUtc)) === dateKey);
    const counted = [...entries, ...waiting, ...open];
    const seconds = workTimeSeconds(counted);
    const two = bothTotals(seconds, counted, open.length);
    return { seconds, onTasksSeconds: two?.onTasksSeconds ?? null, text: two?.text ?? formatHoursAndMinutes(seconds) };
  }

  // ---- week

  private week(name: string | undefined): AgentAnswer {
    const monday = this.resolveWeek(name);
    const dayKeys = weekDays(monday);
    const entries = this._sources.worklogsBetween(monday, dayKeys[6]);
    const sheet = buildWeekSheet(dayKeys, entries, this._sources.toPlace());
    const provider = this._sources.providerName();

    const two = bothTotals(sheet.total, entries);

    const lines = [
      `Week of ${weekdayName(monday)} ${monday}: ${two ? two.text : `${formatHoursAndMinutes(sheet.total)} logged`}; ${provider} holds ${formatHoursAndMinutes(sheet.providerTotal)}`
        + `${sheet.toPlaceTotal > 0 ? `; ${formatHoursAndMinutes(sheet.toPlaceTotal)} of interruptions to place` : ''}.${two ? ` ${two.note}` : ''}`,
      '',
      'Per day:'
    ];
    for (const day of sheet.days) {
      if (day.seconds === 0 && day.toPlaceSeconds === 0 && !this._sources.isWorkingDay(day.dateKey)) continue;
      lines.push(`- ${weekdayName(day.dateKey)} ${day.dateKey}: ${formatHoursAndMinutes(day.seconds)}`
        + `${day.toPlaceSeconds > 0 ? `, ${formatHoursAndMinutes(day.toPlaceSeconds)} to place` : ''}`);
    }
    if (sheet.projects.length > 0) {
      lines.push('', 'By project and task:');
      for (const project of sheet.projects) {
        lines.push(`- ${project.name}: ${formatHoursAndMinutes(project.total)}`);
        for (const task of project.tasks) lines.push(`  - ${task.key} ${task.title}: ${formatHoursAndMinutes(task.total)}`);
      }
    }

    return this.answer(lines.join('\n'), {
      weekStart: monday,
      provider,
      total: duration(sheet.total),
      onTasks: two ? duration(two.onTasksSeconds) : null,
      atProvider: duration(sheet.providerTotal),
      toPlace: duration(sheet.toPlaceTotal),
      days: sheet.days.map(day => ({
        day: day.dateKey, weekday: weekdayName(day.dateKey), ...duration(day.seconds),
        atProvider: duration(day.providerSeconds), toPlace: duration(day.toPlaceSeconds)
      })),
      projects: sheet.projects.map(project => ({
        name: project.name,
        inAProject: project.name !== WEEK_NO_PROJECT,
        ...duration(project.total),
        tasks: project.tasks.map(task => ({
          key: task.key, title: task.title, ...duration(task.total), perDay: task.perDay
        }))
      }))
    });
  }

  // ---- check

  private check(name: string | undefined): AgentAnswer {
    const monday = this.resolveWeek(name);
    const dayKeys = weekDays(monday);
    const entries = this._sources.worklogsBetween(monday, dayKeys[6]);
    const nowMs = this._now().getTime();
    const provider = this._sources.providerName();
    // As Check my week reads it: a part that cannot be read leaves its item
    // out, never the whole check.
    const result = checkWeek({
      dayKeys,
      entries,
      toPlace: this._sources.toPlace(),
      schedule: this.tryRead(() => this._sources.schedule(), null),
      running: openSpans(this._sources.session(), this._sources.openSessions(), nowMs),
      changes: this.tryRead(() => this._sources.weekChanges(monday), null),
      nowMs,
      providerName: provider,
      dayName: weekdayName,
      clock: ms => clock(new Date(ms))
    });
    const logged = workTimeSeconds(entries);

    const lines = [`Week of ${weekdayName(monday)} ${monday}${result.closed ? ', closed' : ''}: ${describeWeekCheck(logged, result, bothTotals(logged, entries) !== null)}`];
    for (const issue of result.issues) {
      lines.push('', `- ${issue.title}`);
      for (const detail of issue.details) lines.push(`  - ${detail}`);
    }
    return this.answer(lines.join('\n'), {
      weekStart: monday,
      closed: result.closed,
      logged: duration(logged),
      issues: result.issues.map(issue => ({ kind: issue.kind, title: issue.title, details: issue.details }))
    });
  }

  // ---- to place

  private toPlace(): AgentAnswer {
    const waiting = this._sources.toPlace();
    const total = waiting.reduce((sum, item) => sum + item.durationSeconds, 0);
    const lines = [waiting.length === 0
      ? 'No interruption waits to be placed.'
      : `${plural(waiting.length, 'interruption waits', 'interruptions wait')} to be placed: ${formatHoursAndMinutes(total)}.`];
    for (const item of waiting) lines.push(describeWaiting(item));
    return this.answer(lines.join('\n'), {
      total: duration(total),
      interruptions: waiting.map(item => ({
        code: codeOf(item.id),
        title: item.title,
        named: item.name !== null,
        start: localIso(new Date(item.startedAtUtc)),
        end: localIso(new Date(item.endedAtUtc)),
        ...duration(item.durationSeconds),
        during: item.interruptedTaskKey
      }))
    });
  }

  // ---- tasks

  private tasks(search: string | undefined): AgentAnswer {
    if (!search) throw new AgentRefusal('invalid-request', 'Name a key or words of the title to search for.');
    const projects = new Map(this._sources.projects().map(p => [p.id, p]));
    const exact = (t: TaskDTO) => t.key.toLowerCase() === search.toLowerCase();
    const listed = this._sources.listedTasks().filter(t => matchesSearch(t, search, projects.get(t.projectId)));
    const own = this._sources.ownTasks().filter(t => matchesSearch(t, search));
    // An exact key first: "MG-12" must not lose to MG-120.
    const found = [...listed, ...own].sort((a, b) => Number(exact(b)) - Number(exact(a)));
    const shown = found.slice(0, SEARCH_SHOWN);
    const lines = [found.length === 0 ? `No task matches "${search}".` : `${plural(found.length, 'task matches', 'tasks match')} "${search}":`];
    for (const task of shown) lines.push(`- ${describeTask(task, projects.get(task.projectId))}`);
    if (found.length > shown.length) lines.push(`- and ${found.length - shown.length} more: search with more words.`);
    return this.answer(lines.join('\n'), {
      count: found.length,
      tasks: shown.map(task => taskData(task, projects.get(task.projectId)))
    });
  }

  // ---- writes

  private actions(): AgentActions {
    if (!this._actions) throw new AgentRefusal('refused', 'SprintTicker cannot change the timer from here.');
    return this._actions;
  }

  /**
   * The open task a command acts on: the one named, or the only one -- the
   * interruption, during one. With several and no name it is refused with
   * them listed: the main task is the bar's choice, not what the caller said.
   *
   * `sessionId` is set only for a named one, which is then acted on alone.
   */
  private target(name: string | undefined, nothingOpen = 'Nothing is being timed.'): { session: ActiveSessionDTO; sessionId?: string } {
    const session = this._sources.session();
    if (!session) throw new AgentRefusal('refused', nothingOpen);
    const open = this._sources.openSessions();
    if (name) {
      const named = open.filter(task => task.taskId === name || task.taskKey.toLowerCase() === name.toLowerCase());
      if (named.length === 1) return { session: named[0], sessionId: named[0].sessionId };
      if (named.length > 1) throw new AgentRefusal('invalid-request', `Several open tasks are ${name}, so nothing changed: name one by its id.\n${describeOpen(open)}`);
      throw new AgentRefusal('not-found', `${name} is not being timed, so nothing changed. ${this.describeNow()}`);
    }
    if (session.interruption || open.length <= 1) return { session };
    throw new AgentRefusal('invalid-request', `Several tasks are open, so nothing changed: say which one, with --task <key>.\n${describeOpen(open)}`);
  }

  private start(taskName: string | undefined, alongside: boolean): AgentAnswer {
    if (!taskName) throw new AgentRefusal('invalid-request', 'Name the task to start: its key, or its id.');
    const actions = this.actions();
    // As the window, the picker and the deck (2026-11-12): an interruption ends first.
    if (actions.isInterrupted()) throw new AgentRefusal('refused', END_THE_INTERRUPTION_FIRST);
    const task = this.findTask(taskName);
    if (alongside) {
      const open = this._sources.openSessions().find(session => session.taskId === task.id);
      actions.startAlongside(task.id);
      const already = open
        ? `${task.key} ${task.title} ${open.status === 'PAUSED' ? 'was paused: the same timer goes on' : 'is already being timed: no second timer'}. `
        : '';
      return this.answer(`${already}${this.describeNow()}`, { stopped: null, ...this.nowData() });
    }
    return this.switchTo(task, () => actions.startTask(task.id, task.title));
  }

  /** A start that stops the main task, which the answer says; nothing at all when it is that task already. */
  private switchTo(task: TaskDTO | null, start: () => void): AgentAnswer {
    const before = this._sources.session();
    if (task && before?.taskId === task.id) {
      return this.answer(`${task.key} ${task.title} is already being timed. ${this.describeNow()}`, this.nowData());
    }
    start();
    const switched = before ? `Stopped ${before.taskKey} ${before.taskTitle} after ${formatHoursAndMinutes(before.elapsedSeconds)}, logged. ` : '';
    return this.answer(`${switched}${this.describeNow()}`, { stopped: before ? sessionData(before) : null, ...this.nowData() });
  }

  /** Work of the user's own: refused as any start is during an interruption. */
  private startOwn(title: string | undefined, project: string | undefined, note: string | undefined): AgentAnswer {
    const work = checkOwnWork({ title, project, note });
    if (!work) {
      throw new AgentRefusal('invalid-request', `Work of your own needs a name. The name, the project and the note are ${OWN_WORK_FIELD_MAX} characters each at most.`);
    }
    const actions = this.actions();
    if (actions.isInterrupted()) throw new AgentRefusal('refused', END_THE_INTERRUPTION_FIRST);
    return this.switchTo(actions.findOwn(work), () => actions.startOwn(work));
  }

  private main(taskName: string | undefined): AgentAnswer {
    if (!taskName) throw new AgentRefusal('invalid-request', 'Name the open task to make the main one: its key, or its id.');
    const actions = this.actions();
    if (actions.isInterrupted()) throw new AgentRefusal('refused', END_THE_INTERRUPTION_FIRST);
    const { session } = this.target(taskName);
    actions.makeMain(session.sessionId);
    return this.answer(`${session.taskKey} ${session.taskTitle} is the main task. ${this.describeNow()}`, this.nowData());
  }

  /** Never one that waits to be placed: without a name it is what is timed now, and that alone. */
  private discard(confirmed: boolean, taskName: string | undefined): AgentAnswer {
    const { session, sessionId } = this.target(taskName);
    const what = session.interruption ? `the interruption "${session.interruption.title}"` : `${session.taskKey} ${session.taskTitle}`;
    if (!confirmed) {
      throw new AgentRefusal('needs-confirmation',
        `Discarding ${what} loses ${formatHoursAndMinutes(session.elapsedSeconds)}: it is logged nowhere. ${ASK_THEN_CONFIRM}`);
    }
    const result = this.actions().ending.discard(sessionId);
    if (!result.success) throw new AgentRefusal('refused', 'SprintTicker did not discard it.');
    return this.answer(
      `Discarded ${what}: ${formatHoursAndMinutes(result.discardedSeconds)}, logged nowhere. `
        + `${UNDO_ONLY} ${this.describeNow()}`,
      { discarded: sessionData(session), lost: duration(result.discardedSeconds), ...this.nowData() }
    );
  }

  private undo(): AgentAnswer {
    const undo = need(this.actions().undo);
    const last = undo.current();
    if (!last) {
      throw new AgentRefusal('refused', `There is nothing to take back: an action can be undone for ten seconds, once. ${this.describeNow()}`);
    }
    if (!undo.run()) throw new AgentRefusal('refused', `"${last.label}" could not be taken back: it stands. ${this.describeNow()}`);
    return this.answer(`Taken back: ${last.label}. ${this.describeNow()}`, { undone: last.label, ...this.nowData() });
  }

  private stop(note: string | undefined, taskName: string | undefined): AgentAnswer {
    const { session, sessionId } = this.target(taskName);
    const interruption = session.interruption;
    // Read before: the stand-up's end starts them only after this answer.
    const standup = this.actions().day?.standupReturns() ?? [];
    const returning = session.sessionId === this._sources.session()?.sessionId && standup.length > 0
      ? ` Starting again now: ${standup.join(', ')}.` : '';
    const result = this.actions().ending.complete(note, false, sessionId);
    if (!result.success) throw new AgentRefusal('refused', 'SprintTicker did not stop it.');
    // Its words are its name, given in the window; lost in silence, the
    // caller would take the note for kept.
    const noteLost = note ? ' The note was not kept: an interruption has none. Name it in SprintTicker.' : '';
    const text = interruption
      ? `Ended the interruption "${interruption.title}" after ${formatHoursAndMinutes(session.elapsedSeconds)}: it waits to be placed.${noteLost} ${this.describeNow()}`
      : `Stopped ${session.taskKey} ${session.taskTitle}: ${formatHoursAndMinutes(result.loggedSeconds)} logged. `
        + `${afterUndo(this.actions())}${returning}${this.stillOpen()}`;
    return this.answer(text, { stopped: sessionData(session), logged: duration(result.loggedSeconds), ...this.nowData() });
  }

  /** What goes on after a stop, said apart; nothing when no task is left. */
  private stillOpen(): string {
    return this._sources.session() ? `\n${this.describeNow()}` : '';
  }

  private done(confirmed: boolean, taskName: string | undefined): AgentAnswer {
    const { session, sessionId } = this.target(taskName);
    if (session.interruption) throw new AgentRefusal('refused', 'An interruption is no task to mark done: stop it instead.');
    // Done moves the ticket at the provider: asked always, as the deck's
    // second press (S29). An agent's call is not the user's word.
    if (!confirmed) {
      // Work of the user's own is at no provider: naming the active one
      // told the agent a ticket would move that does not exist (2.0.2 rc1).
      if (session.isAdHoc || session.providerId === OWN_PROJECT_PROVIDER_ID) {
        throw new AgentRefusal('needs-confirmation',
          `Marking ${session.taskKey} done finishes it; it is kept on this computer. Ask the user, then call again with confirmed.`);
      }
      const notTheirs = finishNeedsConfirmation(session) ? ' It is no longer theirs at the provider.' : '';
      throw new AgentRefusal('needs-confirmation',
        `Marking ${session.taskKey} done changes it at ${this._sources.providerName()}.${notTheirs} Ask the user, then call again with confirmed.`);
    }
    const result = this.actions().ending.complete(undefined, true, sessionId);
    if (!result.success) throw new AgentRefusal('refused', 'SprintTicker did not finish it.');
    return this.answer(
      `Done: ${session.taskKey} ${session.taskTitle}, ${formatHoursAndMinutes(result.loggedSeconds)} logged. `
        + `The user can undo it in SprintTicker for ten seconds.${this.stillOpen()}`,
      { finished: sessionData(session), logged: duration(result.loggedSeconds), ...this.nowData() }
    );
  }

  private pause(taskName: string | undefined): AgentAnswer {
    const { session, sessionId } = this.target(taskName);
    if (session.status !== 'TRACKING') throw new AgentRefusal('refused', `${taskName ? session.taskKey : 'It'} is paused already.`);
    this.actions().pause(sessionId);
    return this.answer(this.describeNow(), this.nowData());
  }

  private resume(taskName: string | undefined): AgentAnswer {
    const { session, sessionId } = this.target(taskName, 'Nothing is paused.');
    if (session.status !== 'PAUSED') throw new AgentRefusal('refused', `${taskName ? session.taskKey : 'It'} is not paused.`);
    const actions = this.actions();
    // A task an interruption holds comes back with its end, as in the window.
    if (sessionId && actions.isInterrupted()) throw new AgentRefusal('refused', END_THE_INTERRUPTION_FIRST);
    actions.resume(sessionId);
    return this.answer(this.describeNow(), this.nowData());
  }

  /**
   * The task named by its id, or by its key among the listed tasks and the
   * user's own work. A key several tasks share -- the user's own work all
   * carries one -- is refused with them, to choose by id.
   */
  private findTask(name: string): TaskDTO {
    const all = [...this._sources.listedTasks(), ...this._sources.ownTasks()];
    const byId = all.find(t => t.id === name);
    if (byId) return byId;
    const byKey = all.filter(t => t.key.toLowerCase() === name.toLowerCase());
    if (byKey.length === 1) return byKey[0];
    const projects = new Map(this._sources.projects().map(p => [p.id, p]));
    if (byKey.length > 1) {
      throw new AgentRefusal('invalid-request', `Several tasks are ${name}: start one by its id.\n`
        + byKey.map(t => `- ${describeTask(t, projects.get(t.projectId))}`).join('\n'));
    }
    throw new AgentRefusal('not-found', `No task ${name} in the lists: search with find_tasks.`);
  }

  // ---- days and weeks

  /**
   * A day's key from its name, on the app's clock: the client and the app
   * never disagree about which day "yesterday" is.
   */
  public resolveDay(name: string): string {
    const today = localDateKey(this._now());
    switch (name.toLowerCase()) {
      case 'today': return today;
      case 'yesterday': return addLocalDays(today, -1);
      case 'last-working-day': {
        for (let back = 1; back <= WORKING_DAY_LOOKBACK; back++) {
          const key = addLocalDays(today, -back);
          if (this._sources.isWorkingDay(key)) return key;
        }
        throw new AgentRefusal('not-found', `No working day in the last ${WORKING_DAY_LOOKBACK} days.`);
      }
      default:
        if (DATE_KEY.test(name) && localDateKey(new Date(`${name}T12:00:00`)) === name) return name;
        throw new AgentRefusal('invalid-request', `"${name}" is not a day: today, yesterday, last-working-day or YYYY-MM-DD.`);
    }
  }

  /** The Monday of the week named, by a word or any of its days. */
  public resolveWeek(name: string | undefined): string {
    const thisMonday = weekStartKey(localDateKey(this._now()));
    switch ((name ?? 'this-week').toLowerCase()) {
      case 'this-week': return thisMonday;
      case 'last-week': return addLocalDays(thisMonday, -7);
      default: return weekStartKey(this.resolveDay(name!));
    }
  }

  private tryRead<T>(read: () => T, otherwise: T): T {
    try {
      return read();
    } catch (err) {
      console.warn('[AgentService] A part of the answer could not be read:', err);
      return otherwise;
    }
  }
}

const weekDays = (monday: string): string[] => Array.from({ length: 7 }, (_, i) => addLocalDays(monday, i));

/**
 * The work time beside the time on tasks, in the window's words, when tasks
 * ran together on purpose; null when one figure says it all.
 */
function bothTotals(workSeconds: number, entries: readonly (WorkedEntry & { alongside?: readonly string[] })[], openTasks = 0) {
  const onTasksSeconds = timeOnTasksSeconds(entries);
  const two = ranTogether(entries, openTasks) ? twoTotals(workSeconds, onTasksSeconds, formatHoursAndMinutes) : null;
  return two && { text: `${two.work} ${WORK_TIME} and ${two.onTasks} on tasks`, note: two.note, onTasksSeconds };
}

function weekdayName(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('en-US', { weekday: 'long' });
}

function describeEntry(entry: WorklogDTO): string {
  const start = new Date(entry.startedAtUtc);
  const end = new Date(start.getTime() + entry.durationSeconds * 1000);
  const state = entry.syncState ? SYNC_STATE_WORDS[entry.syncState].label : null;
  const flags = [state, entry.fromInterruption ? 'from an interruption' : null, entry.adHoc ? 'own work' : null].filter(Boolean);
  return `${clock(start)}-${clock(end)} ${formatHoursAndMinutes(entry.durationSeconds)} ${entry.taskKey ?? entry.taskId} ${entry.taskTitle ?? ''}`.trimEnd()
    + `${flags.length ? ` [${flags.join(', ')}]` : ''}${entry.comment ? ` -- "${entry.comment}"` : ''}`;
}

function entryData(entry: WorklogDTO) {
  const start = new Date(entry.startedAtUtc);
  const end = new Date(start.getTime() + entry.durationSeconds * 1000);
  return {
    taskKey: entry.taskKey ?? entry.taskId,
    taskTitle: entry.taskTitle ?? null,
    project: entry.projectName ?? null,
    start: localIso(start),
    end: localIso(end),
    startUtc: start.toISOString(),
    ...duration(entry.durationSeconds),
    note: entry.comment,
    state: entry.syncState ?? null,
    stateText: entry.syncState ? SYNC_STATE_WORDS[entry.syncState].label : null,
    fromInterruption: entry.fromInterruption === true,
    ownWork: entry.adHoc === true
  };
}

/** The interruption alone, without the tasks it holds. */
function describeInterruption(session: ActiveSessionDTO): string {
  const { title, startedAtUtc } = session.interruption!;
  return `An interruption, "${title}", is ${session.status === 'PAUSED' ? 'paused' : 'running'}: `
    + `${formatHoursAndMinutes(session.elapsedSeconds)} so far since ${clock(new Date(startedAtUtc))}.`;
}

/** The open tasks, a line each, the main one marked; with its id where two share a key. */
function describeOpen(open: readonly ActiveSessionDTO[]): string {
  return open.map((task, i) => {
    const shared = open.filter(other => other.taskKey === task.taskKey).length > 1;
    const marks = [i === 0 ? 'main task' : null, shared ? `id ${task.taskId}` : null].filter(Boolean).join('; ');
    return `- ${describeSession(task, marks ? ` (${marks})` : '')}`;
  }).join('\n');
}

function describeSession(session: ActiveSessionDTO | null, mark = ''): string {
  if (!session) return 'Nothing is being timed.';
  const state = session.status === 'PAUSED' ? 'paused' : 'running';
  const time = formatHoursAndMinutes(session.elapsedSeconds);
  const held = session.interruption;
  if (held) {
    const holds = [held.interruptedTaskKey, held.interruptedTaskTitle].filter(Boolean).join(' ');
    return `${describeInterruption(session)}${holds ? ` It holds ${holds}, paused.` : ''}`;
  }
  return `${session.taskKey} ${session.taskTitle}${mark} is ${state}: ${time} so far since ${clock(new Date(session.startTimeUtc))}.`
    + `${session.isAdHoc ? ' It is own work, kept in SprintTicker.' : ''}`;
}

function sessionData(session: ActiveSessionDTO) {
  const held = session.interruption;
  return {
    taskKey: session.taskKey,
    taskTitle: session.taskTitle,
    state: session.status === 'PAUSED' ? 'paused' : 'running',
    since: localIso(new Date(session.startTimeUtc)),
    ...duration(session.elapsedSeconds),
    ownWork: session.isAdHoc,
    interruption: held
      ? { title: held.title, since: localIso(new Date(held.startedAtUtc)), holds: taskToGoBackTo(held) }
      : null
  };
}

const STATUS_WORDS: Record<TaskDTO['status'], string> = { todo: 'to do', in_progress: 'in progress', done: 'done' };

function describeTask(task: TaskDTO, project: ProjectDTO | undefined): string {
  const where = task.projectId === ADHOC_PROJECT_ID ? 'own work' : project?.name ?? 'no project';
  return `${task.key} ${task.title} (${where}, ${STATUS_WORDS[task.status] ?? task.status}; id ${task.id})`;
}

function taskData(task: TaskDTO, project: ProjectDTO | undefined) {
  return {
    key: task.key,
    id: task.id,
    title: task.title,
    project: task.projectId === ADHOC_PROJECT_ID ? null : project?.name ?? null,
    status: STATUS_WORDS[task.status] ?? task.status,
    ownWork: task.projectId === ADHOC_PROJECT_ID
  };
}
