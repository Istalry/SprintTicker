import { DECK_SESSION_ACTIONS, DeckRequest } from '../../desktop-app/src/shared/deck-protocol';
import type { DeckAnswer } from './app-link';
import { KeyContext, LinkStatus, faceFor, hasLongPress, planPress, playsOnPress, playsOnQuestion, resolveKind, tickPeriodMs, ticksWithTheClock } from './faces';
import { KeyKind, Meaning, isAnswerKind } from './key-kinds';
import { renderFace } from './svg';

/**
 * How long a question stays asked -- DONE?, DISCARD? -- before the key
 * goes back to what it was. Long enough to read and press again, short
 * enough that a press much later is not taken as an answer.
 */
export const CONFIRM_WINDOW_MS = 4000;

/**
 * How long Session must be held to open the picker rather than pause.
 * Half a second: well past a tap, and short enough that holding is not a
 * wait. The picker opens as the time is reached, without waiting for the
 * key to come up, so the window appearing is the sign it was taken.
 */
export const LONG_PRESS_MS = 500;

/**
 * How long an answer key ignores presses after it changed meaning. The
 * stand-up's question arriving as a finger comes down on DONE would
 * otherwise join the stand-up: a press this soon after the change was
 * aimed at what the key showed before, so it only flashes the key.
 */
export const ANSWER_SETTLE_MS = 700;

/** The clock's step for a running session's key. */
export const TICK_MS = 1000;

/**
 * A one-shot: this many steps after its first frame, one every
 * {@link ONE_SHOT_FRAME_MS} -- six images in half a second, then the key
 * rests on the state. Ten a second is what Stream Deck Mobile was measured
 * keeping up with (about 13 delivered of 15 asked, 2026-10-22).
 */
export const ONE_SHOT_STEPS = 5;
export const ONE_SHOT_FRAME_MS = 100;

/** One key on a deck, as the SDK gives it: an id and what can be done to it. */
export interface KeyHandle {
  readonly id: string;
  setImage(svg: string): Promise<void>;
  showAlert(): Promise<void>;
}

/** What the controller needs of AppLink. */
export interface LinkLike {
  readonly status: LinkStatus;
  readonly message: KeyContext['message'];
  onChange(listener: () => void): () => void;
  request(request: Omit<DeckRequest, 'id'>): Promise<DeckAnswer | null>;
}

export interface DeckControllerOptions {
  now?: () => Date;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  /** Where a failure is told; the SDK's logger in the plugin. */
  log?: (message: string) => void;
}

interface Key {
  kind: KeyKind;
  handle: KeyHandle;
  armedUntil: number | null;
  disarm: unknown;
  /** Set while a key with a long press is down and not yet held long enough. */
  hold: unknown;
  /** The image last sent, so an unchanged face is not sent again. */
  drawn: string | null;
  /** Set while a one-shot plays: the state's redraws wait for its end. */
  playing: unknown;
  /** What the key stands for now -- itself, unless it is an answer key -- and since when. */
  meaning: Meaning;
  meaningSince: number;
}

/**
 * Every key the plugin has on a deck, and what they do. The actions hand it
 * their keys as they appear; it draws each from the app's state, and turns a
 * press into a request -- or into a question, for the ends that ask first.
 */
export class DeckController {
  private readonly _link: LinkLike;
  private readonly _keys = new Map<string, Key>();
  private readonly _now: () => Date;
  private readonly _setInterval: (fn: () => void, ms: number) => unknown;
  private readonly _clearInterval: (handle: unknown) => void;
  private readonly _setTimeout: (fn: () => void, ms: number) => unknown;
  private readonly _clearTimeout: (handle: unknown) => void;
  private readonly _log: (message: string) => void;
  private readonly _unsubscribe: () => void;
  private _ticker: unknown = null;
  private _tickerPeriod: number | null = null;
  private _lastTaskId: string | null = null;
  private _lastPrompt: string | null = null;
  /** When another task, open already, took the place of the one the keys showed. */
  private _tookOverAt = Number.NEGATIVE_INFINITY;

  constructor(link: LinkLike, options: DeckControllerOptions = {}) {
    if (!link) throw new Error('A deck controller needs a link to the app.');
    this._link = link;
    this._now = options.now ?? (() => new Date());
    this._setInterval = options.setInterval ?? ((fn, ms) => setInterval(fn, ms));
    this._clearInterval = options.clearInterval ?? (handle => clearInterval(handle as NodeJS.Timeout));
    this._setTimeout = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this._clearTimeout = options.clearTimeout ?? (handle => clearTimeout(handle as NodeJS.Timeout));
    this._log = options.log ?? (message => console.warn(message));
    this._unsubscribe = link.onChange(() => this.onAppChanged());
  }

  /** A key came into view: a page, a folder or a profile was shown. */
  public appear(kind: KeyKind, handle: KeyHandle): void {
    this._keys.set(handle.id, {
      kind, handle, armedUntil: null, disarm: null, hold: null, drawn: null, playing: null,
      // A key coming into view is read as it is: it changed for nobody.
      meaning: resolveKind(kind, this.linkContext()), meaningSince: Number.NEGATIVE_INFINITY
    });
    this.draw(handle.id);
    this.updateTicker();
  }

  /** A key left view; it is drawn afresh when it comes back. */
  public disappear(id: string): void {
    const key = this._keys.get(id);
    if (!key) return;
    this.clearArm(key);
    this.clearHold(key);
    this.stopPlaying(key);
    this._keys.delete(id);
    this.updateTicker();
  }

  /**
   * A key went down. Most keys act now; one with a long press waits to see
   * whether it is held ({@link LONG_PRESS_MS}) or let go first.
   */
  public async keyDown(id: string): Promise<void> {
    const key = this._keys.get(id);
    if (!key) return;
    if (!hasLongPress(key.kind)) {
      await this.act(key, false);
      return;
    }
    this.clearHold(key);
    key.hold = this._setTimeout(() => {
      key.hold = null;
      if (this._keys.get(id) !== key) return;
      this.act(key, true).catch(err => this._log(`[SprintTicker] A held press failed: ${String(err)}`));
    }, LONG_PRESS_MS);
  }

  /** A key came up: a short press, for a key that was waiting to know. */
  public async keyUp(id: string): Promise<void> {
    const key = this._keys.get(id);
    if (!key || key.hold === null) return;
    this.clearHold(key);
    await this.act(key, false);
  }

  public dispose(): void {
    this._unsubscribe();
    for (const key of this._keys.values()) {
      this.clearArm(key);
      this.clearHold(key);
      this.stopPlaying(key);
    }
    this._keys.clear();
    this.updateTicker();
  }

  /** Does what the key's face says. */
  private async act(key: Key, held: boolean): Promise<void> {
    const id = key.handle.id;
    if (isAnswerKind(key.kind) && this._now().getTime() - key.meaningSince < ANSWER_SETTLE_MS) {
      this._log(`[SprintTicker] ${key.kind} pressed as it became ${key.meaning}: ignored.`);
      await key.handle.showAlert();
      return;
    }
    const plan = planPress(key.kind, this.contextOf(key), held);
    if (plan.type === 'none') {
      await key.handle.showAlert();
      return;
    }
    if (plan.type === 'arm') {
      this.arm(key);
      return;
    }
    // The main task's end brings up the next one by itself: a press this soon
    // after was aimed at the one before, as with an answer key.
    const onSession = DECK_SESSION_ACTIONS.has(plan.action);
    if (onSession && this._now().getTime() - this._tookOverAt < ANSWER_SETTLE_MS) {
      this._log(`[SprintTicker] ${plan.action} pressed as another task took over: ignored.`);
      await key.handle.showAlert();
      return;
    }
    const sessionId = onSession ? this._link.message?.state.session?.sessionId : undefined;
    this.clearArm(key);
    if (playsOnPress(plan.action)) this.play(key);
    else this.draw(id);
    const answer = await this._link.request({
      action: plan.action,
      ...(plan.confirmed ? { confirmed: true } : {}),
      ...(plan.index !== undefined ? { index: plan.index } : {}),
      ...(sessionId ? { sessionId } : {})
    });
    if (answer?.type === 'result' && !answer.ok) {
      // The app asks where the plugin did not: an app answering a press
      // this plugin thought final. Asked here too, on the same key.
      if (answer.error === 'needs-confirmation' && this._keys.has(id)) {
        this.arm(key);
        return;
      }
      this._log(`[SprintTicker] ${plan.action} refused: ${answer.error} -- ${answer.message}`);
      await key.handle.showAlert();
    } else if (!answer) {
      this._log(`[SprintTicker] ${plan.action} got no answer from the app.`);
      await key.handle.showAlert();
    }
    // Done: the app pushes the state that follows, and that redraws the keys.
  }

  private onAppChanged(): void {
    // A question is about the session it was asked of: another task, or
    // none, takes it back.
    const session = this._link.message?.state.session ?? null;
    const taskId = session?.taskId ?? null;
    if (taskId !== this._lastTaskId) {
      // One with time on it was open already; one just started is meant.
      if (this._lastTaskId !== null && session && session.elapsedSeconds > 0) this._tookOverAt = this._now().getTime();
      for (const key of this._keys.values()) this.clearArm(key);
      this._lastTaskId = taskId;
    }
    // An answer key that means something else now: its question, if one was
    // armed, was about what it meant before, and a press just now was aimed
    // at that too (ANSWER_SETTLE_MS).
    const now = this._now().getTime();
    for (const key of this._keys.values()) {
      const meaning = resolveKind(key.kind, this.linkContext());
      if (meaning === key.meaning) continue;
      key.meaning = meaning;
      key.meaningSince = now;
      this.clearArm(key);
    }
    // A question arriving is the yes and no keys' event, and the answer keys'.
    const prompt = this._link.status === 'online' ? (this._link.message?.state.prompt ?? null) : null;
    if (prompt !== null && prompt !== this._lastPrompt) {
      for (const key of this._keys.values()) if (playsOnQuestion(key.kind)) this.play(key);
    }
    this._lastPrompt = prompt;
    for (const id of this._keys.keys()) this.draw(id);
    this.updateTicker();
  }

  private arm(key: Key): void {
    this.clearArm(key);
    // A question outranks a one-shot: Done's check may still be drawing
    // when the app answers that it must ask first.
    this.stopPlaying(key);
    key.armedUntil = this._now().getTime() + CONFIRM_WINDOW_MS;
    key.disarm = this._setTimeout(() => {
      key.disarm = null;
      key.armedUntil = null;
      if (this._keys.get(key.handle.id) === key) this.draw(key.handle.id);
    }, CONFIRM_WINDOW_MS);
    this.draw(key.handle.id);
  }

  private clearArm(key: Key): void {
    if (key.disarm !== null) this._clearTimeout(key.disarm);
    key.disarm = null;
    key.armedUntil = null;
  }

  private clearHold(key: Key): void {
    if (key.hold !== null) this._clearTimeout(key.hold);
    key.hold = null;
  }

  private linkContext(): Pick<KeyContext, 'link' | 'message'> {
    return { link: this._link.status, message: this._link.message };
  }

  private contextOf(key: Key): KeyContext {
    const now = this._now();
    return {
      link: this._link.status,
      message: this._link.message,
      now,
      armed: key.armedUntil !== null && now.getTime() < key.armedUntil
    };
  }

  private draw(id: string): void {
    const key = this._keys.get(id);
    if (!key || key.playing !== null) return;
    this.send(key, renderFace(faceFor(key.kind, this.contextOf(key))));
  }

  private send(key: Key, svg: string): void {
    if (svg === key.drawn) return;
    key.drawn = svg;
    key.handle.setImage(svg).catch(err => this._log(`[SprintTicker] Could not draw a key: ${String(err)}`));
  }

  /**
   * Plays the key's one-shot on the face it shows now, then lets it rest on
   * whatever the state has become meanwhile. Frames, not an animated image:
   * Stream Deck shows only the first frame of one (2026-10-22).
   */
  private play(key: Key): void {
    this.stopPlaying(key);
    const face = faceFor(key.kind, this.contextOf(key));
    let step = 0;
    const next = (): void => {
      if (this._keys.get(key.handle.id) !== key) return;
      if (step > ONE_SHOT_STEPS) {
        key.playing = null;
        this.draw(key.handle.id);
        return;
      }
      this.send(key, renderFace({ ...face, progress: step / ONE_SHOT_STEPS }));
      step++;
      key.playing = this._setTimeout(next, ONE_SHOT_FRAME_MS);
    };
    next();
  }

  private stopPlaying(key: Key): void {
    if (key.playing !== null) this._clearTimeout(key.playing);
    key.playing = null;
  }

  /**
   * Ticks while a key shows something that moves -- the session's time, the
   * bar's icon -- at the rate it moves; idles otherwise.
   */
  private updateTicker(): void {
    const shown = [...this._keys.values()].some(key => ticksWithTheClock(key.kind));
    const period = shown && this._link.status === 'online' ? tickPeriodMs(this._link.message, TICK_MS) : null;
    if (period === this._tickerPeriod) return;
    if (this._ticker !== null) this._clearInterval(this._ticker);
    this._ticker = null;
    this._tickerPeriod = period;
    if (period === null) return;
    this._ticker = this._setInterval(() => {
      for (const [id, key] of this._keys) if (ticksWithTheClock(key.kind)) this.draw(id);
    }, period);
  }
}
