import path from 'path';
import { expect, vi } from 'vitest';
import { BusyBarDriver } from '../../src/main/hardware/busybar-driver';
import { DisplayRenderer } from '../../src/main/hardware/display-renderer';
import { PriorityPreemptionEngine } from '../../src/main/services/priority-preemption-engine';
import { SettingsRepository } from '../../src/main/db/repositories/settings-repository';
import { ActiveSessionDTO, UserMode } from '../../src/shared/dtos';
import { FRONT_ELEMENT_IDS } from '../../src/shared/device-constants';
import { ACTIVE_TRACKER_EVENT, BAR_MENU_EVENT, NOTHING_TIMING_EVENT, STANDUP_PROMPT_EVENT } from '../../src/shared/priority-defaults';
import { DAILY_STANDUP_TITLE } from '../../src/shared/schedule-defaults';
import { FRONT_ANIMATIONS } from '../../src/shared/render-constants';
import { FirmwareSimulator } from './firmware-simulator';

/**
 * A desk: the whole display stack -- driver, renderer, priority engine -- on
 * the firmware simulator, with every source that draws on the
 * bar reachable as a named event.
 *
 * Shared by the generated stress runs and the scripted regressions taken
 * from them. A test file using it must, itself:
 * - `vi.mock` `electron`, and preload the `.anim` files through a cached
 *   `loadAnimationSequence` mock (see display-stress.test.ts): under fake
 *   timers a real file read lands at an arbitrary point of simulated time;
 * - fake every timer but `setImmediate`, which is how file reads get a turn.
 */

export const ANIMATIONS_DIR = path.resolve(__dirname, '../../../../Animations');

/** mulberry32: small, seedable, and the same sequence on every machine. */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type EventName =
  | 'banner' | 'highBanner'
  | 'startTask' | 'startTaskFromBar' | 'pause' | 'resume' | 'tick' | 'stop' | 'finish'
  /** An interruption over the task, as the engine answers it: an ad-hoc session with the bolt. */
  | 'interrupt'
  /** The menu's DISCARD: the question, the click refusing it, and the second Pause that confirms. */
  | 'askDiscard' | 'cancelDiscard' | 'discard'
  /** The wheel's menu (P14c): turned to in any state, turned through, and closed. */
  | 'openMenu' | 'turnMenu' | 'closeMenu'
  | 'lunchStart' | 'lunchEnd' | 'awayStart' | 'awayEnd'
  /** Lunch beginning under Away, which takes over Away's pause and stays Away; and unlocking into it. */
  | 'lunchStartUnderAway' | 'awayEndIntoLunch'
  /** The bar unreachable, back, or rebooted while unreachable. */
  | 'barDrop' | 'barBack' | 'barReboot'
  /** The stand-up's prompt, OK on it -- the timer switches to the stand-up -- and its STOP, which brings the task before it back. */
  | 'standupPrompt' | 'joinStandup' | 'standupEnds'
  /** The "nothing timing" reminder asked, in Work with nothing running (P14e), and answered on the bar. */
  | 'nothingTiming' | 'answerNothingTiming'
  /** Another task timed beside the main one, starting and ending; and the main one stopped, the next taking its place. */
  | 'otherStarts' | 'otherStops' | 'nextTakesOver';

/** Lets real file reads land: the animation player and icon animator load `.anim` files from disk. */
export async function realTurns(count = 8): Promise<void> {
  for (let i = 0; i < count; i++) await new Promise(resolve => setImmediate(resolve));
}

/** Moves simulated time on, with real turns between slices so disk reads land in about the time they take. */
export async function advance(ms: number): Promise<void> {
  const SLICE_MS = 50;
  let left = ms;
  do {
    const slice = Math.min(left, SLICE_MS);
    await vi.advanceTimersByTimeAsync(slice);
    await realTurns(2);
    left -= slice;
  } while (left > 0);
}

/** How long a rebooting bar stays unreachable: several pings, as on the real one. */
const REBOOT_MS = 10_000;

/** The whole display stack, wired as `index.ts` and the IPC registry wire it. */
export class Desk {
  public readonly device: FirmwareSimulator;
  public readonly driver: BusyBarDriver;
  public readonly renderer: DisplayRenderer;
  public readonly priority: PriorityPreemptionEngine;
  public session: ActiveSessionDTO | null = null;
  public mode: UserMode = 'WORK';
  /** The state after each step, for reading a replayed seed. */
  public readonly timeline: string[] = [];
  private readonly startedAt = Date.now();
  private sessionCount = 0;
  private menuOpen = false;
  private menuIndex = 0;
  private menuConfirm = false;
  /** The "nothing timing" reminder is asked, as ReminderService holds it. */
  private nothingAsked = false;
  /** How many tasks run beside the main one. */
  private others = 0;
  /** The session the stand-up switched away from, to restart when it ends. */
  private beforeStandup: ActiveSessionDTO | null = null;
  /** Until when the bar is rebooting, and no `barBack` brings it back. */
  private rebootingUntil = 0;
  private readonly next: () => number;

  /**
   * @param firmwareVersion The bar's firmware: 1.2 and 1.3 read different
   *   `.anim` formats, and the simulator reports a file in the wrong one.
   */
  constructor(seed: number, firmwareVersion = '1.2.4') {
    this.next = random(seed ^ 0x5eed);
    // Seeded too, so a replay meets the same latencies.
    this.device = new FirmwareSimulator({
      settleMs: 500,
      latencyMs: () => 2 + Math.floor(this.next() * 40),
      timingToleranceMs: 0,
      firmwareVersion
    }).install();

    const store = new Map<string, unknown>();
    const settings = {
      getSetting: (key: string, fallback: unknown) => (store.has(key) ? store.get(key) : fallback),
      setSetting: (key: string, value: unknown) => store.set(key, value)
    } as unknown as SettingsRepository;

    this.driver = new BusyBarDriver({ ipAddress: '10.0.4.20', forceMock: false });
    this.driver.startStateStreamListener = () => undefined;
    this.priority = new PriorityPreemptionEngine(settings);
    this.renderer = new DisplayRenderer(this.driver, this.priority, { animationsDir: ANIMATIONS_DIR });
    this.priority.setRenderer(this.renderer);
    // The user's configuration: idle shows the firmware clock, which is the
    // one path that closes the device's screen on purpose.
    this.renderer.setShowIdleClockFallback(true);
    this.renderer.setOthersRunningSource(() => (this.session ? this.others : 0));
    // As InputDecoder does: an open menu is drawn again whenever the
    // display frees.
    this.priority.addBackgroundScreen([BAR_MENU_EVENT], () => {
      if (this.menuOpen) this.drawMenu();
    });
    // As main does: NOTHING TIMING is a state while asked, drawn again when
    // the display frees.
    this.priority.addBackgroundScreen([NOTHING_TIMING_EVENT], () => {
      if (this.nothingAsked) this.renderer.renderNothingTiming();
    });
  }

  public async connect(): Promise<void> {
    const connected = this.driver.connect();
    await advance(200);
    expect(await connected).toBe(true);
  }

  public fire(event: EventName): void {
    switch (event) {
      case 'banner':
      case 'highBanner':
        this.renderer.renderNotificationBanner({
          appName: 'Slack', title: 'Ana', body: 'Lunch?', iconId: 'slack',
          eventName: event === 'banner' ? 'messagingPriority' : 'highNotificationPriority',
          timeoutMs: 3000
        });
        return;
      case 'startTask':
      case 'startTaskFromBar': {
        // From the bar: a task picked in the wheel's menu, as from the app
        // otherwise. No interruption here, where the menu offers none.
        if (event === 'startTaskFromBar' && !this.menuOpen) return;
        this.session = this.newSession();
        // The engine's listeners in the order they subscribed: the decoder's
        // closes the menu -- whose release hands the display to the session
        // just started -- ContextScheduleService's leaves Lunch.
        this.closeMenu();
        this.workThroughLunch();
        // The reminder's subscriber: a start ends "nothing timing".
        this.closeNothingTiming();
        // The IPC registry's subscriber renders the session.
        this.renderer.renderActiveSession(this.session);
        return;
      }
      case 'interrupt': {
        if (this.session?.interruption) return;
        const held = this.session;
        const next = this.newSession();
        this.session = {
          ...next, isAdHoc: true, taskId: `adhoc_${this.sessionCount}`, taskKey: 'MISC-1', taskTitle: 'Interruption',
          interruption: {
            id: `i${this.sessionCount}`, name: null, title: 'Interruption', startedAtUtc: next.startTimeUtc, index: 1,
            source: 'window', interruptedSessionId: held?.sessionId ?? null, interruptedTaskKey: held?.taskKey ?? null,
            interruptedTaskTitle: held?.taskTitle ?? null, interruptedWasPaused: held?.status === 'PAUSED', waiting: [], asksWhichWait: false
          }
        };
        this.closeMenu();
        this.closeNothingTiming();
        this.renderer.renderActiveSession(this.session);
        return;
      }
      case 'openMenu':
        // As InputDecoder does: the first notch, in any state but a question.
        if (this.menuOpen || this.priority.getActiveLockEventName() === NOTHING_TIMING_EVENT) return;
        this.menuOpen = true;
        this.menuIndex = 0;
        this.menuConfirm = false;
        this.drawMenu();
        return;
      case 'turnMenu':
        if (!this.menuOpen) return;
        this.menuIndex = (this.menuIndex + 1) % 3;
        this.menuConfirm = false;
        this.drawMenu();
        return;
      case 'closeMenu':
        // The click, or the menu left untouched: the release alone draws.
        this.closeMenu();
        return;
      case 'pause':
      case 'resume':
        if (!this.session) return;
        this.session = { ...this.session, status: event === 'pause' ? 'PAUSED' : 'TRACKING' };
        if (event === 'resume') this.workThroughLunch();
        this.renderer.renderActiveSession(this.session);
        return;
      case 'tick':
        if (!this.session) return;
        this.session = { ...this.session, elapsedSeconds: this.session.elapsedSeconds + 61 };
        this.renderer.renderActiveSession(this.session);
        return;
      case 'askDiscard':
        // Pause on the menu's DISCARD: the question, drawn in its place.
        if (!this.session || !this.menuOpen) return;
        this.menuConfirm = true;
        this.drawMenu();
        return;
      case 'cancelDiscard':
        // The click says no: back to the entry.
        if (!this.menuConfirm) return;
        this.menuConfirm = false;
        this.drawMenu();
        return;
      case 'discard':
        if (!this.session) return;
        this.session = null;
        // As InputDecoder does it: the menu closes first, and the engine's
        // subscriber draws the empty session. No scene: nothing was kept.
        this.closeMenu();
        this.renderer.renderActiveSession(null);
        return;
      case 'otherStarts':
      case 'otherStops':
        // Only beside a main task; each notifies, and the session is drawn.
        if (!this.session || (event === 'otherStops' && this.others === 0)) return;
        this.others += event === 'otherStarts' ? 1 : -1;
        this.renderer.renderActiveSession(this.session);
        return;
      case 'nextTakesOver':
        // The main task's Stop with another running: the next is drawn in its
        // place, never the idle clock, and LOGGED plays over it.
        if (!this.session || this.session.interruption || this.others === 0) return;
        this.others--;
        this.session = this.newSession();
        this.closeMenu();
        this.renderer.renderActiveSession(this.session);
        this.renderer.renderTaskLogged();
        return;
      case 'stop':
      case 'finish':
        if (!this.session) return;
        this.others = 0;
        this.session = null;
        // The decoder's subscriber closes a menu about the session ended.
        this.closeMenu();
        // The engine's subscriber first, then the IPC handler's scene.
        this.renderer.renderActiveSession(null);
        if (event === 'stop') this.renderer.renderTaskLogged();
        else this.renderer.renderTaskCompletionConfetti();
        return;
      // As ContextScheduleService does them.
      case 'barDrop':
        this.device.offline = true;
        return;
      case 'barBack':
        if (Date.now() >= this.rebootingUntil) this.device.offline = false;
        return;
      case 'barReboot':
        // An outage first, the driver seeing a dropped link, and one that
        // lasts: a bar back in the same tick would be a reboot no ping saw.
        this.device.offline = true;
        this.device.reboot();
        this.rebootingUntil = Date.now() + REBOOT_MS;
        return;
      case 'standupPrompt':
        this.renderer.renderCeremonyPrompt('STANDUP', 'Daily Stand-Up');
        return;
      case 'joinStandup': {
        // As ContextScheduleService.joinStandup does: the engine stops the
        // session and starts the stand-up under the prompt's lock, its
        // subscriber drawing each, and the prompt's release draws once more.
        if (this.session?.taskTitle === DAILY_STANDUP_TITLE) return;
        this.beforeStandup = this.session?.status === 'TRACKING' ? this.session : null;
        this.closeMenu();
        if (this.session) {
          this.session = null;
          this.renderer.renderActiveSession(null);
        }
        this.session = { ...this.newSession(), taskTitle: DAILY_STANDUP_TITLE, isAdHoc: true };
        this.closeNothingTiming();
        this.renderer.renderActiveSession(this.session);
        this.priority.releaseActiveLock('standupPromptPriority');
        return;
      }
      case 'standupEnds': {
        if (this.session?.taskTitle !== DAILY_STANDUP_TITLE) return;
        // STOP: the engine's subscriber and the LOGGED scene, as 'stop';
        // then, once every listener has heard, the task before comes back.
        this.session = null;
        this.closeMenu();
        this.renderer.renderActiveSession(null);
        this.renderer.renderTaskLogged();
        const before = this.beforeStandup;
        this.beforeStandup = null;
        if (before) {
          this.session = { ...this.newSession(), taskId: before.taskId, taskKey: before.taskKey, taskTitle: before.taskTitle };
          this.closeNothingTiming();
          this.renderer.renderActiveSession(this.session);
        }
        return;
      }
      case 'nothingTiming':
        // As ReminderService asks it -- once, in Work, nothing running -- and
        // main draws it.
        if (this.session || this.mode !== 'WORK' || this.nothingAsked) return;
        this.nothingAsked = true;
        this.renderer.renderNothingTiming();
        return;
      case 'answerNothingTiming':
        // Pause or the click while it holds the display: the reminder is put
        // away, and main lets go of the screen.
        if (this.priority.getActiveLockEventName() !== NOTHING_TIMING_EVENT) return;
        this.closeNothingTiming();
        return;
      case 'lunchStart':
        this.pauseForBreak();
        return this.enterMode('LUNCH');
      case 'lunchStartUnderAway':
        if (this.mode !== 'AWAY') return;
        // Lunch pauses the task Away left timing, and it is drawn so
        // under the scene.
        this.pauseForBreak();
        return;
      case 'awayEndIntoLunch':
        if (this.mode !== 'AWAY') return;
        return this.enterMode('LUNCH');
      case 'awayStart':
        // Away pauses nothing (2026-11-17): the task keeps timing under it.
        return this.enterMode('AWAY');
      case 'lunchEnd':
      case 'awayEnd':
        if (this.mode !== (event === 'lunchEnd' ? 'LUNCH' : 'AWAY')) return;
        return this.enterMode('WORK');
    }
  }

  /** The wheel's menu is open: it holds the display until a pick, the click or the idle close. */
  public get isMenuOpen(): boolean {
    return this.menuOpen;
  }

  public note(what: string): void {
    const lock = this.priority.getActiveLockEventName();
    this.timeline.push(
      `${String(Date.now() - this.startedAt).padStart(6)} ms  ${what.padEnd(40)} lock ${String(lock)}, ` +
        `session ${this.session?.status ?? 'none'}, mode ${this.mode}, panel [${this.device.shown().join(', ')}]`
    );
  }

  public dispose(): void {
    this.renderer.dispose();
    this.driver.disconnect();
    this.device.uninstall();
  }

  /**
   * A session starting or resuming during lunch is the user working through
   * it: ContextScheduleService's session listener, which runs before the IPC
   * registry's render of the session, leaves Lunch.
   */
  private workThroughLunch(): void {
    if (this.mode === 'LUNCH') this.enterMode('WORK');
  }

  /**
   * Lunch and Away pause the running task (P8b): ContextScheduleService
   * pauses it before it switches the mode, so the IPC registry's render of
   * the paused session comes first and the mode's scene lands over it.
   */
  private pauseForBreak(): void {
    if (this.session?.status !== 'TRACKING') return;
    this.session = { ...this.session, status: 'PAUSED' };
    this.renderer.renderActiveSession(this.session);
  }

  private drawMenu(): void {
    this.renderer.renderBarMenu({
      icon: 'task', label: 'T-1', detail: 'RECENT', position: { index: this.menuIndex, count: 3 },
      ...(this.menuConfirm ? { confirm: 'DISCARD' as const } : {})
    });
  }

  /** As InputDecoder.closeMenu: lets go of the display, which the engine hands back. */
  private closeMenu(): void {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.menuConfirm = false;
    this.priority.releaseActiveLock(BAR_MENU_EVENT);
  }

  private enterMode(mode: UserMode): void {
    this.mode = mode;
    this.priority.setUserMode(mode);
    this.renderer.setContextMode(mode);
    // The schedule's check switches the mode, then the reminders run: out of
    // Work, the reminder goes.
    if (mode !== 'WORK') this.closeNothingTiming();
  }

  /** As main's listener on ReminderService: the reminder gone, its screen let go of. */
  private closeNothingTiming(): void {
    if (!this.nothingAsked) return;
    this.nothingAsked = false;
    this.priority.releaseActiveLock(NOTHING_TIMING_EVENT);
  }

  private newSession(): ActiveSessionDTO {
    this.sessionCount++;
    return {
      sessionId: `s${this.sessionCount}`, projectId: 'p', taskId: `T-${this.sessionCount}`, taskKey: `T-${this.sessionCount}`,
      taskTitle: 'Stress the bar', isAdHoc: false, status: 'TRACKING', startTimeUtc: new Date().toISOString(),
      totalPausedSeconds: 0, elapsedSeconds: 0
    };
  }
}

/**
 * Once everything has timed out, the panel shows what the state says it
 * should: no screen stuck from an event long over.
 */
export function expectSettledScreen(desk: Desk): void {
  const shown = desk.device.shown();
  const lock = desk.priority.getActiveLockEventName();
  const context = `mode ${desk.mode}, lock ${String(lock)}, session ${desk.session?.status ?? 'none'}, panel [${shown.join(', ')}]`;
  // The menu outranks Lunch, not Away; under Away it waits, and comes
  // back as a background screen when Away ends.
  // Lunch can begin under Away here, as the 'modes' case scripts it, and
  // Away's lock then stays.
  const away = desk.mode === 'AWAY' || lock === 'awayModePriority';
  if (away || (desk.mode === 'LUNCH' && !desk.isMenuOpen)) {
    if (!desk.device.isShowing(FRONT_ELEMENT_IDS.SCENE)) throw new Error(`Expected the ${desk.mode} scene: ${context}`);
    // Which scene, not just a scene: unlocked into lunch, the mode said
    // LUNCH while Away's lock kept the coffee cup up (real bar, 2026-10-15).
    const scene = desk.device.elements.get(FRONT_ELEMENT_IDS.SCENE)?.path ?? '';
    const expected = desk.mode === 'LUNCH' ? FRONT_ANIMATIONS.LUNCH : FRONT_ANIMATIONS.AWAY;
    if (!scene.startsWith(expected)) throw new Error(`Expected ${expected}, the panel plays ${scene}: ${context}`);
    // Nothing over it: the tracker's stopwatch went on playing over the
    // sandwich when lunch stopped a running task (real bar, 2026-10-16).
    if (desk.device.isShowing(FRONT_ELEMENT_IDS.ICON)) throw new Error(`Expected no icon over the ${desk.mode} scene: ${context}`);
    return;
  }
  // The user's hand on the bar: it stays over everything else until it closes.
  if (desk.isMenuOpen) {
    if (lock !== BAR_MENU_EVENT || !desk.device.has(FRONT_ELEMENT_IDS.FRAME)) {
      throw new Error(`Expected the bar's menu, which is open: ${context}`);
    }
    return;
  }
  // The stand-up's prompt waits for an answer, holding the display with the
  // meeting scene alone: no frame, no session icon over the table.
  if (lock === STANDUP_PROMPT_EVENT) {
    const scene = desk.device.elements.get(FRONT_ELEMENT_IDS.SCENE)?.path ?? '';
    if (!desk.device.isShowing(FRONT_ELEMENT_IDS.SCENE) || !scene.startsWith(FRONT_ANIMATIONS.MEETING)) {
      throw new Error(`Expected the stand-up's meeting scene, the panel plays ${scene || 'nothing'}: ${context}`);
    }
    if (desk.device.isShowing(FRONT_ELEMENT_IDS.ICON)) throw new Error(`Expected no icon over the meeting scene: ${context}`);
    if (desk.device.has(FRONT_ELEMENT_IDS.FRAME)) throw new Error(`Expected no frame over the meeting scene: ${context}`);
    return;
  }
  // NOTHING TIMING, asked and unanswered: its scene alone, the empty chair,
  // with nothing running and no icon over it.
  if (lock === NOTHING_TIMING_EVENT) {
    const scene = desk.device.elements.get(FRONT_ELEMENT_IDS.SCENE)?.path ?? '';
    if (desk.session || !desk.device.isShowing(FRONT_ELEMENT_IDS.SCENE) || !scene.startsWith(FRONT_ANIMATIONS.NOTHING_TIMING)
      || desk.device.isShowing(FRONT_ELEMENT_IDS.ICON)) {
      throw new Error(`Expected NOTHING TIMING's scene alone, with nothing running, the panel plays ${scene || 'nothing'}: ${context}`);
    }
    return;
  }
  // The stand-up tracks on the session screen, with the meeting icon -- not
  // under the prompt's scene, which made joining look like nothing happened.
  if (lock === ACTIVE_TRACKER_EVENT && desk.session?.status === 'TRACKING' && desk.session.taskTitle === DAILY_STANDUP_TITLE) {
    if (!desk.device.has(FRONT_ELEMENT_IDS.FRAME) || desk.device.isShowing(FRONT_ELEMENT_IDS.SCENE)) {
      throw new Error(`Expected the session screen, not the meeting scene: ${context}`);
    }
    return;
  }
  if (lock !== null || desk.session) {
    if (!desk.device.has(FRONT_ELEMENT_IDS.FRAME)) throw new Error(`Expected a frame: ${context}`);
    return;
  }
  // Idle, with the firmware clock: the app has handed the display back.
  if (shown.length > 0) throw new Error(`Expected an empty panel for the idle clock: ${context}`);
}
