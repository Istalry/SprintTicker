import { BrowserWindow } from 'electron';
import { IPCChannel } from '../../shared/ipc-channels';
import { SettingsRepository } from '../db/repositories/settings-repository';
import { TimeTrackingEngine } from '../engine/time-tracking-engine';
import { PresenceMonitor } from './presence-monitor';
import type { PromptOutlet } from '../windows/prompt-outlet';
import {
  ActiveSessionDTO,
  ArgumentException,
  ArgumentNullException,
  ForgottenSessionResolutionDTO,
  ForgottenSessionReviewDTO,
  ScheduleSettingsDTO
} from '../../shared/dtos';
import { normalizeScheduleSettings } from '../../shared/schedule-defaults';
import { atLocalTime, localDateKey } from '../../shared/local-date';
import {
  FORGOTTEN_MIN_GAP_MS,
  FORGOTTEN_REVIEW_KEY,
  ForgottenCause,
  forgottenHeading,
  PRESENCE_SAMPLE_MS
} from '../../shared/session-review';

interface StoredReview {
  sessionId: string;
  lastPresenceUtc: string;
  /** Decide later: asked as a card, not a dialog (S18, P10b). */
  deferred?: boolean;
  cause?: ForgottenCause;
}

const ACTIONS = new Set(['stop', 'restart', 'discard', 'keep', 'later', 'ask']);

/**
 * Finds a session left running across a change of day, and asks about it.
 *
 * Time is wall clock minus pauses, so a session forgotten on Friday read 62
 * hours on Monday, and stopping it sent all 62 to the provider at once -- the
 * stop sends at once, so there was no moment to catch it.
 *
 * Forgotten means: running, the user's last activity on an earlier day than
 * today, at least two hours ago, and the user back now. Overtime past
 * midnight does not qualify: anyone at the keyboard moves their presence on
 * every minute. The session is paused at the last activity -- so the bar's
 * STOP, the mini timer, anything, ends it there -- and the window asks when
 * the work actually stopped. Nothing is logged until it is answered, and any
 * other action on the session answers it.
 *
 * Several tasks left running are each paused there and each asked about, one
 * question at a time: an answer is about its own task, and brings the next.
 */
export class ForgottenSessionService {
  private readonly _engine: TimeTrackingEngine;
  private readonly _settings: SettingsRepository;
  private readonly _presence: PresenceMonitor;
  private readonly _getWindow?: () => BrowserWindow | null;
  private _outlet: PromptOutlet | null = null;
  private _openDashboard: (() => void) | null = null;
  /** The session last asked about in the window; undefined before anything was sent. */
  private _shownId: string | null | undefined;
  private readonly _unsubscribe: () => void;
  private _timer?: NodeJS.Timeout;

  constructor(
    engine: TimeTrackingEngine,
    settings: SettingsRepository,
    presence: PresenceMonitor,
    getWindow?: () => BrowserWindow | null
  ) {
    if (!engine) throw new ArgumentNullException('engine');
    if (!settings) throw new ArgumentNullException('settings');
    if (!presence) throw new ArgumentNullException('presence');
    this._engine = engine;
    this._settings = settings;
    this._presence = presence;
    this._getWindow = getWindow;
    this._unsubscribe = engine.subscribe(() => this.settle());
  }

  /** Samples presence every minute: a machine left on all weekend is caught on Monday's first move. */
  public start(): void {
    if (this._timer) return;
    this._timer = setInterval(() => this.check(), PRESENCE_SAMPLE_MS);
    this._timer.unref?.();
  }

  public dispose(): void {
    if (this._timer) clearInterval(this._timer);
    this._timer = undefined;
    this._unsubscribe();
  }

  /**
   * Looks for a forgotten session, then records the user's presence -- in
   * that order, since the presence before this one is the evidence. At start,
   * on resume and unlock, every minute, and on a press on the bar
   * (`barInput`), which Windows does not see as input.
   *
   * `atStart` also looks for a session SprintTicker was closed under -- a
   * crash, a shutdown -- the same day (S31, P10c). Nothing watched the
   * presence while it was closed, so a long gap there is asked about rather
   * than counted as work, whoever is at the machine now.
   */
  public check(options: { barInput?: boolean; atStart?: boolean } = {}): void {
    try {
      const previous = this._presence.lastPresence();
      if (previous !== null && (options.barInput || this._presence.isPresent())) {
        this.detect(previous);
      }
      if (previous !== null && options.atStart) this.detectClosed(previous);
    } catch (err) {
      console.error('[ForgottenSessionService] Looking for a forgotten session failed:', err);
    } finally {
      try {
        this._presence.record(options.barInput ? Date.now() : undefined);
      } catch (err) {
        // The database closing at quit, most likely; the next sample retries.
        console.warn('[ForgottenSessionService] Could not record presence:', err);
      }
    }
  }

  /** The question being asked, for a window opened after it was; the next one once it is answered. */
  public getReview(): ForgottenSessionReviewDTO | null {
    this.settle();
    const asked = this.asked();
    if (!asked) return null;
    const { stored, session } = asked;
    const lastPresence = new Date(stored.lastPresenceUtc);
    let endOfDayUtc: string | null = null;
    try {
      const endOfDay = atLocalTime(lastPresence, this.schedule().eodWrapUpTime ?? '');
      if (endOfDay.getTime() > Date.parse(session.startTimeUtc) && endOfDay.getTime() < Date.now()) {
        endOfDayUtc = endOfDay.toISOString();
      }
    } catch (err) {
      console.warn('[ForgottenSessionService] The end-of-day time is not usable:', err);
    }
    return {
      sessionId: session.sessionId,
      taskKey: session.taskKey,
      taskTitle: session.taskTitle,
      startTimeUtc: session.startTimeUtc,
      lastPresenceUtc: stored.lastPresenceUtc,
      endOfDayUtc,
      pauses: this._engine.getClosedPauses(session.sessionId),
      taskUnlisted: session.taskUnlisted === true,
      deferred: stored.deferred === true,
      cause: stored.cause ?? 'overnight'
    };
  }

  /**
   * Answers the question. False when nothing is being asked any more, or
   * when the answer names another task than the one asked about.
   *
   * @throws ArgumentException for an unknown action, or `stop` / `restart`
   * without an end between the session's start and now.
   */
  public resolve(resolution: ForgottenSessionResolutionDTO): boolean {
    if (!resolution || !ACTIONS.has(resolution.action)) {
      throw new ArgumentException(`Unknown answer: ${String(resolution?.action)}.`, 'action');
    }
    this.settle();
    const asked = this.asked();
    if (!asked) return false;
    const { stored, session } = asked;
    // The question changed under an answer meant for the previous one.
    if (resolution.sessionId && resolution.sessionId !== session.sessionId) return false;

    // Neither answers: the session stays paused at the last activity, and
    // nothing is logged, until one of the answers below.
    if (resolution.action === 'later' || resolution.action === 'ask') {
      const deferred = resolution.action === 'later';
      this.write(this.readStored().map(r => (r.sessionId === stored.sessionId ? { ...r, deferred } : r)));
      this.send(this.getReview());
      // Answer, from the mini timer or Today: the user asked for the window.
      if (resolution.action === 'ask') this._openDashboard?.();
      return true;
    }

    switch (resolution.action) {
      case 'stop':
      case 'restart':
        if (typeof resolution.endUtc !== 'string') {
          throw new ArgumentException('Logging the session needs the time it ended.', 'endUtc');
        }
        this.logAndGoOn(session, resolution.endUtc, resolution.action === 'restart');
        break;
      case 'discard':
        this._engine.discardSession(session.sessionId);
        break;
      case 'keep':
        this._engine.withdrawPause({ sessionId: session.sessionId });
        break;
    }
    this.settle();
    return true;
  }

  /** Logs the session up to `endUtc`, then times its task again from now when asked to. */
  private logAndGoOn(session: ActiveSessionDTO, endUtc: string, restart: boolean): void {
    const wasMain = this._engine.getOpenSessions()[0]?.sessionId === session.sessionId;
    this._engine.stopSessionAt(endUtc, undefined, undefined, session.sessionId);
    if (!restart) return;
    // Alongside: the answer is about this task, and replaces no other.
    this._engine.startTask(session.taskId, session.isAdHoc, session.taskTitle, session.projectId, session.taskKey, {
      alongside: true,
      keepMain: !wasMain
    });
  }

  private detect(previousPresence: number): void {
    this.askWhere(previousPresence, 'overnight', (lastDay, today) => lastDay < today);
  }

  /**
   * The same day, at start: the gap since the last activity was spent with
   * SprintTicker closed, and used to count as work, silently. Across a change
   * of day `detect` asks instead, once someone is there.
   */
  private detectClosed(previousPresence: number): void {
    this.askWhere(previousPresence, 'closed', (lastDay, today) => lastDay === today);
  }

  /** Asks about every running session whose last activity is long enough ago, on a day `matches` accepts. */
  private askWhere(previousPresence: number, cause: ForgottenCause, matches: (lastDay: string, today: string) => boolean): void {
    if (this.schedule().askAboutForgottenSessions === false) return;
    const now = Date.now();
    const today = localDateKey(new Date(now));
    const forgotten: Array<{ session: ActiveSessionDTO; lastActivity: number }> = [];
    for (const session of this.askable()) {
      if (session.status !== 'TRACKING') continue;
      // A session started after the user left -- from the bar, say -- was not
      // running while they were away.
      const lastActivity = Math.max(previousPresence, Date.parse(session.startTimeUtc));
      if (!matches(localDateKey(new Date(lastActivity)), today)) continue;
      if (now - lastActivity < FORGOTTEN_MIN_GAP_MS) continue;
      forgotten.push({ session, lastActivity });
    }
    if (forgotten.length > 0) this.ask(forgotten, cause);
  }

  /** Pauses each session at its last activity and asks; nothing is logged until each is answered. */
  private ask(forgotten: ReadonlyArray<{ session: ActiveSessionDTO; lastActivity: number }>, cause: ForgottenCause): void {
    for (const { session, lastActivity } of forgotten) {
      const lastPresenceUtc = new Date(lastActivity).toISOString();
      console.log(
        `[ForgottenSessionService] ${session.taskKey} was left running (${cause}) since ${lastPresenceUtc}: ` +
          'paused there, and the user is asked when it ended.'
      );
      this._engine.pauseSessionAt(lastPresenceUtc, session.sessionId);
      this.write([...this.readStored(), { sessionId: session.sessionId, lastPresenceUtc, cause }]);
    }
    const [{ session, lastActivity }] = forgotten;
    const lastPresenceUtc = new Date(lastActivity).toISOString();
    const review = this.getReview();
    // Several asked at once: pausing the second has already sent the first.
    if (!review || review.sessionId !== this._shownId) this.send(review);
    // The question waits in the window, which no longer comes forward to ask
    // it (P8c); a toast says so while it is hidden, and opens Today on it.
    this._outlet?.announce({
      route: 'today',
      title: forgottenHeading(session.taskKey, cause),
      body: `Paused at your last activity, ${localClock(lastPresenceUtc)}. Click to say when you stopped; nothing is logged until you do.`
    });
  }

  /**
   * Drops the questions something else has answered -- a stop, a resume, a
   * discard -- and shows the next one, or none.
   */
  private settle(): void {
    const stored = this.readStored();
    if (stored.length === 0) return;
    const paused = new Set(this.askable().filter(s => s.status === 'PAUSED').map(s => s.sessionId));
    const open = stored.filter(review => paused.has(review.sessionId));
    const before = this._shownId === undefined ? stored[0].sessionId : this._shownId;
    if (open.length !== stored.length) this.write(open);
    const next = this.asked()?.session.sessionId ?? null;
    if (next === before) return;
    // Before the send, which reads the review again and would come back here.
    this._shownId = next;
    this.send(this.getReview());
  }

  /**
   * The sessions a question can be about: the one every surface shows --
   * the main one, or the interruption -- and the others open beside it. Beside
   * an interruption that is the main one too, which may have kept running.
   */
  private askable(): ActiveSessionDTO[] {
    const current = this._engine.getCurrentSession();
    if (!current) return [];
    const open = this._engine.getOpenSessions();
    return [current, ...(current.interruption ? open : open.slice(1))];
  }

  /**
   * The question to show now, with its session: one put away ("Decide
   * later") comes after those still to be read. During an interruption the
   * questions about other tasks wait: nothing can be started then.
   */
  private asked(): { stored: StoredReview; session: ActiveSessionDTO } | null {
    const reviews = this.readStored();
    const stored = reviews.find(review => !review.deferred) ?? reviews[0];
    if (!stored || this._engine.isInterrupted()) return null;
    const session = this.askable().find(open => open.sessionId === stored.sessionId);
    return session?.status === 'PAUSED' ? { stored, session } : null;
  }

  /** One review as the object every version reads; several as a list. */
  private write(reviews: readonly StoredReview[]): void {
    this._settings.setSetting(FORGOTTEN_REVIEW_KEY, reviews.length > 1 ? reviews : reviews[0] ?? null);
  }

  private readStored(): StoredReview[] {
    const value = this._settings.getSetting<Partial<StoredReview> | Array<Partial<StoredReview>> | null>(FORGOTTEN_REVIEW_KEY, null);
    return (Array.isArray(value) ? value : [value]).flatMap((review): StoredReview[] =>
      !review || typeof review.sessionId !== 'string' || typeof review.lastPresenceUtc !== 'string'
        ? []
        : [{
            sessionId: review.sessionId,
            lastPresenceUtc: review.lastPresenceUtc,
            deferred: review.deferred === true,
            cause: review.cause === 'closed' ? 'closed' : 'overnight'
          }]
    );
  }

  private schedule(): ScheduleSettingsDTO {
    return normalizeScheduleSettings(this._settings.getSetting<ScheduleSettingsDTO>('schedule_settings', {}));
  }

  /**
   * Where the question goes, and its toast while the window is hidden (P8c).
   * `openDashboard` is for Answer on a deferred question's card: a click of
   * the user's, so the window may come forward.
   */
  public setPromptOutlet(outlet: PromptOutlet, openDashboard?: () => void): void {
    this._outlet = outlet;
    this._openDashboard = openDashboard ?? null;
  }

  /** Never brings the window forward: it used to show() and focus() it (P8c). */
  private send(review: ForgottenSessionReviewDTO | null): void {
    this._shownId = review?.sessionId ?? null;
    if (this._outlet) {
      this._outlet.send(IPCChannel.ON_FORGOTTEN_SESSION_REVIEW, review);
      return;
    }
    const win = this._getWindow?.();
    if (!win || win.isDestroyed()) return;
    win.webContents.send(IPCChannel.ON_FORGOTTEN_SESSION_REVIEW, review);
  }
}

/** `18:04`, local: the toast's time, in main, which has no regional format. */
function localClock(iso: string): string {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}
