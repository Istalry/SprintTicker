import { BusyBarDriver } from './busybar-driver';
import { createHash } from 'crypto';
import { ActiveSessionDTO, ColorThemeId, LedAnimationMode, HardwareDisplayStateDTO, ScreenIconDTO, BitmapIconId, UserMode, DisplayElementDTO, ArgumentException, ArgumentNullException, TaskDTO, ResumePromptDTO } from '../../shared/dtos';
import { getBitmapById } from '../../shared/pixel-bitmaps';
import { AppIconBitmapProcessor } from './app-icon-bitmap-processor';
import { IPriorityPreemptionEngine, NotificationEventName } from '../services/priority-preemption-engine';
import { PixelCanvas } from './pixel-canvas';
import {
  ANIMATED_ICONS, DISPLAY_CONSTANTS, FRONT_ANIMATIONS, SCENE_ICONS, TASK_DONE_DISPLAY_SECONDS, TASK_LOGGED_DISPLAY_SECONDS,
  EOD_COMPLETE_DISPLAY_SECONDS
} from '../../shared/render-constants';
import { composeNotificationBanner } from '../../shared/notification-text';
import { encodeMatrixToPng } from './pixel-matrix-to-png';
import { AnimationPlayer } from './animation-player';
import { DeviceRequestError, FrameOutcome, describeError } from './device-errors';
import { IconAnimator } from './icon-animator';
import { defaultAnimationsDir, loadAnimationSequence } from './animation-sequence';
import { DEVICE_APPLICATION_NAME } from '../../shared/device-constants';
import { isAdHocTaskId } from '../db/id-generator';
import { measureText } from '../../shared/proportional-text';
import { ROW0_FONT, ROW1_FONT, TIMER_FONT } from '../../shared/fonts/pixel-font';
import { BarWord, barToPlaceLabel, othersRunningLabel } from '../../shared/words';
import { sanitizeAsciiText } from '../../shared/text-sanitizer';
import {
  ACTIVE_TRACKER_EVENT, BAR_MENU_EVENT, NOTHING_TIMING_EVENT, RESUME_PROMPT_EVENT, STANDUP_PROMPT_EVENT
} from '../../shared/priority-defaults';


const CONFIRM_COLOR = '#EF4444';
/** Waiting on the user: amber, as the window's token (CLAUDE.md §6). */
const WAITING_COLOR = '#F59E0B';
/** The green of a task running, as the status LED's: "+1", on a paused task's screen too. */
const RUNNING_COLOR = '#10B981';
/** Blank columns kept between row 1's text and "+1". */
const OTHERS_GAP_PX = 2;
/** Between the key and the time when both share row 0. */
const ROW0_TIME_GAP_PX = 2;
const CONFIRM_HINT_COLOR = '#E5E7EB';
/**
 * After lunch, about a task no longer the user's. Pause answers yes and the
 * wheel's click no, as on every question on the bar (P14b).
 */
export const RESUME_PROMPT_TEXT = { question: 'NOT YOURS', hint: 'RESUME IT?' } as const;
/**
 * After an interruption: row 0 is the task it would bring back, row 1 the
 * question. No button is named: Pause is yes on every question (P14b).
 */
export const RESUME_AFTER_INTERRUPTION_TEXT = { fallback: 'YOUR TASK', hint: 'BACK TO IT?' } as const;
/**
 * After Lunch, Away or the stand-up, over the held task's key. Not BACK TO
 * IT?: Back is the end of an interruption in every word of the app, and the
 * window's answer here is Resume (P15d).
 */
export const RESUME_AFTER_BREAK_HINT = 'RESUME?';
const RESUME_PROMPT_LED = '#F59E0BFF';

/**
 * The question the wheel's menu asks before DONE or DISCARD (P14c): a second
 * Pause answers yes and the wheel's click no, as every question on the bar.
 */
export type MenuConfirm = 'DONE' | 'DONE_UNLISTED' | 'DISCARD';
export const MENU_CONFIRM_TEXT: Record<MenuConfirm, { question: string; hint: string }> = {
  DONE: { question: `${BarWord.DONE}?`, hint: BarWord.AGAIN_YES },
  // Marking done a task the provider no longer lists as the user's:
  // reassigned, closed or moved.
  DONE_UNLISTED: { question: BarWord.NOT_YOURS, hint: `${BarWord.DONE} ANYWAY?` },
  DISCARD: { question: `${BarWord.DISCARD}?`, hint: BarWord.AGAIN_YES }
};

/** One screen of the wheel's menu, as `InputDecoder` asks it drawn. */
export interface BarMenuScreen {
  icon: BitmapIconId;
  label: string;
  detail: string;
  position: SelectionPosition;
  /** The entry's question, asked in place of the entry until it is answered. */
  confirm?: MenuConfirm;
}

/**
 * ❚❚ before the paused key (P14a): two bars of the row-0 capitals' height,
 * drawn rather than typed, since the fonts are ASCII only.
 */
export const PAUSED_MARK = { barWidth: 1, gap: 1, height: 5, after: 2 } as const;
/** The width ❚❚ and its gap take from row 0. */
export const PAUSED_MARK_WIDTH = PAUSED_MARK.barWidth * 2 + PAUSED_MARK.gap + PAUSED_MARK.after;

/** Between the task selector's row-1 label and its `3/12`. */
const SELECTION_LABEL_GAP_PX = 2;
const SELECTION_LABEL_COLOR = '#9CA3AF';
const SELECTION_POSITION_COLOR = '#E5E7EB';
/** The selector's scroll bar: a dark track, a thumb in the selector's blue. */
const SELECTION_TRACK_COLOR = '#1E293B';
const SELECTION_THUMB_COLOR = '#3B82F6';
/** A thumb narrower than this reads as a stray pixel on the LEDs. */
const SELECTION_THUMB_MIN_PX = 3;

/** Where the selector's current item sits in its list; `index` counts from 0. */
export interface SelectionPosition {
  index: number;
  count: number;
}

/** What the task selector shows beside the item's name. */
export interface TaskSelectionOptions {
  /** Row 1's text for a task: its key. Ignored for a project, which reads "Project". */
  description?: string;
  /** Omitted for a list with nothing real in it ("No Tasks"): no number, no bar. */
  position?: SelectionPosition;
  /** A task's status, shown by its card; a project has none. */
  status?: TaskDTO['status'];
}

/** The card each task status is drawn with. */
const TASK_STATUS_ICONS: Readonly<Record<TaskDTO['status'], BitmapIconId>> = {
  todo: 'task',
  in_progress: 'task_in_progress',
  done: 'task_done'
};
/**
 * A finished task's name is dimmed, so the eye skips it -- but only so far.
 * It is still the item on screen and has to be read on the LEDs; the row-1
 * grey (#9CA3AF) is too dark for the one line that names the task.
 */
const SELECTION_DONE_TITLE_COLOR = '#CBD5E1';

/** Behaviour switches for {@link DisplayRenderer.requestRender}. */
export interface RequestRenderOptions {
  /**
   * Whether a preempted request should be replayed once the display frees.
   *
   * Defaults to true, which is right for one-shot screens such as alerts and
   * ceremony prompts. False for anything drawn on a repeating timer.
   */
  queueOnPreempt?: boolean;
}

/**
 * Everything needed to draw a notification banner.
 *
 * An object rather than the previous six positional arguments, because the
 * argument that mattered -- which priority class the notification belongs to --
 * was not among them and had to be guessed from the priority number.
 * The number itself is no longer passed at all: the engine owns it.
 */
export interface NotificationBannerOptions {
  /**
   * The three fields are passed separately, not pre-joined by the caller.
   *
   * They used to arrive as a `senderName` string the listener had already
   * built, plus a `channelName` it prefixed in brackets. Nothing on that path
   * knew the row holds eleven characters, so the label consumed ten of them and
   * the message never appeared. Composition now happens in one tested place --
   * `composeNotificationBanner` -- which needs the parts, not the sentence.
   */
  appName?: string;
  /** The toast's title, which for a chat app is the sender. */
  title?: string;
  /** The toast's message body. */
  body?: string;
  /** Which priority class the source rule assigned this notification to. */
  eventName?: NotificationEventName;
  /** Fallback hand-drawn bitmap, used only when no real icon resolved. */
  iconId?: BitmapIconId;
  /** A real 16x16 app icon, which takes precedence over `iconId`. */
  customIconData?: (string | null)[][];
  /** How long the banner holds the display before releasing its lock. */
  timeoutMs?: number;
  /**
   * Show that a message arrived without showing what it said.
   *
   * Set from the source rule's `hideMessageBody`. The sender or channel stays
   * on the top row; the body is replaced by a placeholder, on the rear preview
   * as well as the front matrix.
   */
  hideBody?: boolean;
}

export interface DisplayPayload {
  frontElements: Array<Record<string, unknown>>;
  ledColorHex?: string;
}

const APP_NAME = DEVICE_APPLICATION_NAME;

/** The emulator-only element the animated icon's current frame is shown as. */
const ICON_PREVIEW_ELEMENT_ID = 'icon_anim_preview';

/** Collaborators a test may substitute. */
export interface DisplayRendererOptions {
  iconAnimator?: IconAnimator;
  /**
   * Where the animations live. The default is derived from `__dirname`, which
   * is only right in the bundled build (`dist/main`); from source, as under
   * the test runner, it points one level short of the repository.
   */
  animationsDir?: string;
}

/**
 * Service rendering hardware display screen payloads according to physical pixel templates.
 * Front Display (72x16 RGB LED): All content is rasterized into a pixel canvas, encoded as
 * a 72×16 PNG, and transmitted via the asset upload pipeline to avoid JSON buffer issues.
 * Rear Display (160x80 OLED): Legacy element-based rendering retained for rear OLED.
 */
export class DisplayRenderer {
  private _driver: BusyBarDriver;
  /**
   * Signature of the frame the device is believed to be showing.
   *
   * Null means "unknown, transmit regardless" -- after a failure, a manual
   * clear, or a reconnect, where the device's actual contents no longer follow
   * from what we last sent.
   */
  private lastTransmittedSignature: string | null = null;
  private priorityEngine?: IPriorityPreemptionEngine;
  private colorTheme: ColorThemeId = 'emerald';
  private ledMode: LedAnimationMode = 'SOLID';

  private lastState: HardwareDisplayStateDTO = {
    frontElements: [],
    ledColorHex: '#10B981FF',
    ledMode: 'SOLID',
    colorTheme: 'emerald',
  };

  private stateChangeCallbacks: Set<(state: HardwareDisplayStateDTO) => void> = new Set();
  private isCelebrating: boolean = false;
  private celebrationTimeout: NodeJS.Timeout | null = null;
  private lastSessionCache: ActiveSessionDTO | null = null;
  /**
   * The last screen drawn under each lock, so the end of a one-shot scene can
   * give the display back to whoever holds it. A scene plays over every lock
   * -- DONE! during Play Mode, a banner arriving during LOGGED -- and ending
   * it on the session used to drop the holder's screen for the idle clock,
   * with the lock still held and nothing left to redraw it. Per lock, not one
   * slot: a lock can be taken again without drawing (a compile inside a
   * build keeps the build's screen), and a banner in between must not make
   * the build's screen forgotten.
   */
  private readonly grantedScreens = new Map<string, () => DisplayPayload>();
  private animationPlayer: AnimationPlayer;
  /** Tracked so a second banner cannot be cut short by the first one's timer. */
  private _bannerReleaseTimer: NodeJS.Timeout | null = null;
  private frameBufferToggle: boolean = false;
  private iconAnimator: IconAnimator;
  /**
   * The animated icon the frame being painted carries, if any.
   *
   * Set by the paint helpers and consumed by `transmitFrame`, which resets it:
   * a screen that does not ask for an animated icon therefore removes the
   * previous screen's, rather than leaving it spinning over the wrong text.
   */
  private frameIcon: string | null = null;
  /**
   * The icon the frame being painted shows, for the mini timer. Kept like
   * `frameIcon`, and consumed with it, so a screen without one clears it.
   */
  private frameScreenIcon: ScreenIconDTO | null = null;
  private screenIcon: ScreenIconDTO | null = null;
  private screenIconCallbacks: Set<(icon: ScreenIconDTO | null) => void> = new Set();
  private showIdleClockFallback: boolean = false;

  /** The software 72×16 pixel canvas that is encoded and uploaded each frame. */
  private canvas: PixelCanvas = new PixelCanvas(
    DISPLAY_CONSTANTS.FRONT_GRID_WIDTH,
    DISPLAY_CONSTANTS.FRONT_GRID_HEIGHT
  );

  constructor(driver: BusyBarDriver, priorityEngine?: IPriorityPreemptionEngine, options: DisplayRendererOptions = {}) {
    if (!driver) {
      throw new ArgumentNullException('driver');
    }
    this._driver = driver;
    this.priorityEngine = priorityEngine;
    const animationsDir = options.animationsDir ?? defaultAnimationsDir();
    this.animationPlayer = new AnimationPlayer(driver, animationsDir);
    this.animationPlayer.setLedColorCallback(() => this.lastState.ledColorHex);
    this.onAnimationFrame = this.onAnimationFrame.bind(this);
    this.iconAnimator =
      options.iconAnimator ??
      new IconAnimator(driver, name => loadAnimationSequence(animationsDir, name), {
        onPreviewFrame: frame => this.onIconPreviewFrame(frame)
      });
    // Optional: test doubles of the driver are often not emitters.
    if (typeof driver.on === 'function') {
      driver.on('reconnected', () => this.redrawAfterReconnect());
      // A frame that waited behind another landed: as for one sent at once,
      // a finished scene under it can go now.
      driver.on('frameSent', () => {
        if (this.animationPlayer.isHardwareAnimationActive()) return;
        this.animationPlayer.retireScene().catch(err =>
          console.error('[DisplayRenderer] Retiring the scene under a deferred frame failed:', err));
      });
    }
  }

  /**
   * Draws what is current on a bar that just came back from an outage.
   *
   * The device may have rebooted, and what it showed before is a screen from
   * before the outage either way: the driver used to replay the last pending
   * frame, which left BUILDING 40% on the bar long after the build ended,
   * because the clear that followed failed while the bar was away
   * (2026-10-07). The driver forgets the panel; this redraws past every cache
   * that would call the screen already sent.
   */
  private redrawAfterReconnect(): void {
    this.invalidateFrameCache();
    this.animationPlayer.forgetDevice();
    // The scene's own end draws the next screen.
    if (this.isCelebrating) return;
    const holder = this.priorityEngine?.getActiveLockEventName() ?? null;
    if (holder !== null && holder !== ACTIVE_TRACKER_EVENT && this.resumeScreen(holder)) return;
    // Stopped first, or Lunch and Away would find their animation already
    // playing and leave the scene the device lost undrawn.
    this.animationPlayer.stop();
    this.setContextMode(this._contextMode);
  }

  /**
   * Lays the animated icon's current frame over the emulator's copy of the
   * screen. Emulator only: the device animates the icon itself.
   */
  private onIconPreviewFrame(frame: Buffer | null): void {
    if (this.stateChangeCallbacks.size === 0) return;
    const base = this.lastState.frontElements.filter(el => el.id !== ICON_PREVIEW_ELEMENT_ID);
    const overlay = frame
      ? [{ id: ICON_PREVIEW_ELEMENT_ID, type: 'image', x: 0, y: 0, data: `data:image/png;base64,${frame.toString('base64')}` }]
      : [];
    this.lastState.frontElements = [...base, ...(overlay as unknown as DisplayElementDTO[])];
    for (const callback of this.stateChangeCallbacks) {
      callback(this.lastState);
    }
  }

  private onAnimationFrame(frameBuffer: Buffer, _frameIndex: number) {
    this.lastTransmittedSignature = null;

    // Nobody is watching the emulator, so there is nothing to encode. This ran
    // per frame for the whole of a looping animation -- base64 of every frame
    // of a 1,080-frame lunch screen -- whether or not the window was even open.
    if (this.stateChangeCallbacks.size === 0) return;

    const base64 = frameBuffer.toString('base64');
    const imgElement = { id: 'anim_frame', type: 'image', x: 0, y: 0, data: `data:image/png;base64,${base64}` };
    this.lastState.frontElements = [imgElement as unknown as DisplayElementDTO];
    for (const callback of this.stateChangeCallbacks) {
      callback(this.lastState);
    }
  }

  public setPriorityEngine(engine: IPriorityPreemptionEngine): void {
    this.priorityEngine = engine;
  }

  /**
   * Forgets what the device is believed to be showing.
   *
   * Call after anything that changes the display outside `transmitFrame` -- a
   * clear, a reconnect, an animation taking over the panel -- otherwise the
   * next identical frame is deduplicated against a device that is no longer
   * showing it, and the display stays blank.
   */
  public invalidateFrameCache(): void {
    this.lastTransmittedSignature = null;
    this.iconAnimator.reset();
  }

  /// <summary>
  /// Mandatorily evaluates the requested display draw against the Priority Preemption Engine.
  /// If evaluated as suppressed or preempted, hardware transmission is strictly blocked.
  /// </summary>
  public requestRender(
    eventName: string,
    renderFn: () => DisplayPayload,
    options: RequestRenderOptions = {}
  ): DisplayPayload {
    if (!eventName) throw new ArgumentNullException('eventName');
    if (!renderFn) throw new ArgumentNullException('renderFn');

    if (this.priorityEngine) {
      const engine = this.priorityEngine;
      // A screen that redraws on a timer must not be queued for replay: by the
      // time the lock frees, every queued frame is stale, and the tracker is
      // redrawn anyway when `releaseActiveLock` restores the context mode.
      // A replay is a grant like the one below, made later by the engine, and
      // goes through the same steps. It used to replay `renderFn` bare: a
      // banner queued during Lunch was drawn when Lunch let go, but with the
      // sandwich never stopped its frame waited behind the scene, and the
      // banner's end then cleared a panel that had never shown it.
      const queueCallback = options.queueOnPreempt === false
        ? undefined
        : () => { this.drawGranted(engine, eventName, renderFn); };
      const evalResult = engine.evaluateRequest(eventName, undefined, queueCallback);
      if (!evalResult || !evalResult.shouldRender) {
        // Suppressed or queued. `evaluateRequest` does not take the lock on
        // either path, so there is nothing to release here.
        return {
          frontElements: this.lastState.frontElements as unknown as Array<Record<string, unknown>>,
          ledColorHex: this.lastState.ledColorHex
        };
      }
      return this.drawGranted(engine, eventName, renderFn);
    }

    return renderFn();
  }

  /** Draws a screen whose lock the engine has just granted, now or on a replay. */
  private drawGranted(
    engine: IPriorityPreemptionEngine, eventName: string, renderFn: () => DisplayPayload
  ): DisplayPayload {
    // The lock is held by this event from here on. If the render throws, no
    // other code path releases it, and the display stays frozen at this
    // priority until the user presses BACK.
    this.grantedScreens.set(eventName, renderFn);
    this.endModeSceneFor(eventName);
    try {
      return renderFn();
    } catch (err) {
      engine.releaseActiveLock(eventName);
      throw err;
    }
  }

  /**
   * The looping scenes a lock holds the display with, by the lock. A one-shot
   * scene (GO!, DONE!, LOGGED) plays over every lock and ends on its own
   * timer; these play until something else takes the display.
   */
  private static readonly LOCK_SCENES: Readonly<Record<string, string>> = {
    lunchModePriority: FRONT_ANIMATIONS.LUNCH,
    awayModePriority: FRONT_ANIMATIONS.AWAY,
    [STANDUP_PROMPT_EVENT]: FRONT_ANIMATIONS.MEETING,
    [NOTHING_TIMING_EVENT]: FRONT_ANIMATIONS.NOTHING_TIMING
  };

  /**
   * Stops the looping scene of the lock another screen takes the display
   * from: Lunch's, Away's, the stand-up prompt's. Nothing else draws over a
   * mode, so stopping it was left to `setContextMode` -- but leaving Lunch,
   * the release of its lock can hand the display to a screen that waited
   * behind it first (an editor's compile screen, once), whose frame was held
   * back behind the scene still playing, and the sandwich stayed up under a
   * lock that said otherwise. The prompt's meeting table did the same to the
   * bar's picker opened over it: open, taking presses, and never on the panel
   * (stress seed 1159).
   */
  private endModeSceneFor(eventName: string): void {
    // A lock with a scene of its own draws it over the one playing.
    if (eventName in DisplayRenderer.LOCK_SCENES) return;
    const playing = this.animationPlayer.getCurrentAnimation();
    if (playing === null || !Object.values(DisplayRenderer.LOCK_SCENES).includes(playing)) return;
    this.animationPlayer.stop();
    this.invalidateFrameCache();
  }

  /// <summary>
  /// Registers a listener for real-time hardware display state updates for the screen emulator.
  /// </summary>
  public onStateChanged(cb: (state: HardwareDisplayStateDTO) => void): () => void {
    this.stateChangeCallbacks.add(cb);
    return () => this.stateChangeCallbacks.delete(cb);
  }

  /**
   * Registers a listener for the icon of the screen on the bar, told only
   * when it changes: the tracker redraws every second, and a scene sends
   * the emulator every frame, neither of which moves the icon.
   */
  public onScreenIconChanged(cb: (icon: ScreenIconDTO | null) => void): () => void {
    this.screenIconCallbacks.add(cb);
    return () => this.screenIconCallbacks.delete(cb);
  }

  public getScreenIcon(): ScreenIconDTO | null {
    return this.screenIcon;
  }

  private setScreenIcon(icon: ScreenIconDTO | null): void {
    const current = this.screenIcon;
    if (icon === current || (icon && current && icon.pixels === current.pixels && icon.label === current.label && icon.animation === current.animation)) return;
    this.screenIcon = icon;
    for (const callback of this.screenIconCallbacks) {
      callback(icon);
    }
  }

  /** The icon standing for a full-panel scene, for the frame that hands the panel to it. */
  private sceneScreenIcon(scene: string): ScreenIconDTO | null {
    const entry = (SCENE_ICONS as Record<string, { icon: BitmapIconId; label: string } | undefined>)[scene];
    return entry ? { pixels: getBitmapById(entry.icon), label: entry.label } : null;
  }

  private _contextMode: UserMode = 'WORK';

  /// <summary>
  /// Sets active user context mode (WORK, LUNCH, AWAY) and updates persistent display layout.
  /// </summary>
  public setContextMode(mode: UserMode): void {
    this._contextMode = mode;
    if (mode === 'LUNCH') {
      this.renderLunchMode();
    } else if (mode === 'AWAY') {
      this.renderAwayMode();
    } else if (mode === 'WORK') {
      // A one-shot scene keeps the panel until its own timer ends. Every lock
      // release lands here -- the picker handing the display back right after
      // GO!, a banner ending during DONE! -- and stopping unconditionally cut
      // the scene off the moment it started.
      // Nor the scene of the lock holding the display: leaving Lunch gives it
      // back to a stand-up prompt set aside, whose meeting table starts in
      // the release, and the mode's own redraw then stopped it under the
      // prompt's lock -- the next frame put the table to rest and the prompt
      // was gone from the panel while it waited for an answer.
      const holder = this.priorityEngine?.getActiveLockEventName() ?? null;
      const holderScene = holder === null ? undefined : DisplayRenderer.LOCK_SCENES[holder];
      const holderScenePlays = holderScene !== undefined && this.animationPlayer.getCurrentAnimation() === holderScene;
      if (!this.isCelebrating && !holderScenePlays) this.animationPlayer.stop();
      this.renderActiveSession(this.lastSessionCache);
    }
  }

  /// <summary>
  /// Sets active visual color theme palette for front display text elements.
  /// </summary>
  public setColorTheme(themeId: ColorThemeId): void {
    this.colorTheme = themeId;
  }

  /// <summary>
  /// Sets whether the hardware display should fallback to its native clock when idle.
  /// </summary>
  public setShowIdleClockFallback(enabled: boolean): void {
    this.showIdleClockFallback = enabled;
  }

  /** When the panel last took a frame that differs from the one before: the answers' settle (P14b). */
  private screenChangedAt = 0;
  /** How many interruptions wait to be placed; none, until main says where to read it. */
  private toPlaceCount: () => number = () => 0;
  /** How many tasks run beside the main one; none, until main says where to read it. */
  private othersRunning: () => number = () => 0;
  /** The task that ran when the one-shot scene began: its next tick is no reason to end it. */
  private runningUnderScene: string | null = null;
  /** AGAIN=STOP in place of the time, for the session it was shown for, until it lapses. */
  private againHint: { sessionId: string; timer: ReturnType<typeof setTimeout> } | null = null;

  /**
   * Where the session screen reads how many interruptions wait to be placed
   * (`engine.getToPlaceSummary`). The screen is drawn again whenever the
   * engine notifies, which a placement or a stop does, so the count is read
   * at each draw rather than pushed.
   */
  public setToPlaceSource(count: () => number): void {
    this.toPlaceCount = count;
  }

  /**
   * Where the session screen reads how many tasks run beside the main one
   * (`engine.countOthersRunning`), for its "+1". Read at each draw, as the
   * count above: another task starting, pausing or ending notifies too.
   */
  public setOthersRunningSource(count: () => number): void {
    this.othersRunning = count;
  }

  /**
   * How long the panel has shown what it shows now. A press on a question or
   * a notification sooner than `BAR_ANSWER_SETTLE_MS` after a change was meant
   * for what was there before, and only settles.
   */
  public msSinceScreenChange(): number {
    return Date.now() - this.screenChangedAt;
  }

  /**
   * Row 1 says AGAIN=STOP instead of the time for `durationMs`: the bar's
   * second Pause stops (P14b). Shown before the press acts, so the frame the
   * pause or the interruption draws already carries it; the time comes back
   * by itself when it lapses.
   */
  public showAgainHint(sessionId: string, durationMs: number): void {
    this.clearAgainHint();
    const timer = setTimeout(() => {
      if (this.againHint?.timer !== timer) return;
      this.againHint = null;
      if (this.lastSessionCache?.sessionId === sessionId) this.renderActiveSession(this.lastSessionCache);
    }, durationMs);
    this.againHint = { sessionId, timer };
  }

  /** Drops the hint without a redraw: the press that answered it draws next. */
  public clearAgainHint(): void {
    if (!this.againHint) return;
    clearTimeout(this.againHint.timer);
    this.againHint = null;
  }

  private showsAgainHint(session: ActiveSessionDTO | null): boolean {
    return !!session && !!this.againHint && this.againHint.sessionId === session.sessionId;
  }

  /// <summary>
  /// Retrieves current display state snapshot.
  /// </summary>
  public getDisplayState(): HardwareDisplayStateDTO {
    return { ...this.lastState };
  }

  /**
   * Normalizes hex color string to 8-character #RRGGBBAA format per BUSY Bar OpenAPI spec.
   */
  public static normalizeHexColor(color: string): string {
    if (!color) return '#FFFFFFFF';
    let clean = color.trim().toUpperCase();
    if (!clean.startsWith('#')) {
      clean = '#' + clean;
    }
    if (clean.length === 7) {
      clean = clean + 'FF';
    }
    return clean;
  }

  /**
   * Converts a 2D pixel matrix into hardware-compliant horizontal rectangle strip elements.
   * Retained for backward-compatibility with tests and rear OLED element generation.
   */
  public static matrixToRectangleStrips(
    matrix: (string | null)[][],
    originX: number = 0,
    originY: number = 0,
    display: 'front' | 'back' = 'front',
    idPrefix: string = 'strip'
  ): Array<Record<string, unknown>> {
    const strips: Array<Record<string, unknown>> = [];
    if (!matrix || matrix.length === 0) return strips;

    for (let r = 0; r < matrix.length; r++) {
      const row = matrix[r];
      if (!row) continue;

      let c = 0;
      while (c < row.length) {
        const pixelColor = row[c];
        if (!pixelColor) {
          c++;
          continue;
        }

        const startC = c;
        const colorHex = DisplayRenderer.normalizeHexColor(pixelColor);

        while (c < row.length && row[c] && DisplayRenderer.normalizeHexColor(row[c]!) === colorHex) {
          c++;
        }

        const stripWidth = c - startC;
        strips.push({
          id: `${idPrefix}_r${r}_c${startC}`,
          type: 'rectangle',
          x: originX + startC,
          y: originY + r,
          width: stripWidth,
          height: 1,
          radius: 0,
          fill: 'solid',
          fill_colors: [colorHex],
          border_width: 0,
          align: 'top_left',
          display
        });
      }
    }

    return strips;
  }

  /**
   * Palette for the active colour theme.
   *
   * The switch previously handled 'neon_night' and 'default', neither of which
   * is a ColorThemeId. The two real themes it failed to name -- 'emerald' and
   * 'nordic_cyan' -- both fell through to the same branch, so selecting Nordic
   * Cyan rendered exactly like Emerald.
   *
   * The exhaustiveness check makes adding a theme to ColorThemeId a compile
   * error here rather than a silent fallthrough.
   */
  private getThemeColors(): { keyColor: string } {
    switch (this.colorTheme) {
      case 'cyberpunk':
        return { keyColor: '#EC4899FF' };
      case 'retro_arcade':
        return { keyColor: '#FBBF24FF' };
      case 'nordic_cyan':
        return { keyColor: '#88C0D0FF' };
      case 'emerald':
        return { keyColor: '#3B82F6FF' };
      default: {
        const unhandled: never = this.colorTheme;
        console.warn(`[DisplayRenderer] Unhandled colour theme: ${String(unhandled)}`);
        return { keyColor: '#3B82F6FF' };
      }
    }
  }

  /**
   * Formats elapsed time for the front display.
   *
   * Seconds are omitted while tracking. The front display is a rasterised PNG
   * uploaded in full on every change, so a ticking seconds digit meant a fresh
   * upload and draw every second for as long as a session ran -- around 28,800
   * requests a day doing nothing but advancing one character. At minute
   * resolution the frame is identical for 59 of every 60 ticks and the dedupe in
   * `transmitFrame` drops them.
   *
   * The paused screen does not keep seconds either, though for a different
   * reason: it shares the row with the paused controls, leaving 26 pixels
   * for the timer, and the 3x5 font fits six characters in that. `01:02:05`
   * rendered as `01:02:` -- a trailing colon and nothing after it. Rather than
   * drop the hours or shrink the controls, both screens read HH:MM.
   */
  private formatTime(totalSec: number, includeSeconds: boolean = true): string {
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const hh = hrs.toString().padStart(2, '0');
    const mm = mins.toString().padStart(2, '0');
    if (!includeSeconds) return `${hh}:${mm}`;
    return `${hh}:${mm}:${secs.toString().padStart(2, '0')}`;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Pixel Canvas Rendering Helpers
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Paints the standard icon + 2-row text layout onto the pixel canvas.
   * Icon occupies x=0..15 (16px wide), text occupies x=17..71 (55px wide).
   */
  private paintIconAndTwoRows(
    iconBitmap: (string | null)[][],
    row0Text: string,
    row1Text: string,
    row0Color: string,
    row1Color: string,
    animatedIcon?: BitmapIconId
  ): void {
    this.canvas.clear();
    this.frameIcon = animatedIcon ? ANIMATED_ICONS[animatedIcon] ?? null : null;
    this.frameScreenIcon = { pixels: iconBitmap, label: row0Text, ...(this.frameIcon ? { animation: this.frameIcon } : {}) };
    // Draw 16×16 icon, centered vertically in the 16px display height
    const layout = DISPLAY_CONSTANTS.LAYOUT_OFFSETS;
    this.canvas.drawBitmap(iconBitmap, 0, 0, layout.ICON_SIZE, layout.ICON_SIZE);
    // Row 0: main label (task key + elapsed, or status)
    this.canvas.drawTextClipped(row0Text, layout.TEXT_X, layout.ROW0_Y, row0Color, layout.TEXT_FIELD_WIDTH);
    // Row 1: secondary label (task title or status detail)
    this.canvas.drawSmallText(row1Text, layout.TEXT_X, layout.ROW1_Y, row1Color, layout.TEXT_FIELD_WIDTH);
  }

  /**
   * The paused screen's text: ❚❚, the task and its time on row 0, the menu's
   * group on row 1, the chosen one inside a 7px highlight bar.
   *
   * The two used to be stacked in a column on the right, which left the task
   * 26px: "KEY: title" came out as "SPR-..." and even the key alone did not
   * fit. Side by side they also follow the wheel, which turns left and right.
   */
  private paintPausedRows(taskText: string, timerText: string, color: string, toPlace: number, row1Width: number): void {
    const layout = DISPLAY_CONSTANTS.LAYOUT_OFFSETS;

    // ❚❚ and the key on row 0, cut by fitToWidth to what the mark leaves; the
    // time on row 1 in the timer's font, as while timing (P14b: the menu that
    // shared row 1 went with the bar's rethink).
    this.canvas.drawRect(layout.TEXT_X, layout.ROW0_Y, PAUSED_MARK.barWidth, PAUSED_MARK.height, color);
    this.canvas.drawRect(
      layout.TEXT_X + PAUSED_MARK.barWidth + PAUSED_MARK.gap, layout.ROW0_Y, PAUSED_MARK.barWidth, PAUSED_MARK.height, color
    );
    if (this.showsAgainHint(this.lastSessionCache)) {
      this.canvas.drawTextClipped(
        taskText, layout.TEXT_X + PAUSED_MARK_WIDTH, layout.ROW0_Y, color, layout.TEXT_FIELD_WIDTH - PAUSED_MARK_WIDTH
      );
      this.canvas.drawSmallText(BarWord.AGAIN_STOP, layout.TEXT_X, layout.ROW1_Y, color, row1Width);
      return;
    }
    if (toPlace > 0) {
      this.paintKeyAndTime(taskText, timerText, layout.TEXT_X + PAUSED_MARK_WIDTH, color);
      this.canvas.drawSmallText(barToPlaceLabel(toPlace), layout.TEXT_X, layout.ROW1_Y, WAITING_COLOR, row1Width);
      return;
    }
    this.canvas.drawTextClipped(
      taskText, layout.TEXT_X + PAUSED_MARK_WIDTH, layout.ROW0_Y, color, layout.TEXT_FIELD_WIDTH - PAUSED_MARK_WIDTH
    );
    this.canvas.drawTextClipped(timerText, layout.TEXT_X, layout.ROW1_Y, color, row1Width, TIMER_FONT);
  }

  /**
   * "+1" at the right end of row 1 when other tasks run, whatever that row
   * says, and answers the width left for it. The time is the wider for a
   * long session, so both are measured: 123:45 and +9 fit side by side.
   */
  private paintOthersRunning(): number {
    const layout = DISPLAY_CONSTANTS.LAYOUT_OFFSETS;
    const label = othersRunningLabel(this.othersRunning());
    if (!label) return layout.TEXT_FIELD_WIDTH;
    const width = measureText(label, ROW1_FONT);
    const left = layout.TEXT_FIELD_WIDTH - width;
    this.canvas.drawSmallText(label, layout.TEXT_X + left, layout.ROW1_Y, RUNNING_COLOR, width);
    return left - OTHERS_GAP_PX;
  }

  /**
   * Row 0 shared by the key and the time, when row 1 has something to say:
   * the time flush right and never cut, the key cut by `fitToWidth` to what
   * it leaves.
   */
  private paintKeyAndTime(keyText: string, timerText: string, fromX: number, color: string): void {
    const layout = DISPLAY_CONSTANTS.LAYOUT_OFFSETS;
    const timeWidth = measureText(timerText, ROW0_FONT);
    const right = layout.TEXT_X + layout.TEXT_FIELD_WIDTH;
    this.canvas.drawTextClipped(keyText, fromX, layout.ROW0_Y, color, right - fromX - timeWidth - ROW0_TIME_GAP_PX);
    this.canvas.drawTextClipped(timerText, right - timeWidth, layout.ROW0_Y, color, timeWidth);
  }

  /**
   * NOTHING TIMING (D4, P14e): drawn once when the "nothing timing" reminder
   * fires in working hours, and let go of at the answer, which hands the
   * display back to the firmware's clock. Since the 2.0 candidate a scene of
   * its own, like the stand-up's: NO TASK beside an empty office chair that
   * swivels and settles, on amber -- the words alone across the panel looked
   * unfinished beside Lunch and Away (the user, 2026-11-13). NOTHING TIMING
   * is 87 px in the scenes' face, so the scene says NO TASK. Pause opens the
   * picker on the computer; the wheel's click is not now.
   *
   * Never queued: a queued copy would replay after the answer. Main registers
   * it as a background state instead, so one refused under a screen above it
   * is drawn again when the display frees, for as long as it is asked.
   */
  public renderNothingTiming(): DisplayPayload {
    return this.requestRender(NOTHING_TIMING_EVENT, () => {
      this.canvas.clear();
      this.frameIcon = null;
      this.frameScreenIcon = this.sceneScreenIcon(FRONT_ANIMATIONS.NOTHING_TIMING);
      void this.animationPlayer.play(FRONT_ANIMATIONS.NOTHING_TIMING, { loop: true, onFrame: this.onAnimationFrame })
        .catch(err => console.error('[DisplayRenderer] animationPlayer.play failed:', err));
      this.ledMode = 'PULSE_ALERT';
      const led = `${WAITING_COLOR}FF`;
      const frontEls = this.canvasToEmulatorElements();
      void this.transmitFrame(led, frontEls)
        .catch(err => console.error('[DisplayRenderer] transmitFrame failed:', err));
      return { frontElements: frontEls, ledColorHex: led };
    }, { queueOnPreempt: false });
  }

  /**
   * Encodes the current canvas to PNG and transmits it via the asset pipeline.
   * Also dispatches the state update to emulator subscribers.
   */
  private async transmitFrame(
    ledColorHex: string,
    frontElementsForEmulator: Array<Record<string, unknown>>
  ): Promise<void> {
    const pngBuffer = encodeMatrixToPng(
      this.canvas.getPixels(),
      DISPLAY_CONSTANTS.FRONT_GRID_WIDTH,
      DISPLAY_CONSTANTS.FRONT_GRID_HEIGHT
    );

    // Every transmission is an asset upload plus a draw -- two HTTP requests --
    // and the tracker redraws once a second whether or not anything changed.
    // Comparing what we are about to send with what the device already has
    // costs one hash of a 72x16 PNG.
    const frameSignature = createHash('sha1')
      .update(pngBuffer)
      .update(ledColorHex)
      .update(this.ledMode)
      .digest('hex');

    // While the device is playing a `.anim` itself, the front matrix is not
    // ours to draw. `sendPixelFrame` puts down `px_matrix_img`, which
    // composites above `hardware_anim` and is opaque across the whole 72x16
    // panel -- so transmitting here blacks out the animation the player just
    // started. Every animated mode hits this: the branch clears the canvas,
    // starts the animation and then transmits the blank canvas.
    //
    // The rear elements and the emulator callbacks below still run, because
    // those are what feed the on-screen preview -- which is exactly why this
    // was invisible in development for so long.
    const frontOwnedByAnimation = this.animationPlayer.isHardwareAnimationActive();

    // Consumed here, whatever the frame, so the next screen starts without one.
    const animatedIcon = frontOwnedByAnimation ? null : this.frameIcon;
    this.frameIcon = null;
    const screenIcon = this.frameScreenIcon;
    this.frameScreenIcon = null;

    if (frontOwnedByAnimation) {
      // Forget the signature rather than record one that was never sent, so the
      // first frame after the animation stops always transmits.
      if (this.lastTransmittedSignature !== null) this.screenChangedAt = Date.now();
      this.lastTransmittedSignature = null;
    } else if (frameSignature !== this.lastTransmittedSignature) {
      this.screenChangedAt = Date.now();
      this.lastTransmittedSignature = frameSignature;
      this.frameBufferToggle = !this.frameBufferToggle;
      const dynamicFilename = `frame_${this.frameBufferToggle ? '0' : '1'}.png`;

      // Fire-and-forget hardware transmission (non-blocking for render callers)
      void this.sendFrameToDevice(pngBuffer, ledColorHex, dynamicFilename);
    }

    // After the frame, though the order does not matter on the device: with
    // `z_index` the icon composites above the frame whichever lands first.
    // Without a bar there is nothing to animate the icon on, and every attempt
    // would fail and write the icon off for the session -- including after the
    // bar is turned back on.
    this.iconAnimator.show(this._driver.isEnabled?.() === false ? null : animatedIcon);

    this.lastState = {
      frontElements: frontElementsForEmulator as unknown as DisplayElementDTO[],
      ledColorHex,
      ledMode: this.ledMode,
      colorTheme: this.colorTheme,
    };
    this.setScreenIcon(screenIcon);

    for (const callback of this.stateChangeCallbacks) {
      callback(this.lastState);
    }
  }

  /**
   * Sends one frame and forgets its signature when it did not land.
   *
   * The deduplication in `transmitFrame` assumes the device shows the last
   * frame recorded. When it does not, the next identical render has to go out
   * again, or the bar stays wrong until the picture happens to change -- which
   * for an `HH:MM` timer is up to a minute, and for a static screen is never.
   * This used to be a `.catch` on a call that reported failure by returning
   * `false`, so the reset below could not run for the one failure that
   * actually happens.
   *
   * A `409` keeps the signature on purpose. Another application holds the
   * display, and forgetting would re-upload the same frame on every render
   * for as long as it does; our last accepted frame is what the device shows
   * when it lets go.
   */
  private async sendFrameToDevice(pngBuffer: Buffer, ledColorHex: string, filename: string): Promise<void> {
    let outcome: FrameOutcome;
    try {
      outcome = await this._driver.sendPixelFrame(pngBuffer, ledColorHex, APP_NAME, filename);
    } catch (err) {
      console.error('[DisplayRenderer] sendPixelFrame failed:', err);
      this.lastTransmittedSignature = null;
      return;
    }
    if (outcome === 'superseded') {
      this.lastTransmittedSignature = null;
      return;
    }
    // A finished scene is still on the panel, under this frame. It goes only
    // now that the frame is known to have landed above it: removed any earlier,
    // the panel would be left empty, which closes the device's screen -- and
    // that, after an image and an animation shared it, is what hangs the bar.
    if (outcome === 'sent' && !this.animationPlayer.isHardwareAnimationActive()) {
      await this.animationPlayer.retireScene();
    }
  }

  /**
   * Converts the current PixelCanvas pixels into rectangle strip elements for the emulator.
   * This allows the HardwareDisplayEmulator to show exactly what will be sent to hardware.
   */
  private canvasToEmulatorElements(): Array<Record<string, unknown>> {
    return DisplayRenderer.matrixToRectangleStrips(this.canvas.getPixels(), 0, 0, 'front', 'px');
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Public Render Methods
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Clears the app's screen for the firmware's clock. Never throws.
   */
  private async handBackDisplay(): Promise<void> {
    try {
      const outcome = await this._driver.clearDisplay(APP_NAME);
      // Abandoned, the icon may still be playing: the screen that superseded
      // the clear puts it to rest when it says what it wants.
      if (outcome === 'cleared') this.iconAnimator.noteCleared();
    } catch (err) {
      // A bar that is unplugged or out of reach is not a fault: the driver
      // says `reconnected` when it answers again, and the current screen --
      // this clock, if it still is -- is redrawn then. It used to log as an
      // error with a full stack on every idle transition during an outage.
      if (err instanceof DeviceRequestError && (err.kind === 'disconnected' || err.kind === 'unreachable')) {
        console.warn(`[DisplayRenderer] Could not hand the display back (${describeError(err)}); redrawn when the bar answers again.`);
        return;
      }
      console.error('[DisplayRenderer] _driver.clearDisplay failed:', err);
    }
  }

  /**
   * Renders Idle View on Front Display.
   */
  public renderIdle(): DisplayPayload {
    return this.renderActiveSession(null);
  }

  /**
   * Renders LUNCH MUTE animation screen on Front Display with warm amber LED.
   */
  public renderLunchMode(): DisplayPayload {
    // A mode, not an alert: never queued for replay. Refused while Away, a
    // queued Lunch replayed the moment Away ended -- back in WORK, holding a
    // Lunch lock that outranked every notification. `setContextMode` draws
    // the mode whenever it is the mode.
    return this.requestRender('lunchModePriority', () => {
      const frontElements: Array<Record<string, unknown>> = [];
      this.canvas.clear();
      this.frameScreenIcon = this.sceneScreenIcon(FRONT_ANIMATIONS.LUNCH);
      void this.animationPlayer.play(FRONT_ANIMATIONS.LUNCH, { loop: true, onFrame: this.onAnimationFrame })
        .catch(err => console.error('[DisplayRenderer] animationPlayer.play failed:', err));

      this.ledMode = 'BREATHING';
      const payload: DisplayPayload = {
        frontElements,
        ledColorHex: '#F59E0BFF'
      };

      void this.transmitFrame('#F59E0BFF', frontElements)
        .catch(err => console.error('[DisplayRenderer] transmitFrame failed:', err));
      return payload;
    }, { queueOnPreempt: false });
  }

  /**
   * Renders AWAY / STEALTH animation screen on Front Display with dim purple LED.
   */
  public renderAwayMode(): DisplayPayload {
    // A mode, not an alert; see renderLunchMode.
    return this.requestRender('awayModePriority', () => {
      const frontElements: Array<Record<string, unknown>> = [];
      this.canvas.clear();
      this.frameScreenIcon = this.sceneScreenIcon(FRONT_ANIMATIONS.AWAY);
      void this.animationPlayer.play(FRONT_ANIMATIONS.AWAY, { loop: true, onFrame: this.onAnimationFrame })
        .catch(err => console.error('[DisplayRenderer] animationPlayer.play failed:', err));

      this.ledMode = 'SOLID';
      const payload: DisplayPayload = {
        frontElements,
        ledColorHex: '#A855F7FF'
      };

      void this.transmitFrame('#A855F7FF', frontElements)
        .catch(err => console.error('[DisplayRenderer] transmitFrame failed:', err));
      return payload;
    }, { queueOnPreempt: false });
  }

  /**
   * Renders Agile Ceremony Prompt on Front Display with Attention-Grabbing Pulsing LED & Scrolling Text.
   */
  public renderCeremonyPrompt(type: 'STANDUP' | 'LUNCH' | 'EOD', title: string): DisplayPayload {
    const priorityEvent = type === 'EOD' ? 'eodWrapUpPriority' : 'standupPromptPriority';
    return this.requestRender(priorityEvent, () => {
      const isEod = type === 'EOD';
      const isLunch = type === 'LUNCH';
      const iconId: BitmapIconId = isLunch ? 'burger' : 'clock';
      const accentColor = isEod ? '#A855F7' : isLunch ? '#F59E0B' : '#3B82F6';
      const label = isEod ? BarWord.END_MY_DAY : isLunch ? 'LUNCH TIME' : BarWord.STAND_UP;

      if (type === 'STANDUP') {
        this.canvas.clear();
        this.frameScreenIcon = this.sceneScreenIcon(FRONT_ANIMATIONS.MEETING);
        void this.animationPlayer.play(FRONT_ANIMATIONS.MEETING, { loop: true, onFrame: this.onAnimationFrame })
          .catch(err => console.error('[DisplayRenderer] animationPlayer.play failed:', err));
      } else {
        this.paintIconAndTwoRows(
          getBitmapById(iconId),
          label,
          title || 'Click to Start',
          accentColor,
          '#FFFFFF',
          iconId
        );
      }

      this.ledMode = 'PULSE_ALERT';
      const payload: DisplayPayload = {
        frontElements: this.canvasToEmulatorElements(),
        ledColorHex: `${accentColor}FF`
      };
      void this.transmitFrame(`${accentColor}FF`, payload.frontElements)
        .catch(err => console.error('[DisplayRenderer] transmitFrame failed:', err));
      return payload;
    });
  }

  /**
   * Asks, after lunch, whether to resume the task stopped for it, which has
   * since left the user's lists -- reassigned, closed or moved over the break.
   * It is not restarted without asking. OK resumes it and BACK leaves it, in
   * InputDecoder; the window asks the same question.
   */
  public renderResumePrompt(after: ResumePromptDTO['after'] = 'lunch', taskKey?: string, held = after === 'interruption'): DisplayPayload {
    // After an interruption, Lunch or Away the question is asked of any task
    // held, so it names the one it would bring back; the key comes first and
    // is cut, never the answer hint.
    const interruption = held;
    return this.requestRender(RESUME_PROMPT_EVENT, () => {
      this.paintIconAndTwoRows(
        // After Away, the cup of Away's scene: it showed lunch's burger.
        getBitmapById(interruption ? 'task_in_progress' : after === 'standup' ? 'clock' : after === 'away' ? 'coffee' : 'burger'),
        interruption ? taskKey || RESUME_AFTER_INTERRUPTION_TEXT.fallback : RESUME_PROMPT_TEXT.question,
        !interruption ? RESUME_PROMPT_TEXT.hint : after === 'interruption' ? RESUME_AFTER_INTERRUPTION_TEXT.hint : RESUME_AFTER_BREAK_HINT,
        CONFIRM_COLOR,
        CONFIRM_HINT_COLOR
      );
      this.ledMode = 'PULSE_ALERT';
      const payload: DisplayPayload = {
        frontElements: this.canvasToEmulatorElements(),
        ledColorHex: RESUME_PROMPT_LED
      };
      void this.transmitFrame(RESUME_PROMPT_LED, payload.frontElements)
        .catch(err => console.error('[DisplayRenderer] transmitFrame failed:', err));
      return payload;
    });
  }

  /**
   * Closes the day once the end-of-day wrap-up is done: SEE YOU!, a moon
   * rising and stars coming out, then the session as it then stands.
   *
   * This was the Day Complete screen: a checkmark and two rows, the same
   * checkmark the tracking, paused and idle screens once shared, and it read
   * as one more event rather than the end of the day. Still under the
   * wrap-up's display lock, so a higher-priority screen keeps precedence.
   */
  public renderEodCompleted(durationSeconds: number = EOD_COMPLETE_DISPLAY_SECONDS): DisplayPayload {
    return this.requestRender('eodWrapUpPriority', () =>
      this.playOneShotScene(
        FRONT_ANIMATIONS.EOD_COMPLETE, durationSeconds, '#6366F1FF', 'SOLID'
      )
    );
  }

  /**
   * Renders Active Task Tracker View on Front Display:
   *  - Left (x=0..15): the stopwatch, ticking while tracking
   *  - Row 0 (y=0): Task title (TASK-KEY: Title)
   *  - Row 1 (y=8): Task timer (HH:MM, in TIMER_FONT)
   *  - When PAUSED: text and LED turn amber (#F59E0B) and ❚❚ stands before
   *    the key; for a few seconds after the bar's Pause, row 1 says
   *    AGAIN=STOP instead of the time.
   *  - "+1", in green at the end of row 1, while another task runs.
   */
  public renderActiveSession(session: ActiveSessionDTO | null): DisplayPayload {
    this.lastSessionCache = session;

    // Not the next task taking over from the one stopped: it was drawn before
    // the scene, and its tick a second later cut LOGGED short.
    if (session && session.status === 'TRACKING' && this.isCelebrating && session.sessionId !== this.runningUnderScene) {
      this.isCelebrating = false;
      this.clearCelebrationTimer();
      // Another task starting ends the scene early; it ends on the holder's
      // screen like a scene that runs its course.
      const handedBack = this.handBackAfterScene();
      if (handedBack) return handedBack;
    }

    if (this.isCelebrating || this._contextMode === 'LUNCH' || this._contextMode === 'AWAY') {
      return {
        frontElements: this.lastState.frontElements as unknown as Array<Record<string, unknown>>,
        ledColorHex: this.lastState.ledColorHex
      };
    }

    if (!session && this.showIdleClockFallback) {
      // The idle clock is the user's mode, not a claim on the display: it
      // used to clear whatever held the display -- a banner, the picker --
      // the moment a session ended under it. The holder's release
      // hands back to the mode, which lands here again.
      const holder = this.priorityEngine?.getActiveLockEventName() ?? null;
      if (holder !== null && holder !== ACTIVE_TRACKER_EVENT) {
        return {
          frontElements: this.lastState.frontElements as unknown as Array<Record<string, unknown>>,
          ledColorHex: this.lastState.ledColorHex
        };
      }
      // The session's own lock goes with the session. Without handing back:
      // this branch is what handing back would render.
      if (holder === ACTIVE_TRACKER_EVENT) {
        this.priorityEngine?.releaseActiveLock(ACTIVE_TRACKER_EVENT, { handBack: false });
        // The release replays a queued alert or a screen set aside, if any;
        // that screen is up now, and clearing would wipe it.
        if (this.priorityEngine?.getActiveLockEventName()) {
          return {
            frontElements: this.lastState.frontElements as unknown as Array<Record<string, unknown>>,
            ledColorHex: this.lastState.ledColorHex
          };
        }
      }
      this.lastTransmittedSignature = null;
      // This screen replaces the last one without passing through
      // transmitFrame, the one place that tells the icon animator what is
      // wanted. Without saying so here it kept wanting the last icon: its
      // preview laid that icon over the emulator's empty panel, and was sent
      // back to the device to draw the icon again -- alone, on the panel this
      // release had just emptied, over the firmware's clock. The clear takes
      // the icon down with the screen; see leaveToClear.
      this.iconAnimator.leaveToClear();
      // Without a bar there is no display to hand back, and the clear would
      // only throw `disconnected` into the log on every idle transition.
      if (this._driver.isEnabled?.() !== false) void this.handBackDisplay();
      
      const payload: DisplayPayload = {
        frontElements: [],
        ledColorHex: '#00000000'
      };

      this.lastState = {
        frontElements: [],
        ledColorHex: '#00000000',
        ledMode: 'SOLID',
        colorTheme: this.colorTheme,
      };
      // The firmware's clock: no icon of ours.
      this.frameScreenIcon = null;
      this.setScreenIcon(null);

      for (const callback of this.stateChangeCallbacks) {
        callback(this.lastState);
      }

      // The clearDisplay() above is the whole of it. A draw used to follow it,
      // carrying no elements and led_notification_color '#00000000', on the
      // theory that this turned the LED off.
      //
      // It could not. The device schema declares `elements` required with
      // minItems: 1, so an empty array fails validation and the request was
      // rejected 400 on every idle transition -- the "display payload: device
      // returned 400" in the log.
      //
      // There was also nothing for it to do had it been accepted:
      // led_notification_color is documented as the colour to *blink* the
      // status LED, and "if not specified, the LED will not blink". There is no
      // off colour -- not asking for a blink is how the LED stays dark, and the
      // DELETE has already withdrawn this application's draw.
      return payload;
    }

    // The one screen that used to bypass the priority engine. Because it
    // redraws every second, it overwrote any notification banner within a
    // second of it appearing -- a 10-second alert was visible for one -- and the
    // "Active Session Tracker" row in the priority panel governed nothing.
    //
    // Not queued on preemption: a tracker frame held for the length of an alert
    // is stale by the time it would replay, and releasing the lock restores the
    // context mode, which redraws this anyway.
    return this.requestRender(
      ACTIVE_TRACKER_EVENT,
      () => {
      const colors = this.getThemeColors();
      const isPaused = session?.status === 'PAUSED';
      const isTracking = session?.status === 'TRACKING';
      const isStandup = session?.taskTitle?.toLowerCase().includes('standup');

      // An ad-hoc task's key is the fallback ticket every one of them shares
      // (MISC-1): it names nothing, and it took the row's width from the name
      // the user typed -- "MISC-1: Dail..." for the stand-up (real bar,
      // 2026-10-15). Read from the id too, as the engine does: a row started
      // again from a list carries `isAdHoc = false`.
      const adHoc = session && (session.isAdHoc || isAdHocTaskId(session.taskId));
      // The words of D5 (P14e): the stand-up by its bar word, and a task
      // given to someone else by its key and their first name.
      const handedTo = session && !adHoc && session.taskLeftBecause === 'reassigned' && session.taskOwnerName
        ? sanitizeAsciiText(session.taskOwnerName.trim().split(/\s+/)[0] ?? '').toUpperCase()
        : '';
      const titleText = !session
        ? 'Ready'
        : isStandup
          ? BarWord.STAND_UP
          : adHoc
          ? session.taskTitle || session.taskKey
          : handedTo
          ? `${session.taskKey} > ${handedTo}`
          : isPaused
          ? session.taskKey || session.taskTitle
          : `${session.taskKey}: ${session.taskTitle}`;
      const timerText = session ? this.formatTime(session.elapsedSeconds, false) : 'No task running';
      // Interruptions waiting to be placed, on a task's screen: row 1 says
      // so and the time moves beside the key (D5). Not on an interruption's
      // own screen, nor the stand-up's.
      const toPlace = session && !session.interruption && !isStandup ? this.toPlaceCount() : 0;

      const row0Color = isPaused ? '#F59E0B' : session ? colors.keyColor : '#888888';
      const row1Color = isPaused ? '#F59E0B' : session ? '#FFFFFF' : '#888888';
      // Remove edge glow during active tracking tasks by modifying ledMode if needed, but LED must remain green
      const ledColor = isPaused ? '#F59E0BFF' : session ? '#10B981FF' : '#2D3440FF';

      this.ledMode = session ? (isTracking ? 'SOLID' : 'BREATHING') : 'SOLID';

      this.canvas.clear();
      this.animationPlayer.stop();
      // One stopwatch in three states, where all three -- and Day Complete --
      // used to share the checkmark. The stand-up running has its own icon on
      // the same screen: it used to play the meeting scene, identical to the
      // prompt before it, so joining looked like nothing happening and the
      // user pressed START again -- pausing it (real bar, 2026-10-15).
      // An interruption has the bolt the window, the tray and the deck mark
      // it with (P14d), where it showed the task's stopwatch.
      const icon: BitmapIconId = session?.interruption
        ? 'interruption'
        : isStandup && isTracking ? 'meeting' : isPaused ? 'stopwatch_paused' : session ? 'stopwatch' : 'stopwatch_idle';
      this.canvas.drawBitmap(getBitmapById(icon), 0, 0, 16, 16);
      this.frameIcon = ANIMATED_ICONS[icon] ?? null;
      this.frameScreenIcon = { pixels: getBitmapById(icon), label: titleText, ...(this.frameIcon ? { animation: this.frameIcon } : {}) };

      const row1Width = session ? this.paintOthersRunning() : DISPLAY_CONSTANTS.LAYOUT_OFFSETS.TEXT_FIELD_WIDTH;
      if (isPaused) {
        this.paintPausedRows(titleText, timerText, row0Color, toPlace, row1Width);
      } else if (toPlace > 0 && !this.showsAgainHint(session)) {
        const layout = DISPLAY_CONSTANTS.LAYOUT_OFFSETS;
        // The key alone beside the time, as paused -- but an ad-hoc task by
        // its name, never the shared key, and a task given away as itself.
        const keyText = adHoc || handedTo ? titleText : session!.taskKey || titleText;
        this.paintKeyAndTime(keyText, timerText, layout.TEXT_X, row0Color);
        this.canvas.drawSmallText(barToPlaceLabel(toPlace), layout.TEXT_X, layout.ROW1_Y, WAITING_COLOR, row1Width);
      } else {
        const layout = DISPLAY_CONSTANTS.LAYOUT_OFFSETS;
        this.canvas.drawTextClipped(titleText, layout.TEXT_X, layout.ROW0_Y, row0Color, layout.TEXT_FIELD_WIDTH);
        if (session && this.showsAgainHint(session)) {
          // A Pause's AGAIN=STOP on a frame still drawn as running.
          this.canvas.drawSmallText(BarWord.AGAIN_STOP, layout.TEXT_X, layout.ROW1_Y, row1Color, row1Width);
        } else if (session) {
          // Large, because it is the one thing read from across the room.
          // Still HH:MM: the seconds are the stopwatch's hand, animated by the
          // device, so the frame changes once a minute rather than every
          // second (two HTTP requests and a flash write each).
          this.canvas.drawTextClipped(
            timerText, layout.TEXT_X, layout.ROW1_Y, row1Color, row1Width, TIMER_FONT
          );
        } else {
          this.canvas.drawSmallText(timerText, layout.TEXT_X, layout.ROW1_Y, row1Color, layout.TEXT_FIELD_WIDTH);
        }
      }

      const frontEls = this.canvasToEmulatorElements();

      const payload: DisplayPayload = {
        frontElements: frontEls,
        ledColorHex: ledColor
      };

      void this.transmitFrame(ledColor, frontEls)
        .catch(err => console.error('[DisplayRenderer] transmitFrame failed:', err));
      return payload;
        },
      { queueOnPreempt: false }
    );
  }

  /**
   * Renders the hardware task selector: pick a project, then a task.
   *
   * Laid out like every other screen -- icon, then two rows -- where it used
   * to be bare text with nothing saying which of the two steps it was, how
   * long the list was, or whether turning the wheel would find anything.
   *
   * - The icon names the step: a folder for projects, a checklist for tasks.
   * - Row 0 is the item; row 1 says what kind, or gives the task's key.
   * - Row 1 ends with the position, `3/12`, and a one-pixel scroll bar under
   *   the rows shows where that is in the list.
   *
   * Arrows either side of the number were tried first and do not fit: with
   * them, `SPR-1428` beside `12/12` needs 62px of a 55px field, and the key
   * would be cut -- the fault the paused screen had just been rid of. Without
   * them it takes 54.
   *
   * A task's card shows its status -- grey to do, amber in progress, green
   * done -- and a finished task's name is dimmed.
   *
   * @throws ArgumentException for a position outside its list.
   */
  public renderTaskSelection(
    stage: 'PROJECT' | 'TASK',
    itemName: string,
    options: TaskSelectionOptions = {}
  ): DisplayPayload {
    const { description, position, status } = options;
    if (position) {
      const { index, count } = position;
      if (!Number.isInteger(count) || count < 1) {
        throw new ArgumentException(`Selection count must be a positive integer, got ${count}.`, 'position');
      }
      if (!Number.isInteger(index) || index < 0 || index >= count) {
        throw new ArgumentException(`Selection index ${index} is outside a list of ${count}.`, 'position');
      }
    }

    return this.requestRender(BAR_MENU_EVENT, () => {
      const isProject = stage === 'PROJECT';
      const iconId: BitmapIconId = isProject ? 'folder' : TASK_STATUS_ICONS[status ?? 'todo'] ?? 'task';
      const label = isProject ? 'Project' : description || 'Task';
      const titleColor = !isProject && status === 'done' ? SELECTION_DONE_TITLE_COLOR : '#FFFFFF';

      this.paintIconAndTwoRows(getBitmapById(iconId), itemName, '', titleColor, SELECTION_LABEL_COLOR);
      const layout = DISPLAY_CONSTANTS.LAYOUT_OFFSETS;
      const labelWidth = position
        ? this.paintSelectionPosition(position) - layout.TEXT_X - SELECTION_LABEL_GAP_PX
        : layout.TEXT_FIELD_WIDTH;
      this.canvas.drawSmallText(label, layout.TEXT_X, layout.ROW1_Y, SELECTION_LABEL_COLOR, labelWidth);

      this.ledMode = 'SOLID';
      const frontEls = this.canvasToEmulatorElements();
      const payload: DisplayPayload = {
        frontElements: frontEls,
        ledColorHex: '#3B82F6FF'
      };

      void this.transmitFrame('#3B82F6FF', frontEls)
        .catch(err => console.error('[DisplayRenderer] transmitFrame failed:', err));
      return payload;
      // Never queued: every press redraws it, so a queued copy is stale by the
      // time it replays -- and one queued under Away replayed after the user
      // had closed it, holding the display for a picker the bar had left.
    }, { queueOnPreempt: false });
  }

  /**
   * One entry of the wheel's menu (P14c), laid out as the picker was: the
   * icon, row 0 the task or the verb, row 1 the verb and `2/5`, and the scroll
   * bar under the rows. A DONE or DISCARD asked about draws its question in
   * red instead, the entry's icon kept so the user sees what is asked.
   *
   * Under `BAR_MENU_EVENT`, never queued: every turn redraws it, so a queued
   * copy is stale by the time it replays. The decoder registers the menu as a
   * background screen instead, as the picker it replaces was.
   *
   * @throws ArgumentException for a position outside its list.
   */
  public renderBarMenu(screen: BarMenuScreen): DisplayPayload {
    const { index, count } = screen.position;
    if (!Number.isInteger(count) || count < 1) {
      throw new ArgumentException(`Menu count must be a positive integer, got ${count}.`, 'screen');
    }
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new ArgumentException(`Menu index ${index} is outside a list of ${count}.`, 'screen');
    }
    return this.requestRender(BAR_MENU_EVENT, () => {
      if (screen.confirm) {
        const text = MENU_CONFIRM_TEXT[screen.confirm];
        this.paintIconAndTwoRows(getBitmapById(screen.icon), text.question, text.hint, CONFIRM_COLOR, CONFIRM_HINT_COLOR);
      } else {
        this.paintIconAndTwoRows(getBitmapById(screen.icon), screen.label, '', '#FFFFFF', SELECTION_LABEL_COLOR);
        const layout = DISPLAY_CONSTANTS.LAYOUT_OFFSETS;
        const detailWidth = this.paintSelectionPosition(screen.position) - layout.TEXT_X - SELECTION_LABEL_GAP_PX;
        this.canvas.drawSmallText(screen.detail, layout.TEXT_X, layout.ROW1_Y, SELECTION_LABEL_COLOR, detailWidth);
      }
      this.ledMode = 'SOLID';
      const led = screen.confirm ? `${CONFIRM_COLOR}FF` : '#3B82F6FF';
      const frontEls = this.canvasToEmulatorElements();
      void this.transmitFrame(led, frontEls)
        .catch(err => console.error('[DisplayRenderer] transmitFrame failed:', err));
      return { frontElements: frontEls, ledColorHex: led };
    }, { queueOnPreempt: false });
  }

  /**
   * Draws `3/12` flush right on row 1, and a scroll bar under the rows.
   * Returns the x where the number starts.
   *
   * The bar is a one-pixel line under row 1: a thumb at the item's place in
   * the list, on a dark track. At the far left there is nothing before; at the
   * far right, nothing after. A single-item list gets no bar, since there is
   * nowhere to scroll.
   */
  private paintSelectionPosition({ index, count }: SelectionPosition): number {
    const layout = DISPLAY_CONSTANTS.LAYOUT_OFFSETS;
    const text = `${index + 1}/${count}`;
    const textWidth = measureText(text, ROW1_FONT);
    const textX = layout.TEXT_X + layout.TEXT_FIELD_WIDTH - textWidth;
    this.canvas.drawSmallText(text, textX, layout.ROW1_Y, SELECTION_POSITION_COLOR, textWidth);

    if (count > 1) {
      const track = layout.TEXT_FIELD_WIDTH;
      const thumb = Math.max(SELECTION_THUMB_MIN_PX, Math.round(track / count));
      const thumbX = layout.TEXT_X + Math.round((index * (track - thumb)) / (count - 1));
      this.canvas.drawRect(layout.TEXT_X, layout.PROGRESS_BAR_Y, track, 1, SELECTION_TRACK_COLOR);
      this.canvas.drawRect(thumbX, layout.PROGRESS_BAR_Y, thumb, 1, SELECTION_THUMB_COLOR);
    }
    return textX;
  }

  /**
   * Renders Notification Banner with icon on left and vertically centered header on right (y=5).
   * Message body text is excluded per user specification.
   *
   * The caller supplies `eventName` because only the caller knows which priority
   * class the matched source rule assigned. Deriving it here from a number was
   * the defect: no notification rule reaches 90, so a `HIGH_PRIORITY` alert
   * raised at 70 was re-raised as `messagingPriority` at 65 and refused by the
   * lock its own first request had just taken.
   *
   * Whether a notification outranks Lunch or Away is a separate question, and
   * one the priority panel answers. In the shipped ordering both break screens
   * sit above both notification classes, so a break is not interrupted -- that
   * is configuration working, and this method must not second-guess it.
   */
  public renderNotificationBanner(options: NotificationBannerOptions): DisplayPayload {
    const {
      appName,
      title,
      body,
      eventName = 'messagingPriority',
      iconId = 'slack',
      customIconData,
      timeoutMs = 10000,
      hideBody = false
    } = options;

    const isHighPriority = eventName === 'highNotificationPriority';

    // Composed outside the render callback because it is pure and cheap, and
    // because the callback only runs if the priority engine grants the lock.
    const text = composeNotificationBanner({
      appName,
      title,
      body,
      // A resolved app icon, or a brand bitmap, already says which application
      // this came from. The generic bell says nothing, so in that case the
      // text has to spend a row on the identity instead.
      iconIdentifiesApp: Boolean(customIconData) || iconId !== 'bell',
      hideBody
    });

    return this.requestRender(eventName, () => {
      const bitmapData = customIconData
        ? customIconData
        : AppIconBitmapProcessor.processAppIcon(iconId);

      const accentColor = isHighPriority ? '#EC4899' : '#8B5CF6';

      // The same two-row template every other screen uses. This was the only
      // screen drawing a single centred row, which left the lower row -- and
      // with it the message body -- permanently blank.
      // Only our own fallback bitmap can animate. A resolved icon is the
      // application's own mark, and stays as it is.
      this.paintIconAndTwoRows(
        bitmapData,
        text.row0,
        text.row1,
        accentColor,
        '#FFFFFF',
        customIconData ? undefined : iconId
      );

      const ledColorHex = `${accentColor}FF`;
      this.ledMode = isHighPriority ? 'FLASH_BURST' : 'PULSE_ALERT';
      const payload: DisplayPayload = {
        frontElements: this.canvasToEmulatorElements(),
        ledColorHex
      };
      void this.transmitFrame(ledColorHex, payload.frontElements)
        .catch(err => console.error('[DisplayRenderer] transmitFrame failed:', err));

      // Cleared here, inside the callback, and never at method entry: a request
      // the engine suppresses or queues never reaches this point, and cancelling
      // the *running* banner's release timer on its behalf would leave that
      // lock held until the user pressed BACK.
      this.clearBannerTimers();

      if (timeoutMs > 0 && this.priorityEngine) {
        const timer = setTimeout(() => {
          // Null the field before releasing, so a release that renders
          // something else does not then clear its successor's timer.
          this._bannerReleaseTimer = null;
          this.priorityEngine?.releaseActiveLock(eventName);
        }, timeoutMs);
        // A pending banner must not hold the process open at will-quit.
        timer.unref?.();
        this._bannerReleaseTimer = timer;
      }

      return payload;
    });
  }

  /**
   * Cancels a pending banner release.
   *
   * The timer used to be an untracked `setTimeout`. Two notifications of the
   * same class inside the timeout window meant the first banner's timer fired
   * partway through the second's, releasing a lock it no longer owned and
   * cutting the second banner short.
   */
  private clearBannerTimers(): void {
    if (this._bannerReleaseTimer) {
      clearTimeout(this._bannerReleaseTimer);
      this._bannerReleaseTimer = null;
    }
  }

  /**
   * Stops everything holding a timer, for shutdown.
   *
   * Electron does not await an async `will-quit`, so teardown has to be
   * synchronous; all three of these are.
   */
  public dispose(): void {
    this.clearBannerTimers();
    this.iconAnimator.dispose();
    this.clearCelebrationTimer();
    this.clearAgainHint();
    this.animationPlayer.stop();
  }

  /**
   * Celebrates a finished task, then returns to the session.
   *
   * Plays our task-done scene once, on the device, like Lunch and Away. This
   * used to be confetti drawn here and streamed at 10 fps -- an asset upload
   * and a draw for every frame, for four seconds. The device holds a one-shot's
   * last frame (measured on firmware 1.2.4), so `durationSeconds` can outlast
   * the scene and the bar rests on the finished badge rather than going blank.
   * If the device refuses the `.anim`, `AnimationPlayer` streams its frames.
   */
  public renderTaskCompletionConfetti(durationSeconds: number = TASK_DONE_DISPLAY_SECONDS): DisplayPayload {
    return this.playOneShotScene(
      FRONT_ANIMATIONS.TASK_DONE, durationSeconds, '#10B981FF', 'CONFETTI_EXPLOSION'
    );
  }

  /**
   * Acknowledges STOP, then returns to the session -- which is now none.
   *
   * Stopping used to go straight to the idle screen, which on the bar looked
   * the same as the stop not having worked, or as the display dropping out.
   * LOGGED says the time was kept and the task left open; amber, the paused
   * screen's colour, where finishing is green.
   */
  public renderTaskLogged(durationSeconds: number = TASK_LOGGED_DISPLAY_SECONDS): DisplayPayload {
    return this.playOneShotScene(FRONT_ANIMATIONS.TASK_LOGGED, durationSeconds, '#F59E0BFF', 'SOLID');
  }

  /**
   * Plays a full-panel scene once and holds the display for `durationSeconds`,
   * then renders the session as it then stands.
   *
   * A session update that arrives meanwhile is held rather than drawn over the
   * scene, except a task starting, which ends it (see `renderActiveSession`):
   * every scene now follows the end of a session, so a running one is a new
   * task -- or, with several timed at once, the one that ran beside it, which
   * waits for the scene's end. (GO!, the scene a start played, went with P14b's picker.)
   */
  private playOneShotScene(
    scene: string, durationSeconds: number, ledColorHex: string, ledMode: LedAnimationMode
  ): DisplayPayload {
    this.isCelebrating = true;
    this.runningUnderScene = this.lastSessionCache?.status === 'TRACKING' ? this.lastSessionCache.sessionId : null;
    this.clearCelebrationTimer();
    this.ledMode = ledMode;

    this.canvas.clear();
    this.frameScreenIcon = this.sceneScreenIcon(scene);
    void this.animationPlayer.play(scene, { loop: false, onFrame: this.onAnimationFrame })
      .catch(err => console.error('[DisplayRenderer] animationPlayer.play failed:', err));
    void this.transmitFrame(ledColorHex, [])
      .catch(err => console.error('[DisplayRenderer] transmitFrame failed:', err));

    this.celebrationTimeout = setTimeout(() => this.endCelebration(), durationSeconds * 1000);

    return {
      frontElements: this.lastState.frontElements as unknown as Array<Record<string, unknown>>,
      ledColorHex
    };
  }

  private endCelebration(): void {
    this.celebrationTimeout = null;
    if (!this.isCelebrating) return;
    this.isCelebrating = false;
    if (this.handBackAfterScene()) return;
    this.animationPlayer.stop();
    this.renderActiveSession(this.lastSessionCache);
  }

  /**
   * Draws again the last screen of a lock the engine is giving the display
   * back to, after what had preempted it ended. Answers false when no screen
   * was ever drawn under that lock, so the engine tries the next.
   */
  public resumeScreen(eventName: string): boolean {
    const render = this.grantedScreens.get(eventName);
    if (!render) return false;
    // During a scene the holder's screen is drawn when the scene ends.
    if (this.isCelebrating) return true;
    this.animationPlayer.stop();
    this.invalidateFrameCache();
    render();
    return true;
  }

  /**
   * Ends a one-shot scene on the screen of whoever holds the display, if
   * anyone but the tracker does. Its screen was drawn under the scene, or
   * before it, and is not on the panel: it is drawn again, past the frame
   * cache, which would call it already sent. Answers what it drew, or null
   * when the session is what comes next.
   */
  private handBackAfterScene(): DisplayPayload | null {
    const holder = this.priorityEngine?.getActiveLockEventName() ?? null;
    const render = holder === null || holder === ACTIVE_TRACKER_EVENT ? undefined : this.grantedScreens.get(holder);
    if (!render) return null;
    this.animationPlayer.stop();
    this.invalidateFrameCache();
    return render();
  }

  private clearCelebrationTimer(): void {
    if (this.celebrationTimeout) {
      clearTimeout(this.celebrationTimeout);
      this.celebrationTimeout = null;
    }
  }
}
