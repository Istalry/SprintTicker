import type { UserMode } from '../../shared/dtos';
import { END_MY_DAY } from '../../shared/words';
import { powerMonitor, BrowserWindow } from 'electron';
import { IPCChannel } from '../../shared/ipc-channels';
import { PriorityPreemptionEngine } from './priority-preemption-engine';
import { SettingsRepository } from '../db/repositories/settings-repository';
import { TimeTrackingEngine } from '../engine/time-tracking-engine';
import { DisplayRenderer } from '../hardware/display-renderer';
import { ScheduleSettingsDTO, ArgumentException, ArgumentNullException, ActiveSessionDTO, CeremonyPromptDTO, ResumePromptDTO, StandupTaskDTO, WeekEndedDTO, StandupRunningDTO } from '../../shared/dtos';
import type { PromptAnnouncement, PromptOutlet } from '../windows/prompt-outlet';
import { FlowSettingKey, readStandupTask } from '../../shared/flow-settings';
import { DAILY_STANDUP_TITLE, LunchHours, normalizeScheduleSettings } from '../../shared/schedule-defaults';
import { addLocalDays, atLocalTime, localDateKey, localMidnight } from '../../shared/local-date';
import { weekStartKey } from '../../shared/working-days';
import { WorkingCalendar } from './working-calendar';
import { RESUME_PROMPT_EVENT } from '../../shared/priority-defaults';
import { WORKLOG_COMMENTS } from '../../shared/worklog-comments';
import { InterruptionSource } from '../../shared/interruption';
import type { InterruptionEnded } from '../engine/time-tracking-engine';
import type { AwaySpan } from './reminder-service';

/**
 * The task to come back to after a break, and the day of the break. Lunch
 * pauses the session (redesign P8b, D1): `heldSessionId` names the session
 * paused, which "Back at your desk?" resumes, and `pausedFor` what paused
 * it -- `away` only in an entry stored before Away stopped pausing
 * (2026-11-17). An entry without it is a task to start again -- the
 * stand-up's, ended during lunch, or one stored by an earlier version.
 */
interface LunchResume {
  taskId: string;
  isAdHoc: boolean;
  customTitle?: string;
  projectId: string;
  taskKey?: string;
  dateKey: string;
  heldSessionId?: string;
  pausedFor?: 'lunch' | 'away';
  /**
   * When the break ended for the app: written the first time "Back at your
   * desk?" is asked, so a restart before the answer keeps it. Resume counts
   * from it.
   */
  breakEndedAtUtc?: string;
  /** The other tasks that ran beside this one: they come back with it. */
  also?: LunchResume[];
  /** The main task was another one, paused: it stays the main one when these come back. */
  besideMain?: boolean;
}

function isLunchResume(value: unknown): value is LunchResume {
  const v = value as Partial<LunchResume> | null;
  return (
    typeof v === 'object' && v !== null &&
    typeof v.taskId === 'string' && typeof v.projectId === 'string' &&
    typeof v.isAdHoc === 'boolean' && typeof v.dateKey === 'string'
  );
}

/**
 * What set a task aside to come back when it ends: the stand-up, which
 * restarts it on its own unless it left the user's lists, or an
 * interruption, which always asks.
 */
type SetAsideReason = 'standup' | 'interruption';

/** The task set aside, and the session that replaced it: its end brings the task back. */
interface SetAside extends LunchResume {
  endsWith: string;
  after: SetAsideReason;
}

function isSetAside(value: unknown): value is SetAside {
  const v = value as Partial<SetAside> | null;
  return isLunchResume(value) && typeof v?.endsWith === 'string' && (v.after === 'standup' || v.after === 'interruption');
}

/** The stand-up's entry before the set-aside was shared, under its old key. */
function isLegacyStandupResume(value: unknown): value is LunchResume & { standupSessionId: string } {
  return isLunchResume(value) && typeof (value as { standupSessionId?: unknown }).standupSessionId === 'string';
}

/** Every task an entry brings back, its own first. */
function tasksOf(entry: LunchResume): LunchResume[] {
  return [entry, ...(Array.isArray(entry.also) ? entry.also.filter(isLunchResume) : [])];
}

/** The task part of a set-aside entry, with the tasks that come back beside it. */
function taskOf(entry: SetAside): LunchResume {
  return {
    ...(entry.also ? { also: entry.also } : {}),
    ...(entry.besideMain ? { besideMain: true } : {}),
    taskId: entry.taskId,
    isAdHoc: entry.isAdHoc,
    customTitle: entry.customTitle,
    projectId: entry.projectId,
    taskKey: entry.taskKey,
    dateKey: entry.dateKey
  };
}

/**
 * The question asked before restarting a task, and what stopped it. After an
 * interruption of this model the task was never stopped: `heldSessionId`
 * names the session held for it, which Yes resumes rather than restarts.
 */
type ResumeQuestion = LunchResume & {
  after: ResumePromptDTO['after'];
  unlisted: boolean;
  heldSessionId?: string;
  interruptionEndedAtUtc?: string;
};

/**
 * Whether the session is the stand-up the app switches to: the local Daily
 * Standup, or the task the user chose for it (P8c2).
 */
function isStandupSession(session: ActiveSessionDTO | null, standupTask: StandupTaskDTO | null = null): boolean {
  if (!session || session.interruption) return false;
  if (standupTask && session.taskId === standupTask.taskId) return true;
  return session.isAdHoc && session.taskTitle === DAILY_STANDUP_TITLE;
}



/**
 * Service that automatically monitors Windows session locks/sleep events and lunch schedules,
 * switching context modes, auto-pausing active tasks during lunch, and rendering dedicated screens.
 */
export class ContextScheduleService {
  private static readonly CHECK_INTERVAL_MS = 30000; // 30 seconds
  /**
   * The session lunch stopped. In the database rather than in memory: kept in
   * a field, a restart during lunch forgot it, and the task never came back.
   */
  public static readonly LUNCH_RESUME_KEY = 'lunch_resume';
  /** The day the user chose to work through lunch: it does not start again that day. */
  public static readonly LUNCH_SKIPPED_KEY = 'lunch_skipped_date';
  /**
   * The task the stand-up or an interruption switched away from, to bring
   * back when the session that replaced it ends. One entry, whose `also`
   * are the tasks that ran beside it.
   */
  public static readonly SET_ASIDE_KEY = 'set_aside';
  /** Where the stand-up kept it before the entry was shared; read once, at start. */
  public static readonly LEGACY_STANDUP_RESUME_KEY = 'standup_resume';
  /** The Monday of the last week closed, so a week closes once. */
  public static readonly LAST_WEEK_CLOSED_KEY = 'last_week_closed';
  /** The week just over, until the user has seen it: it survives a restart. */
  public static readonly WEEK_ENDED_KEY = 'week_ended_notice';
  /** The task the stand-up is timed on (D3); unset, the local Daily Standup. */
  public static readonly STANDUP_TASK_KEY = FlowSettingKey.STANDUP_TASK;

  private readonly _priorityEngine: PriorityPreemptionEngine;
  private readonly _settingsRepo: SettingsRepository;
  private readonly _engine: TimeTrackingEngine;
  private readonly _renderer: DisplayRenderer;

  private _getWindow?: () => BrowserWindow | null;
  /** Every window, and a toast when the dashboard is hidden; `_getWindow` alone without it. */
  private _outlet: PromptOutlet | null = null;
  /** The ceremony waiting on an answer: it stays on Today and the mini timer until one. */
  private _ceremonyPrompt: CeremonyPromptDTO | null = null;
  private _lastEodPromptDateString: string | null = null;
  private _lastStandupPromptDateString: string | null = null;
  private _standupSnoozeUntilTimestamp: number | null = null;
  private _eodSnoozeUntilTimestamp: number | null = null;
  private _isInitialCheck = true;
  /** The lunch resume being asked about: its task is no longer the user's. */
  private _resumePrompt: ResumeQuestion | null = null;
  /** The session a task set aside waits on to end; null otherwise. */
  private _setAsideFor: string | null = null;
  /** The open sessions the engine last told us about, and which were timing: to tell a start from a tick. */
  private _lastSeen: ReadonlyMap<string, boolean> = new Map();
  private _timer?: NodeJS.Timeout;
  private readonly _unsubscribeEngine: () => void;
  private readonly _unsubscribeInterruptions: () => void;
  /** Lunch is ending an interruption: "Back?" is not asked over the break. */
  private _endingForLunch = false;
  private readonly _calendar: WorkingCalendar;
  private readonly _weekEndedListeners = new Set<(week: WeekEndedDTO) => void>();
  private readonly _checkListeners = new Set<() => void>();
  private readonly _awayEndedListeners = new Set<(span: AwaySpan) => void>();
  /**
   * When Away began, and the task timing then, if one was: a lock and a
   * sleep after it are one absence, timed from the first.
   */
  private _awaySince: { atUtc: string; session: { sessionId: string; taskKey: string } | null } | null = null;

  constructor(
    priorityEngine: PriorityPreemptionEngine,
    settingsRepo: SettingsRepository,
    engine: TimeTrackingEngine,
    renderer: DisplayRenderer,
    getWindow?: () => BrowserWindow | null,
    calendar?: WorkingCalendar
  ) {
    if (!priorityEngine) throw new ArgumentNullException('priorityEngine');
    if (!settingsRepo) throw new ArgumentNullException('settingsRepo');
    if (!engine) throw new ArgumentNullException('engine');
    if (!renderer) throw new ArgumentNullException('renderer');

    this._priorityEngine = priorityEngine;
    this._settingsRepo = settingsRepo;
    this._engine = engine;
    this._renderer = renderer;
    this._getWindow = getWindow;
    // Without a provider to read holidays from, the weekdays alone decide.
    this._calendar = calendar ?? new WorkingCalendar(settingsRepo);

    this.adoptStoredSetAside();
    this.leaveLostBreakPaused();
    // A session already running when the service starts was not started now.
    this.noteSeen(engine.getCurrentSession());
    this._unsubscribeEngine = engine.subscribe(session => this.onSessionChanged(session));
    // A test double of the engine may have no interruptions to tell of.
    this._unsubscribeInterruptions = typeof engine.onInterruptionEnded === 'function'
      ? engine.onInterruptionEnded(ended => this.onInterruptionEnded(ended))
      : () => undefined;
    this.registerPowerMonitorListeners();
    this.startScheduleTimer();
  }

  /// <summary>
  /// Configures or updates the BrowserWindow getter callback for ceremony IPC messaging.
  /// </summary>
  public setWindowGetter(getWindow: () => BrowserWindow | null): void {
    this._getWindow = getWindow;
  }

  /**
   * Where the questions go: every window, and a toast while the dashboard is
   * hidden. Never the focus (P8c).
   */
  public setPromptOutlet(outlet: PromptOutlet): void {
    this._outlet = outlet;
  }

  /// <summary>
  /// Evaluates current local time against configured stand-up, lunch, and End-of-Day schedules.
  /// </summary>
  public evaluateSchedule(): void {
    try {
      // Read through the normaliser so a row written with only the short
      // aliases resolves identically to one written with the canonical names.
      const settings = normalizeScheduleSettings(
        this._settingsRepo.getSetting<ScheduleSettingsDTO>('schedule_settings', {})
      );

      const now = new Date();
      const currentMinutes = now.getHours() * 60 + now.getMinutes();
      // Everything below compares local time -- getHours() -- so this key must
      // be the local day too. It used to come from toISOString(), the UTC day,
      // which changed mid-afternoon west of UTC and re-fired any ceremony
      // already due. See local-date.ts.
      const todayDateString = localDateKey(now);

      // Once a day it reads the holidays; until then, and if it cannot, it
      // answers from what it read before. It never throws.
      void this._calendar.refresh();
      // A weekend or a holiday prompts for nothing: no stand-up, no lunch
      // split, no wrap-up. Time is still tracked, as on any other day.
      const workingToday = this._calendar.isWorkingDay(todayDateString);
      if (workingToday && this._priorityEngine.getUserMode() !== 'AWAY') this.closeLastWeekIfMissed(todayDateString);

      // 1. Evaluate Daily Stand-Up Schedule
      if (workingToday && settings.enableStandupPrompt !== false) {
        const [suH, suM] = (settings.standupTime || '10:00').split(':').map(Number);
        const standupMins = suH * 60 + suM;
        const isSnoozed = this._standupSnoozeUntilTimestamp !== null && Date.now() < this._standupSnoozeUntilTimestamp;

        if (this._isInitialCheck && currentMinutes > standupMins) {
          // Suppress retroactive prompt if app launched after due time
          this._lastStandupPromptDateString = todayDateString;
        } else if (currentMinutes >= standupMins && this._lastStandupPromptDateString !== todayDateString && !isSnoozed) {
          // Stamped only once the prompt has actually gone out. Marking the day
          // first and then throwing -- `requestRender` rethrows when a render
          // fails -- cancelled the ceremony for the rest of the day.
          this.triggerStandupPrompt();
          this._lastStandupPromptDateString = todayDateString;
          this._standupSnoozeUntilTimestamp = null;
        }
      }

      // 2. Evaluate Lunch Schedule
      const lunch = ContextScheduleService.lunchWindow(settings);
      const isLunchTime = currentMinutes >= lunch.startMins && currentMinutes < lunch.endMins;
      const currentMode = this._priorityEngine.getUserMode();
      // The user started work during lunch: entering it again would stop that
      // session, 30 seconds after they started it.
      const workingThroughLunch =
        this._settingsRepo.getSetting<string | null>(ContextScheduleService.LUNCH_SKIPPED_KEY, null) === todayDateString;

      // Isolated from the End-of-Day evaluation below. These are the only calls
      // here that reach the renderer before it, and `requestRender` rethrows a
      // failed render -- so a lunch screen that could not be drawn used to take
      // the End-of-Day prompt down with it, on this tick and every tick after.
      try {
        // Over when lunch is, or when the interruption it was about has ended.
        if (!isLunchTime || !this.interruptionRunning()) this.closeCeremony('LUNCH');
        if (workingToday && isLunchTime && currentMode !== 'LUNCH' && !workingThroughLunch && this.interruptionRunning()) {
          // S25: lunch would end the call the user is in. It asks instead,
          // in WORK and under Away alike, until answered or lunch is over.
          this.askLunch();
        } else if (workingToday && isLunchTime && currentMode !== 'LUNCH' && currentMode !== 'AWAY' && !workingThroughLunch) {
          this.enterLunchMode();
        } else if (workingToday && isLunchTime && currentMode === 'AWAY' && !workingThroughLunch) {
          // Locked when lunch began. Lunch never leaves Away, but pauses the
          // task Away left timing (an interruption asks, above). Unlocking
          // during the break shows LUNCH.
          this.pauseForBreak('lunch');
        } else if (!isLunchTime && currentMode === 'LUNCH') {
          this.exitLunchMode();
        } else if (!isLunchTime && currentMode === 'WORK' && currentMinutes >= lunch.endMins) {
          // Lunch ended while nothing was here to end it: the app was closed,
          // or Windows was locked -- Away, which lunch never leaves.
          this.resumeAfterLunch();
        }
      } catch (err) {
        console.error('[ContextScheduleService] Lunch mode transition failed:', err);
      }

      // 3. Evaluate End-of-Day Wrap-Up Schedule
      const eodTimeStr = settings.eodWrapUpTime || settings.eodTime || '18:00';
      const [eodH, eodM] = eodTimeStr.split(':').map(Number);
      const eodStartMins = eodH * 60 + eodM;
      const isEodSnoozed = this._eodSnoozeUntilTimestamp !== null && Date.now() < this._eodSnoozeUntilTimestamp;

      if (!workingToday) {
        // Nothing to wrap up on a day off.
      } else if (this._isInitialCheck && currentMinutes > eodStartMins) {
        // Suppress retroactive prompt if app launched after due time
        this._lastEodPromptDateString = todayDateString;
      } else if (currentMinutes >= eodStartMins && this._lastEodPromptDateString !== todayDateString && !isEodSnoozed) {
        this.triggerEodPrompt();
        this._lastEodPromptDateString = todayDateString;
        this._eodSnoozeUntilTimestamp = null;
        // The wrap-up of the week's last working day closes the week.
        if (this._calendar.lastWorkingDayOfWeek(todayDateString) === todayDateString) {
          this.closeWeek(weekStartKey(todayDateString), todayDateString);
        }
      }
    } catch (err) {
      console.warn('[ContextScheduleService] Skipping schedule evaluation due to closed database or system error:', err);
    } finally {
      // In a `finally`, because it used to be the last statement of the `try`.
      // Anything that threw above it -- and the lunch transitions call into the
      // renderer, which rethrows a failed render -- left this `true` forever.
      // Every later tick then took the "suppress retroactive prompt" branch and
      // stamped the day as already prompted, so the End-of-Day prompt silently
      // never fired again until the app was restarted.
      this._isInitialCheck = false;
    }
    // After the day's transitions, so a reminder reads the mode they left.
    for (const listener of this._checkListeners) {
      try {
        listener();
      } catch (err) {
        console.warn('[ContextScheduleService] A check listener failed:', err);
      }
    }
  }

  /** Called after every check, every 30 s: the reminders ride on it (P8d). */
  /**
   * Told when the user comes back from Away -- an unlock, a wake, the mode
   * chip -- with the task that kept timing all along still running, for
   * the reminders to ask about the time away (2026-11-17).
   */
  public onAwayEnded(listener: (span: AwaySpan) => void): () => void {
    this._awayEndedListeners.add(listener);
    return () => this._awayEndedListeners.delete(listener);
  }

  public onChecked(listener: () => void): () => void {
    this._checkListeners.add(listener);
    return () => this._checkListeners.delete(listener);
  }

  /** Whether the session is the stand-up: the local Daily Standup or its chosen task. */
  public isStandup(session: ActiveSessionDTO): boolean {
    return isStandupSession(session, this.getStandupTask());
  }

  /**
   * The stand-up, when it is what runs now, and the task its end starts
   * again (P12d): the set-aside entry waiting on this very session.
   */
  public standupRunning(): StandupRunningDTO | null {
    const session = this._engine.getCurrentSession();
    if (!session || !this.isStandup(session)) return null;
    const waiting = this.waitingOnStandup(session);
    return { returnsToKey: waiting ? waiting.taskKey ?? waiting.customTitle ?? null : null };
  }

  /** Every task the stand-up's end starts again, by key; null when the stand-up is not what runs now. */
  public standupReturns(): string[] | null {
    const session = this._engine.getCurrentSession();
    if (!session || !this.isStandup(session)) return null;
    const waiting = this.waitingOnStandup(session);
    return waiting ? tasksOf(waiting).map(task => task.taskKey ?? task.customTitle ?? task.taskId) : [];
  }

  private waitingOnStandup(session: ActiveSessionDTO): SetAside | null {
    const stored = this._settingsRepo.getSetting<unknown>(ContextScheduleService.SET_ASIDE_KEY, null);
    return isSetAside(stored) && stored.after === 'standup' && stored.endsWith === session.sessionId ? stored : null;
  }

  /** The lunch hours, as `evaluateSchedule` reads them, and whether it would take the user back to lunch now. */
  public lunchHours(now: Date = new Date()): LunchHours {
    const settings = this.schedule();
    const isNow = this.isLunchHour();
    return {
      from: settings.lunchStartTime || settings.lunchStart || '12:30',
      to: settings.lunchEndTime || settings.lunchEnd || '13:30',
      isNow,
      returns: isNow && !this.isWorkingThroughLunch() && !this.interruptionRunning() && this._calendar.isWorkingDay(localDateKey(now))
    };
  }

  /// <summary>
  /// Broadcasts Stand-Up ceremony prompt to hardware display and renderer window.
  /// </summary>
  public triggerStandupPrompt(): void {
    this._renderer.renderCeremonyPrompt('STANDUP', 'Daily Stand-Up');
    const at = this.schedule().standupTime || '10:00';
    // No show(), no focus() (P8c): the card waits on Today and the mini
    // timer until it is answered, and a toast says so if the window is hidden.
    this.askCeremony({ type: 'STANDUP', title: 'Daily Stand-Up', at }, {
      title: `Stand-up at ${at}`,
      body: 'Click to join or skip.'
    });
  }

  /** The ceremony waiting on an answer, for a window opened after it was asked. */
  public getCeremonyPrompt(): CeremonyPromptDTO | null {
    return this._ceremonyPrompt;
  }

  /**
   * Skip today, from the card or the window: the bar's prompt goes too. Its
   * release hands the display back itself; drawing the session after it was
   * the double render of CLAUDE.md §5.
   */
  public skipStandup(): void {
    this.closeCeremony('STANDUP');
    this._priorityEngine.releaseActiveLock('standupPromptPriority');
  }

  /** The end-of-day prompt is answered: the wrap-up was done, or put off. */
  public closeEodPrompt(): void {
    this.closeCeremony('EOD');
  }

  private askCeremony(prompt: CeremonyPromptDTO, announcement: PromptAnnouncement): void {
    this._ceremonyPrompt = prompt;
    this.send(IPCChannel.ON_CEREMONY_PROMPT, prompt);
    this._outlet?.announce(announcement);
  }

  private closeCeremony(type: CeremonyPromptDTO['type']): void {
    if (this._ceremonyPrompt?.type !== type) return;
    this._ceremonyPrompt = null;
    this.send(IPCChannel.ON_CEREMONY_PROMPT, null);
  }

  /**
   * The user is going to the stand-up: the timer switches to the Daily
   * Standup task, and the task it stopped restarts when the stand-up ends.
   * From the window's Join, or OK on the bar's prompt.
   *
   * The switch happens under the prompt's lock and its release draws it, as
   * the lunch restart does -- one render, not the release's and the
   * session's. A stand-up already running is left as it is.
   */
  public joinStandup(joinedAt?: Date): void {
    this.closeCeremony('STANDUP');
    const standupTask = this.getStandupTask();
    if (!isStandupSession(this._engine.getCurrentSession(), standupTask)) {
      // "Joined 5 min ago": the stand-up starts then, and the minutes come
      // off the task it replaces (P8c2). On the task chosen for it, it is
      // sent like any entry; one no longer listed falls back to the local
      // Daily Standup rather than timing work on someone else's task.
      const options = joinedAt ? { startedAt: joinedAt } : {};
      const onTask = standupTask && this._engine.isTaskListed(standupTask.taskId) ? standupTask : null;
      // Every task running makes way for it, not the main one alone.
      if (this.openSessions().length > 1) Object.assign(options, { replacesRunning: true });
      this.switchSettingAside('standup', () => onTask
        ? this._engine.startTask(onTask.taskId, false, undefined, undefined, undefined, options)
        : this._engine.startNamedAdHocTask(DAILY_STANDUP_TITLE, options));
    }
    this._priorityEngine.releaseActiveLock('standupPromptPriority');
  }

  /** The task the stand-up is timed on, or null for the local Daily Standup. */
  public getStandupTask(): StandupTaskDTO | null {
    return readStandupTask(this._settingsRepo.getSetting<unknown>(ContextScheduleService.STANDUP_TASK_KEY, null));
  }

  /** Chooses the stand-up's task; null keeps it local. */
  public setStandupTask(task: StandupTaskDTO | null): void {
    if (task !== null && readStandupTask(task) === null) {
      throw new ArgumentException('The stand-up\'s task needs an id, a key and a title.', 'task');
    }
    // Stored as read back: extra fields from the window are not kept.
    this._settingsRepo.setSetting(ContextScheduleService.STANDUP_TASK_KEY, task === null ? null : readStandupTask(task));
  }

  /**
   * Interrupt: a timer at once, on a new ad-hoc task the user names or
   * assigns afterwards, and the task it stops asked about when it ends --
   * "back to SCRUM-12?". Every surface calls this -- the window, the mini
   * timer, the tray, the bar's paused menu, the Stream Deck, the shortcut --
   * so none keeps a rule of its own.
   *
   * A paused task is set aside too, unlike for the stand-up: the bar reaches
   * Interrupt through its paused menu, so the task is paused by then.
   */
  public interrupt(source: InterruptionSource = 'window', at?: Date): ActiveSessionDTO {
    // The task is held by the engine now (D2), paused for the interruption,
    // so nothing is set aside: Back resumes it where it was.
    return this._engine.startInterruption(at ?? new Date(), source);
  }

  /**
   * An interruption ended without Back: "Back to MG-12?" when it held a task
   * that was running. Not over lunch -- lunch decides what comes after it --
   * and not for a task that was already paused, which Back would leave paused.
   */
  private onInterruptionEnded(ended: InterruptionEnded): void {
    if (ended.how !== 'stop' && ended.how !== 'discard') return;
    const pausedBefore = ended.fragment.interruptedWasPaused && ended.held?.sessionId === ended.fragment.interruptedSessionId;
    if (!ended.held || pausedBefore || this._endingForLunch) return;
    if (this._resumePrompt) return;
    const held = ended.held;
    const unlisted = !held.isAdHoc && !this._engine.isTaskListed(held.taskId);
    this._resumePrompt = {
      ...ContextScheduleService.resumeOf(held),
      after: 'interruption',
      unlisted,
      heldSessionId: held.sessionId,
      ...(ended.fragment.endedAtUtc ? { interruptionEndedAtUtc: ended.fragment.endedAtUtc } : {})
    };
    const prompt = ContextScheduleService.toPromptDto(this._resumePrompt);
    this._renderer.renderResumePrompt('interruption', prompt.taskKey, true);
    this.sendResumePrompt(prompt);
  }

  /**
   * Starts the session `start` makes and sets aside the ones it replaces,
   * to come back when the new one ends: every task that was running, or that
   * an interruption held. One the user had paused stays paused.
   *
   * A session that is itself a set-aside's replacement -- an interruption,
   * the stand-up -- passes on the task it was waiting to bring back: the
   * first task is the one to return to, not the interruption of it. The
   * stop `start` makes is not the end being waited on, so the wait is
   * dropped before it and taken up again after.
   */
  private switchSettingAside(after: SetAsideReason, start: () => ActiveSessionDTO): ActiveSessionDTO {
    const before = this._engine.getCurrentSession();
    const waiting = this.setAsideWaitingOn(before);
    const ran = this.runningBeside(before);
    this._setAsideFor = null;
    const next = start();
    const setsAside = before !== null && (before.status === 'TRACKING' || (after === 'interruption' && before.status === 'PAUSED'));
    const task = waiting ?? (ran
      ? ContextScheduleService.resumeOfAll(ran.filter(session => session.taskId !== next.taskId), before)
      : setsAside ? ContextScheduleService.resumeOf(before) : null);
    if (!task) {
      this.forgetSetAside();
      return next;
    }
    const entry: SetAside = { ...task, dateKey: localDateKey(new Date()), endsWith: next.sessionId, after };
    this._settingsRepo.setSetting(ContextScheduleService.SET_ASIDE_KEY, entry);
    this._setAsideFor = next.sessionId;
    return next;
  }

  /**
   * The tasks running now, the main one first, when several are open; null
   * with one, which the caller knows. During an interruption, those that come
   * back with its end, even one alone: the caller knows only the interruption.
   */
  private runningBeside(current: ActiveSessionDTO | null): ActiveSessionDTO[] | null {
    if (current?.interruption) return this.runningOrWaiting();
    const open = this.openSessions();
    return open.length <= 1 ? null : open.filter(session => session.status === 'TRACKING');
  }

  /** What an interruption's end leaves running: the tasks that wait for it, and those kept running. */
  private runningOrWaiting(): ActiveSessionDTO[] {
    const waiting = new Set(this._engine.getHeldSessions('interruption').map(session => session.sessionId));
    return this.openSessions().filter(session => session.status === 'TRACKING' || waiting.has(session.sessionId));
  }

  /** Every open session, the main one first. A test double of the engine may know only the current one. */
  private openSessions(): ActiveSessionDTO[] {
    if (typeof this._engine.getOpenSessions === 'function') return this._engine.getOpenSessions();
    const current = this._engine.getCurrentSession();
    return current && !current.interruption ? [current] : [];
  }

  /** The task set aside for `session` to end, when it is the session waited on. */
  private setAsideWaitingOn(session: ActiveSessionDTO | null): LunchResume | null {
    if (!session || session.sessionId !== this._setAsideFor) return null;
    const stored = this._settingsRepo.getSetting<unknown>(ContextScheduleService.SET_ASIDE_KEY, null);
    return isSetAside(stored) ? taskOf(stored) : null;
  }

  /** Several sessions as one entry that starts them again together; null without any. */
  private static resumeOfAll(sessions: readonly ActiveSessionDTO[], main: ActiveSessionDTO | null): LunchResume | null {
    const [first, ...others] = sessions.map(session => ContextScheduleService.resumeOf(session));
    if (!first) return null;
    if (others.length > 0) first.also = others;
    if (main && !main.interruption && main.status === 'PAUSED') first.besideMain = true;
    return first;
  }

  /** A session as the entry that starts it again. */
  private static resumeOf(session: ActiveSessionDTO): LunchResume {
    return {
      taskId: session.taskId,
      isAdHoc: session.isAdHoc,
      customTitle: session.taskTitle,
      projectId: session.projectId,
      taskKey: session.taskKey,
      dateKey: localDateKey(new Date())
    };
  }

  /**
   * Ends the day's sessions for the wrap-up, paused ones too, and every
   * restart waiting on them.
   *
   * The restarts are dropped first: the stop's listeners are what restart a
   * task, and the day's end is not the stand-up's. The wrap-up used to stop
   * the session from the IPC handler, so a stand-up still running at wrap-up
   * time brought the task before it back -- to run all night.
   */
  public stopForWrapUp(): void {
    this._setAsideFor = null;
    this.forgetSetAside();
    this.forgetLunchResume();
    if (this._resumePrompt) this.closeResumePrompt();
    // An interruption first, then the session it held: the day ends both.
    if (this._engine.getCurrentSession()?.interruption) {
      this._endingForLunch = true;
      try {
        this._engine.stopInterruption();
      } finally {
        this._endingForLunch = false;
      }
    }
    if (this.openSessions().length > 1) this._engine.stopEverySession(WORKLOG_COMMENTS.WRAP_UP);
    else if (this._engine.getCurrentSession()) this._engine.stopSession(WORKLOG_COMMENTS.WRAP_UP);
  }

  /**
   * The answers to this service's prompts among the actions InputDecoder
   * decodes: after lunch, resume a task that is no longer the user's?; OK on
   * the stand-up's prompt; and INTERRUPT in the paused menu. The bar's keys
   * and the Stream Deck's both reach the decoder, and the decoder reaches
   * this; anything else is not this service's to answer.
   */
  public answerFromBar(action: string): void {
    if (action === 'CONFIRM_RESUME_PROMPT' || action === 'DISMISS_RESUME_PROMPT') {
      this.answerResumePrompt(action === 'CONFIRM_RESUME_PROMPT');
    }
    if (action === 'CONFIRM_STANDUP_PROMPT') {
      this.joinStandup();
    }
    if (action === 'START_INTERRUPTION') {
      this.interrupt('bar');
    }
  }

  /** The Monday of the last week closed, or null before the first close. */
  public getLastWeekClosed(): string | null {
    return this._settingsRepo.getSetting<string | null>(ContextScheduleService.LAST_WEEK_CLOSED_KEY, null);
  }

  /**
   * When the week starting `monday` closed, or null while it is open (Check
   * my week, P9d). The moment is the wrap-up of its last working day, when
   * the close is due -- the close itself may run later, on a laptop left
   * shut, but whatever changed after that wrap-up changed a week over. A
   * week with no working day closes at its end. Only the Monday of the last
   * close is stored, so the moment is computed, never remembered.
   */
  public weekClosedAt(monday: string): Date | null {
    const closed = this.getLastWeekClosed();
    if (closed === null || monday > closed) return null;
    const end = this._calendar.lastWorkingDayOfWeek(monday);
    if (end === null) return localMidnight(addLocalDays(monday, 7));
    const settings = this.schedule();
    return atLocalTime(localMidnight(end), settings.eodWrapUpTime || settings.eodTime || '18:00');
  }

  /// <summary>
  /// The week just over, until the user has seen it; null otherwise.
  /// </summary>
  public getWeekEnded(): WeekEndedDTO | null {
    return this._settingsRepo.getSetting<WeekEndedDTO | null>(ContextScheduleService.WEEK_ENDED_KEY, null);
  }

  /// <summary>
  /// The user has seen the week's notice: it goes, from every window.
  /// </summary>
  public dismissWeekEnded(): void {
    this._settingsRepo.setSetting(ContextScheduleService.WEEK_ENDED_KEY, null);
    this.sendToWindow(IPCChannel.ON_WEEK_ENDED, null);
  }

  /**
   * Called once per week closed, with the week. Where sending the week to
   * a provider's timesheet would hang; for now the window shows it.
   */
  public onWeekEnded(listener: (week: WeekEndedDTO) => void): () => void {
    this._weekEndedListeners.add(listener);
    return () => this._weekEndedListeners.delete(listener);
  }

  /// <summary>
  /// Updates the text of an actively displaying ceremony prompt.
  /// </summary>
  public updateCeremonyPrompt(type: 'STANDUP' | 'EOD' | 'LUNCH', title: string): void {
    this._renderer.renderCeremonyPrompt(type, title);
  }

  /// <summary>
  /// Postpones ceremony prompt evaluation by specified minutes.
  /// </summary>
  public snoozeCeremony(type: 'STANDUP' | 'EOD', minutes: number = 10): void {
    this.closeCeremony(type);
    // Put off, the prompt leaves the bar too: its lock is released, which
    // hands the display back (CLAUDE.md §5). Only closed, End my day's Later
    // left EOD WRAP-UP on the bar for the rest of the day (P15a).
    this._priorityEngine.releaseActiveLock(type === 'EOD' ? 'eodWrapUpPriority' : 'standupPromptPriority');
    const until = Date.now() + minutes * 60 * 1000;
    if (type === 'STANDUP') {
      this._standupSnoozeUntilTimestamp = until;
      this._lastStandupPromptDateString = null;
    } else {
      this._eodSnoozeUntilTimestamp = until;
      this._lastEodPromptDateString = null;
    }
  }

  /// <summary>
  /// Broadcasts EOD Wrap-Up ceremony prompt to renderer window.
  /// </summary>
  public triggerEodPrompt(): void {
    this._renderer.renderCeremonyPrompt('EOD', `${END_MY_DAY}?`);
    const settings = this.schedule();
    const at = settings.eodWrapUpTime || settings.eodTime || '18:00';
    // The window opens the wrap-up where it is, without coming forward (P8c).
    this.askCeremony({ type: 'EOD', title: END_MY_DAY, at }, {
      title: 'Time to end your day',
      body: 'Click to review today and send it.'
    });
  }

  /// <summary>
  /// Manually or automatically triggers transition into LUNCH mode.
  ///
  /// The active session is *stopped*, not paused, and a fresh one is started on
  /// exit. That is deliberate: it produces two separate worklog entries either
  /// side of the break, which tracks time more accurately than one entry with a
  /// pause gap in it. The task itself is reused, so the split does not create a
  /// duplicate ad-hoc task.
  /// </summary>
  ///
  /// With nothing running the resume already stored is left alone: that is a
  /// restart during lunch, or Away ending in the middle of it.
  /// </summary>
  public enterLunchMode(): void {
    this.closeCeremony('LUNCH');
    const running = this.interruptionRunning() ? null : this.openSessions().find(session => session.status === 'TRACKING');
    this.pauseForBreak('lunch');

    this._priorityEngine.setUserMode('LUNCH');
    this._renderer.setContextMode('LUNCH');
    // Said with a toast only while the window is hidden; Today has its card.
    if (running) {
      const settings = this.schedule();
      const end = settings.lunchEndTime || settings.lunchEnd || '13:30';
      this._outlet?.announce({
        title: `Lunch -- ${running.taskKey} paused`,
        body: `At ${end} you are asked if you are back. Click to keep working instead.`
      });
    }
  }

  /**
   * Pauses every running session for Lunch (redesign P8b, D1) and keeps the
   * first, the main one when it ran, to ask "Back at your desk?" after; the mode is the caller's. Away
   * pauses nothing since 2026-11-17; `pausedFor: 'away'` is an entry an
   * earlier version stored. A pause is excluded from the session, and one of
   * `splitPauseMinutes` or more splits the worklog at the stop, so the
   * provider still gets the morning and the afternoon as two entries --
   * sent at the task's stop rather than at 12:30.
   *
   * An interruption ends at lunch, and the tasks it held -- running before
   * it -- take Lunch's pause from now, so the answer resumes them. One kept
   * running through it is paused with them.
   * Nothing running, or a session paused already, leaves the stored entry
   * alone.
   */
  private pauseForBreak(reason: 'lunch'): void {
    let session = this._engine.getCurrentSession();
    if (session?.interruption) {
      const held = this.runningOrWaiting();
      this._endingForLunch = true;
      try {
        this._engine.stopInterruption();
      } finally {
        this._endingForLunch = false;
      }
      for (const task of held) {
        if (task.status === 'TRACKING') this._engine.pauseSession('lunch', task.sessionId);
        else this._engine.relabelPause('lunch', task.sessionId);
      }
      if (held.length > 0) this.keepHeld(held[0], 'lunch');
      return;
    }
    const standupTask = this.getStandupTask();
    if (session && isStandupSession(session, standupTask)) {
      // The meeting is over at lunch: stopped and logged, and the tasks it
      // set aside become lunch's restart (`resumeAfterSetAside`).
      this._engine.stopSession(WORKLOG_COMMENTS.LUNCH, false);
      session = this._engine.getCurrentSession();
      if (!session) return;
    } else {
      const standup = this.openSessions().find(open => open.status === 'TRACKING' && isStandupSession(open, standupTask));
      if (standup) this._engine.stopSession(WORKLOG_COMMENTS.LUNCH, false, { sessionId: standup.sessionId });
    }
    const running = this.openSessions().filter(open => open.status === 'TRACKING');
    if (running.length > 0) {
      // What an earlier break still holds is not this one's to bring back.
      if (this.openSessions().length > 1) this._engine.releaseHolds();
      for (const task of running) {
        if (task.sessionId === session?.sessionId) this._engine.pauseSession(reason);
        else this._engine.pauseSession(reason, task.sessionId);
      }
      this.keepHeld(running[0], reason);
      return;
    }
    // Away's pause, stored by an earlier version, running into lunch is
    // lunch's now: the question after it is lunch's.
    const stored = this._settingsRepo.getSetting<unknown>(ContextScheduleService.LUNCH_RESUME_KEY, null);
    if (session && isLunchResume(stored) && stored.heldSessionId === session.sessionId) {
      this._settingsRepo.setSetting(ContextScheduleService.LUNCH_RESUME_KEY, { ...stored, pausedFor: 'lunch', breakEndedAtUtc: undefined });
    }
  }

  /** Stores the session a break paused, to ask about it when the break ends. */
  private keepHeld(session: ActiveSessionDTO, pausedFor: 'lunch' | 'away'): void {
    this._settingsRepo.setSetting(ContextScheduleService.LUNCH_RESUME_KEY, {
      ...ContextScheduleService.resumeOf(session),
      heldSessionId: session.sessionId,
      pausedFor
    });
  }

  /// <summary>
  /// Exits LUNCH mode for WORK, and asks "Back at your desk?" about the task
  /// lunch paused.
  ///
  /// WORK first, then the question or the restart: the session listener
  /// tells the user's own start during lunch from this one by the mode.
  /// </summary>
  public exitLunchMode(): void {
    const away = this.takeAwaySpan();
    this._priorityEngine.setUserMode('WORK');
    this._renderer.setContextMode('WORK');
    this.resumeAfterLunch();
    this.tellAwayEnded(away);
  }

  /// <summary>
  /// The question being asked after lunch, for a window opened after it was.
  /// </summary>
  public getResumePrompt(): ResumePromptDTO | null {
    return this._resumePrompt ? ContextScheduleService.toPromptDto(this._resumePrompt) : null;
  }

  /// <summary>
  /// Answers "resume it anyway?", from the window or the bar. False when
  /// nothing is being asked -- the other one answered first.
  /// </summary>
  public answerResumePrompt(resume: boolean, addGapMinutes = 0, workedThrough = false): boolean {
    const data = this._resumePrompt;
    if (!data) return false;
    this.closeResumePrompt(() => {
      if (!resume) {
        // Not now: every task the break held stays paused, until resumed itself.
        if (data.heldSessionId) this._engine.releaseHolds();
        return;
      }
      if (data.heldSessionId) {
        const open = this.openSessions().find(session => session.sessionId === data.heldSessionId);
        if (!open || open.status !== 'PAUSED' || this.interruptionRunning()) return;
        // One answer for every task the break held.
        const held = this._engine.getCurrentSession()?.sessionId === open.sessionId
          ? {} : { sessionId: open.sessionId, withHeld: true };
        if (data.after === 'interruption') {
          // Held, not stopped: Back resumes it, the gap counted as work if asked.
          this._engine.backFromInterruption(addGapMinutes);
        } else if (workedThrough) {
          // "I worked through it": the break's pause is taken back whole.
          this._engine.withdrawPause(held);
        } else {
          // From the break's end, not the answer: the minutes the question
          // waited are work (the user's choice, 2026-11-17).
          this._engine.resumeSession(data.breakEndedAtUtc, held);
        }
        // Those a stand-up ended by lunch had set aside.
        this.startTogether(tasksOf(data).slice(1), true);
        return;
      }
      if (!this.interruptionRunning()) this.startTogether(tasksOf(data));
    });
    return true;
  }

  /// <summary>
  /// The user's own choice of mode -- the mode chip, the tray (P12a): Lunch,
  /// Away, or back to work from either. One place, so the two cannot differ.
  /// </summary>
  public chooseMode(mode: UserMode): void {
    if (mode === 'LUNCH') this.enterLunchMode();
    else if (mode === 'AWAY') this.enterAwayMode();
    else this.exitLunchMode();
  }

  /**
   * Away: Windows locked or asleep, or the user's own choice. The bar says
   * so; the task keeps timing (2026-11-17, the user's rule: "I should be
   * able to make me a coffee or go to the toilet without the task being
   * paused"). It used to pause, which made every coffee a gap in the
   * worklog. Back after `timeAway` minutes, the user is asked whether the
   * time was on the task (`onAwayEnded`); nothing is chosen for them.
   */
  public enterAwayMode(): void {
    if (this._priorityEngine.getUserMode() !== 'AWAY' || !this._awaySince) {
      const session = this._engine.getCurrentSession();
      this._awaySince = {
        atUtc: new Date().toISOString(),
        session: session && session.status === 'TRACKING' && !session.interruption
          ? { sessionId: session.sessionId, taskKey: session.taskKey }
          : null
      };
    }
    this._priorityEngine.setUserMode('AWAY');
    this._renderer.setContextMode('AWAY');
  }

  /** The absence ending now, if Away began with a task timing; forgotten either way. */
  private takeAwaySpan(): AwaySpan | null {
    const since = this._awaySince;
    this._awaySince = null;
    if (!since?.session || this._priorityEngine.getUserMode() !== 'AWAY') return null;
    return { ...since.session, fromUtc: since.atUtc, toUtc: new Date().toISOString() };
  }

  /**
   * Told after the mode has changed, so a session lunch pauses on the way
   * is no longer one to ask about.
   */
  private tellAwayEnded(span: AwaySpan | null): void {
    if (!span) return;
    const open = this._engine.getCurrentSession();
    if (open?.sessionId !== span.sessionId || open.status !== 'TRACKING' || open.interruption) return;
    for (const listener of this._awayEndedListeners) {
      try {
        listener(span);
      } catch (err) {
        console.error('[ContextScheduleService] An away listener failed:', err);
      }
    }
  }

  /// <summary>
  /// Exits AWAY mode when Windows unlocks or resumes.
  ///
  /// Into LUNCH, not WORK, when that is the hour: WORK first and LUNCH at the
  /// next check drew the screen twice, and a session started in between was
  /// read as working through lunch. A session still running -- the machine
  /// slept through lunch's start, so no check stopped it -- stops now.
  /// </summary>
  public exitAwayMode(): void {
    const away = this.takeAwaySpan();
    if (this._priorityEngine.getUserMode() === 'AWAY' && this.isLunchHour() && !this.isWorkingThroughLunch()) {
      if (!this.interruptionRunning()) {
        this.enterLunchMode();
        return;
      }
      // Back from Away in an interruption at lunch time: WORK, and the
      // question, rather than ending the call unasked (S25).
      this._priorityEngine.setUserMode('WORK');
      this._renderer.setContextMode('WORK');
      this.askLunch();
      return;
    }
    this._priorityEngine.setUserMode('WORK');
    this._renderer.setContextMode('WORK');
    this.resumeAfterLunch();
    this.tellAwayEnded(away);
  }

  /// <summary>
  /// Disposes background timers and unregisters powerMonitor listeners.
  /// </summary>
  public dispose(): void {
    this._unsubscribeEngine();
    this._unsubscribeInterruptions();
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = undefined;
    }
  }

  /**
   * After Lunch or Away: asks "Back at your desk?" about the session the
   * break paused -- one question, whose answer is for every task it paused
   * -- once, and only while that session is still open and
   * paused; the user resuming it, stopping it or starting another answered
   * already. An entry from another day is dropped: a session paused by Away
   * overnight stays paused, and ends at the evening's lock.
   *
   * An entry with no held session is a task to start again (the stand-up's,
   * ended during lunch, or one an earlier version stopped): it restarts,
   * unless something is open now, and a task that left the user's lists over
   * the break is asked about rather than restarted.
   */
  private resumeAfterLunch(): void {
    if (this._resumePrompt) return;
    const stored = this._settingsRepo.getSetting<unknown>(ContextScheduleService.LUNCH_RESUME_KEY, null);
    if (stored === null) return;
    if (!isLunchResume(stored) || stored.dateKey !== localDateKey(new Date())) {
      this.forgetLunchResume();
      this.leaveLostBreakPaused();
      return;
    }
    if (stored.heldSessionId) {
      const open = this.stillHeld(stored.heldSessionId, 'lunch');
      if (!open) {
        this.forgetLunchResume();
        return;
      }
      // The open session's task is kept listed by the sync; the session says
      // whether it left the user's list.
      const unlisted = open.taskUnlisted === true;
      // The break ends now -- at lunch's end, or at the return from a lock or
      // a closed app that outlasted it, whose time is not the task's.
      const breakEndedAtUtc = stored.breakEndedAtUtc ?? new Date().toISOString();
      if (!stored.breakEndedAtUtc) {
        this._settingsRepo.setSetting(ContextScheduleService.LUNCH_RESUME_KEY, { ...stored, breakEndedAtUtc });
      }
      this._resumePrompt = {
        ...stored,
        ...(open.sessionId === stored.heldSessionId ? {} : ContextScheduleService.resumeOf(open)),
        breakEndedAtUtc,
        after: stored.pausedFor ?? 'lunch',
        unlisted,
        heldSessionId: open.sessionId
      };
      const prompt = ContextScheduleService.toPromptDto(this._resumePrompt);
      this._renderer.renderResumePrompt(prompt.after, prompt.taskKey, true);
      this.sendResumePrompt(prompt);
      return;
    }
    this.forgetLunchResume();
    if (this.interruptionRunning() || this.openSessions().some(session => session.status === 'TRACKING')) return;
    const unlisted = this.bringBack(stored);
    if (!unlisted) return;
    // Kept until answered, so a restart asks again rather than forgetting.
    this._settingsRepo.setSetting(ContextScheduleService.LUNCH_RESUME_KEY, unlisted);
    this.askBeforeResuming(unlisted, 'lunch', true);
  }

  /** The session a break's question is about: the one named, or another the same break still holds. */
  private stillHeld(sessionId: string, reason: 'lunch' | 'interruption'): ActiveSessionDTO | null {
    if (this.interruptionRunning()) return null;
    const open = this.openSessions();
    const named = open.find(session => session.sessionId === sessionId);
    if (named?.status === 'PAUSED') return named;
    return open.length > (named ? 1 : 0) ? this._engine.getHeldSessions(reason)[0] ?? null : null;
  }

  /**
   * Starts an entry's tasks again, side by side, but those that left the
   * user's lists: returned as one entry, to ask about before restarting.
   */
  private bringBack(entry: LunchResume): LunchResume | null {
    const open = new Set(this.openSessions().map(session => session.taskId));
    const tasks = tasksOf(entry).filter(task => !open.has(task.taskId));
    const left = tasks.filter(task => !task.isAdHoc && !this._engine.isTaskListed(task.taskId));
    this.startTogether(tasks.filter(task => !left.includes(task)), entry.besideMain === true);
    if (left.length === 0) return null;
    return { ...left[0], also: left.length > 1 ? left.slice(1) : undefined };
  }

  /** Starts tasks side by side, the first as the main one unless `keepMain`. One already open is left as it is. */
  private startTogether(tasks: readonly LunchResume[], keepMain = false): void {
    tasks.forEach((task, index) => {
      const open = this.openSessions();
      if (open.some(session => session.taskId === task.taskId)) return;
      if (open.length === 0) {
        this._engine.startTask(task.taskId, task.isAdHoc, task.customTitle, task.projectId, task.taskKey);
        return;
      }
      this._engine.startTask(task.taskId, task.isAdHoc, task.customTitle, task.projectId, task.taskKey, {
        alongside: true,
        keepMain: keepMain || index > 0
      });
    });
  }

  /**
   * Tasks a break held with no question left to ask -- an entry from another
   * day, or the app closed before the answer -- stay paused like any other:
   * starting something later does not bring them back.
   */
  private leaveLostBreakPaused(): void {
    if (typeof this._engine.releaseHolds !== 'function' || this.interruptionRunning()) return;
    if (this._settingsRepo.getSetting<unknown>(ContextScheduleService.LUNCH_RESUME_KEY, null) !== null) return;
    this._engine.releaseHolds();
  }

  /**
   * Brings back the tasks the stand-up or an interruption set aside, by the
   * lunch rules: once, the same day, never over a session started since --
   * `known` are those open when the stand-up ended. The
   * stand-up restarts it, asking first only about a task that has left the
   * user's lists; an interruption always asks -- "back to SCRUM-12?" --
   * because the user may be done for now. During lunch it becomes lunch's
   * restart instead: lunch stopped the meeting or the interruption and kept
   * *that* to restart, which is not the work.
   */
  private resumeAfterSetAside(known: ReadonlySet<string>): void {
    const stored = this._settingsRepo.getSetting<unknown>(ContextScheduleService.SET_ASIDE_KEY, null);
    this.forgetSetAside();
    if (!isSetAside(stored) || stored.dateKey !== localDateKey(new Date())) return;
    const task = taskOf(stored);
    if (this.isDuringLunch()) {
      // Beside the tasks lunch paused, when some ran during the stand-up.
      const lunch = this._settingsRepo.getSetting<unknown>(ContextScheduleService.LUNCH_RESUME_KEY, null);
      const entry = isLunchResume(lunch) && lunch.heldSessionId ? { ...lunch, also: [...tasksOf(lunch).slice(1), ...tasksOf(task)] } : task;
      this._settingsRepo.setSetting(ContextScheduleService.LUNCH_RESUME_KEY, entry);
      return;
    }
    if ([...this.seenNow().keys()].some(id => !known.has(id)) || this._resumePrompt) return;
    if (stored.after === 'interruption') {
      this.askBeforeResuming(task, stored.after, !task.isAdHoc && !this._engine.isTaskListed(task.taskId));
      return;
    }
    const unlisted = this.bringBack(task);
    if (unlisted) this.askBeforeResuming(unlisted, stored.after, true);
  }

  private askBeforeResuming(stored: LunchResume, after: ResumePromptDTO['after'], unlisted: boolean): void {
    this._resumePrompt = { ...stored, after, unlisted };
    const prompt = ContextScheduleService.toPromptDto(this._resumePrompt);
    this._renderer.renderResumePrompt(after, prompt.taskKey);
    this.sendResumePrompt(prompt);
  }

  /**
   * Takes back, at start, a set-aside task still waiting: the session that
   * replaced it is open. Anything else stored is from a session that ended
   * while the app was closed, and is not restarted behind the user's back.
   * The stand-up's entry from before the set-aside was shared is read once.
   */
  private adoptStoredSetAside(): void {
    const legacy = this._settingsRepo.getSetting<unknown>(ContextScheduleService.LEGACY_STANDUP_RESUME_KEY, null);
    if (legacy !== null) {
      if (isLegacyStandupResume(legacy)) {
        const entry: SetAside = {
          taskId: legacy.taskId,
          isAdHoc: legacy.isAdHoc,
          customTitle: legacy.customTitle,
          projectId: legacy.projectId,
          taskKey: legacy.taskKey,
          dateKey: legacy.dateKey,
          endsWith: legacy.standupSessionId,
          after: 'standup'
        };
        this._settingsRepo.setSetting(ContextScheduleService.SET_ASIDE_KEY, entry);
      }
      this._settingsRepo.setSetting(ContextScheduleService.LEGACY_STANDUP_RESUME_KEY, null);
    }
    const stored = this._settingsRepo.getSetting<unknown>(ContextScheduleService.SET_ASIDE_KEY, null);
    if (stored === null) return;
    const waitsOn = (id: string): boolean => !this.interruptionRunning() && this.openSessions().some(open => open.sessionId === id);
    if (isSetAside(stored) && stored.dateKey === localDateKey(new Date()) && waitsOn(stored.endsWith)) {
      this._setAsideFor = stored.endsWith;
      return;
    }
    this.forgetSetAside();
  }

  /**
   * The interruption was assigned to the very task it set aside: the user is
   * back on it, and asking "back to SCRUM-12?" when it ends would restart the
   * task just logged.
   */
  private dropSetAsideWhenAssignedToIt(): void {
    if (!this._setAsideFor) return;
    const session = this.openSessions().find(open => open.sessionId === this._setAsideFor);
    if (!session) return;
    const stored = this._settingsRepo.getSetting<unknown>(ContextScheduleService.SET_ASIDE_KEY, null);
    if (!isSetAside(stored)) return;
    const tasks = tasksOf(stored);
    const [first, ...others] = tasks.filter(task => task.taskId !== session.taskId);
    if (first && others.length + 1 === tasks.length) return;
    if (first) {
      this._settingsRepo.setSetting(ContextScheduleService.SET_ASIDE_KEY, { ...stored, ...first, also: others });
      return;
    }
    this._setAsideFor = null;
    this.forgetSetAside();
  }

  /**
   * The session a task was set aside for ended, or the user moved on. Ended
   * -- DONE, STOP, DISCARD -- brings the task back, after the listeners have
   * all heard of the end: started from inside this one, every listener after
   * it would still be handed the ended session, and the renderer would draw
   * the idle clock over the restarted task. Another session started is the
   * user's choice, and nothing comes back; one already open beside it is not.
   */
  private followSetAside(session: ActiveSessionDTO | null): void {
    if (!this._setAsideFor || session?.sessionId === this._setAsideFor) return;
    const open = this.openSessions();
    if (!session?.interruption && open.some(other => other.sessionId === this._setAsideFor)) return;
    this._setAsideFor = null;
    if (session && (session.interruption || open.some(other => !this._lastSeen.has(other.sessionId)))) {
      this.forgetSetAside();
      return;
    }
    const known = new Set(open.map(other => other.sessionId));
    queueMicrotask(() => this.resumeAfterSetAside(known));
  }

  /** The question names a task the break held, stopped since: it is about another the break still holds. */
  private renameHeldQuestion(): void {
    const data = this._resumePrompt;
    if (!data?.heldSessionId || this.openSessions().length === 0) return;
    const open = this.stillHeld(data.heldSessionId, data.after === 'interruption' ? 'interruption' : 'lunch');
    if (!open || open.sessionId === data.heldSessionId) return;
    this._resumePrompt = {
      ...data,
      ...ContextScheduleService.resumeOf(open),
      heldSessionId: open.sessionId,
      unlisted: open.taskUnlisted === true
    };
    const prompt = ContextScheduleService.toPromptDto(this._resumePrompt);
    this._renderer.renderResumePrompt(prompt.after, prompt.taskKey, true);
    this.sendResumePrompt(prompt);
  }

  /**
   * A session started or resumed. During lunch that is the user working
   * through it, from the window, the mini timer or the bar: the lunch screen
   * goes, nothing restarts when lunch ends, and lunch does not start again
   * today. It used to stay LUNCH -- the sandwich over the running session --
   * and the task lunch had stopped came back at the end, over the user's.
   *
   * Only a session *becoming* TRACKING counts: a new one, or one resumed.
   * The engine tells its listeners every second while a session runs, and
   * the schedule is checked every 30 -- so a tick in the first seconds of
   * lunch, read as a start, skipped lunch for the day whenever a session was
   * running. Found on the real bar (2026-10-15).
   */
  private onSessionChanged(session: ActiveSessionDTO | null): void {
    this.followSetAside(session);
    this.dropSetAsideWhenAssignedToIt();
    const before = this._lastSeen;
    this.noteSeen(session);
    // Any of them: one started or resumed beside the main one counts too. Not
    // one kept running through the interruption: it says what waits, and the
    // user is still in the interruption.
    const kept = (id: string): boolean => Boolean(session?.interruption) && id !== session?.sessionId;
    if (![...this._lastSeen].some(([id, tracking]) => tracking && !before.get(id) && !kept(id))) {
      this.renameHeldQuestion();
      return;
    }
    // Resumed, or another started: the break's question is answered.
    this.forgetHeldBreak();
    if (this._resumePrompt) {
      // Something else started while the question was up: it is moot. During
      // the lunch hours it is also working through lunch, below, or the next
      // check would pause what the user has just resumed.
      this.closeResumePrompt();
    }
    if (!this.isDuringLunch()) return;
    this.forgetLunchResume();
    this._settingsRepo.setSetting(ContextScheduleService.LUNCH_SKIPPED_KEY, localDateKey(new Date()));
    if (this._priorityEngine.getUserMode() === 'LUNCH') {
      this._priorityEngine.setUserMode('WORK');
      this._renderer.setContextMode('WORK');
    }
  }

  private noteSeen(session: ActiveSessionDTO | null): void {
    this._lastSeen = this.seenNow(session);
  }

  /** Every session open now, the interruption's view included, and whether it is timing. */
  private seenNow(current: ActiveSessionDTO | null = this._engine.getCurrentSession()): Map<string, boolean> {
    const sessions = current ? [...this.openSessions(), current] : [];
    return new Map(sessions.map(session => [session.sessionId, session.status === 'TRACKING']));
  }

  /**
   * LUNCH, or the lunch hours while Away ended and the next check has not yet
   * entered LUNCH: a session started then would be stopped by it.
   */
  private isDuringLunch(): boolean {
    const mode = this._priorityEngine.getUserMode();
    if (mode === 'LUNCH') return true;
    if (mode !== 'WORK') return false;
    return this.isLunchHour();
  }

  /** Whether now falls in the configured lunch window, whatever the mode. */
  private isLunchHour(): boolean {
    const settings = normalizeScheduleSettings(
      this._settingsRepo.getSetting<ScheduleSettingsDTO>('schedule_settings', {})
    );
    const lunch = ContextScheduleService.lunchWindow(settings);
    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes();
    return minutes >= lunch.startMins && minutes < lunch.endMins;
  }

  /** The user started work during today's lunch, so it does not start again. */
  private interruptionRunning(): boolean {
    return Boolean(this._engine.getCurrentSession()?.interruption);
  }

  /**
   * "Start lunch? It ends 'Call with Marc'" (S25): asked once, and kept until
   * answered, the interruption ends another way, or lunch is over.
   */
  private askLunch(): void {
    if (this._ceremonyPrompt?.type === 'LUNCH') return;
    const session = this._engine.getCurrentSession();
    const name = session?.taskTitle || 'the interruption';
    const settings = this.schedule();
    const at = settings.lunchStartTime || settings.lunchStart || '12:30';
    this.askCeremony({ type: 'LUNCH', title: 'Lunch time', at, endsInterruption: name }, {
      title: 'Lunch time -- you are in an interruption',
      body: `Start lunch? It ends "${name}", which waits to be placed.`
    });
  }

  /**
   * The answer to "Start lunch?": yes ends the interruption -- it waits to be
   * placed -- and starts Lunch; Not now is working through lunch, as a task
   * started during it is, so it is not asked again today. False when nothing
   * was asked.
   */
  public answerLunchQuestion(start: boolean): boolean {
    if (this._ceremonyPrompt?.type !== 'LUNCH') return false;
    this.closeCeremony('LUNCH');
    if (start) {
      this.enterLunchMode();
    } else {
      this._settingsRepo.setSetting(ContextScheduleService.LUNCH_SKIPPED_KEY, localDateKey(new Date()));
    }
    return true;
  }

  private isWorkingThroughLunch(): boolean {
    return this._settingsRepo.getSetting<string | null>(ContextScheduleService.LUNCH_SKIPPED_KEY, null) === localDateKey(new Date());
  }

  /** Ends the question: the stored resume, the bar's lock and the window's dialog, around `between`. */
  private closeResumePrompt(between?: () => void): void {
    this._resumePrompt = null;
    this.forgetLunchResume();
    this.forgetSetAside();
    // The session starts under the prompt's lock, and its release draws it.
    between?.();
    this._priorityEngine.releaseActiveLock(RESUME_PROMPT_EVENT);
    this.sendResumePrompt(null);
  }

  private forgetLunchResume(): void {
    this._settingsRepo.setSetting(ContextScheduleService.LUNCH_RESUME_KEY, null);
  }

  /** Drops a stored break pause; a task to restart is the lunch rules' to keep. */
  private forgetHeldBreak(): void {
    const stored = this._settingsRepo.getSetting<unknown>(ContextScheduleService.LUNCH_RESUME_KEY, null);
    if (isLunchResume(stored) && stored.heldSessionId) this.forgetLunchResume();
  }

  /**
   * Closes last week if nothing did: its last working day passed with the
   * app closed, or before its wrap-up time -- a Friday off that the
   * calendar did not know of, a laptop left shut. The first working day
   * after catches it. The first run ever closes nothing: there is no week
   * before the app knew to close one.
   */
  private closeLastWeekIfMissed(today: string): void {
    const lastMonday = addLocalDays(weekStartKey(today), -7);
    const closed = this._settingsRepo.getSetting<string | null>(ContextScheduleService.LAST_WEEK_CLOSED_KEY, null);
    if (closed === null) {
      this._settingsRepo.setSetting(ContextScheduleService.LAST_WEEK_CLOSED_KEY, lastMonday);
      return;
    }
    if (closed >= lastMonday) return;
    const end = this._calendar.lastWorkingDayOfWeek(lastMonday);
    if (end === null) {
      // A week off: nothing was worked, so nothing to tell.
      this._settingsRepo.setSetting(ContextScheduleService.LAST_WEEK_CLOSED_KEY, lastMonday);
      return;
    }
    this.closeWeek(lastMonday, end);
  }

  /** Closes the week starting `monday` -- once, whoever asks twice. */
  private closeWeek(monday: string, end: string): void {
    const closed = this._settingsRepo.getSetting<string | null>(ContextScheduleService.LAST_WEEK_CLOSED_KEY, null);
    if (closed !== null && closed >= monday) return;
    this._settingsRepo.setSetting(ContextScheduleService.LAST_WEEK_CLOSED_KEY, monday);

    const week: WeekEndedDTO = { weekStart: monday, weekEnd: end, loggedSeconds: this._engine.getLoggedSeconds(monday, end) };
    console.log(`[ContextScheduleService] Week ${monday} to ${end} closed: ${week.loggedSeconds} s logged.`);
    this._settingsRepo.setSetting(ContextScheduleService.WEEK_ENDED_KEY, week);
    this.sendToWindow(IPCChannel.ON_WEEK_ENDED, week);
    for (const listener of this._weekEndedListeners) {
      try {
        listener(week);
      } catch (err) {
        // The week is closed and shown whatever a listener does with it.
        console.error('[ContextScheduleService] Week-ended listener failed:', err);
      }
    }
  }

  private sendToWindow(channel: IPCChannel, payload: unknown): void {
    this.send(channel, payload);
  }

  /** To every window through the outlet; to the dashboard alone without one. */
  private send(channel: IPCChannel, payload: unknown): void {
    if (this._outlet) {
      this._outlet.send(channel, payload);
      return;
    }
    const win = this._getWindow?.();
    if (!win || win.isDestroyed()) return;
    win.webContents.send(channel, payload);
  }

  private schedule(): ScheduleSettingsDTO {
    return normalizeScheduleSettings(this._settingsRepo.getSetting<ScheduleSettingsDTO>('schedule_settings', {}));
  }

  private forgetSetAside(): void {
    this._settingsRepo.setSetting(ContextScheduleService.SET_ASIDE_KEY, null);
  }

  /**
   * Asks on Today and the mini timer, and with a toast while the window is
   * hidden; null closes the question everywhere. It used to show() the
   * window, which came up over whatever the user was doing (P8c).
   */
  private sendResumePrompt(prompt: ResumePromptDTO | null): void {
    this.send(IPCChannel.ON_RESUME_PROMPT, prompt);
    if (prompt) this._outlet?.announce(ContextScheduleService.announcementOf(prompt));
  }

  /** The toast's words for each question (S26). */
  private static announcementOf(prompt: ResumePromptDTO): PromptAnnouncement {
    if (prompt.held) {
      const what = prompt.after === 'away' ? 'Away' : 'Lunch';
      return { title: `${what} is over. Back at your desk?`, body: `${prompt.taskKey} starts when you say.` };
    }
    if (prompt.after === 'interruption') {
      return { title: `Nothing is running. Back to ${prompt.taskKey}?`, body: 'Click to go back to it, or leave it.' };
    }
    return {
      title: `Resume ${prompt.taskKey}?`,
      body: 'It is no longer assigned to you. Click to resume it anyway, or leave it.'
    };
  }

  /** Unlisted goes without saying after lunch and the stand-up, which ask only then. */
  private static toPromptDto(data: ResumeQuestion): ResumePromptDTO {
    const prompt: ResumePromptDTO = { taskKey: data.taskKey || data.taskId, taskTitle: data.customTitle ?? '', after: data.after };
    if ((data.after === 'interruption' || data.heldSessionId) && data.unlisted) prompt.unlisted = true;
    if (data.heldSessionId && data.after !== 'interruption') prompt.held = true;
    if (data.interruptionEndedAtUtc) prompt.interruptionEndedAtUtc = data.interruptionEndedAtUtc;
    if (prompt.held && data.breakEndedAtUtc) prompt.breakEndedAtUtc = data.breakEndedAtUtc;
    return prompt;
  }

  private static lunchWindow(settings: ScheduleSettingsDTO): { startMins: number; endMins: number } {
    const [startH, startM] = (settings.lunchStartTime || settings.lunchStart || '12:30').split(':').map(Number);
    const [endH, endM] = (settings.lunchEndTime || settings.lunchEnd || '13:30').split(':').map(Number);
    return { startMins: startH * 60 + startM, endMins: endH * 60 + endM };
  }

  private registerPowerMonitorListeners(): void {
    try {
      if (typeof powerMonitor !== 'undefined' && powerMonitor && typeof powerMonitor.on === 'function') {
        powerMonitor.on('lock-screen', () => this.enterAwayMode());
        powerMonitor.on('suspend', () => this.enterAwayMode());
        powerMonitor.on('unlock-screen', () => this.exitAwayMode());
        powerMonitor.on('resume', () => this.exitAwayMode());
      }
    } catch {
      // Suppress when running in headless test environments without powerMonitor
    }
  }

  private startScheduleTimer(): void {
    this._timer = setInterval(() => this.evaluateSchedule(), ContextScheduleService.CHECK_INTERVAL_MS);
  }
}
