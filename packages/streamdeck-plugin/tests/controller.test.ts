import { beforeEach, describe, expect, it } from 'vitest';
import type { DeckRequest, DeckStateMessage } from '../../desktop-app/src/shared/deck-protocol';
import type { DeckAnswer } from '../src/app-link';
import { ANSWER_SETTLE_MS, CONFIRM_WINDOW_MS, DeckController, KeyHandle, LONG_PRESS_MS, LinkLike, ONE_SHOT_FRAME_MS, ONE_SHOT_STEPS, TICK_MS } from '../src/controller';
import type { LinkStatus } from '../src/faces';
import { FakeClock } from './support/fake-clock';
import { session, stateMessage } from './support/states';

type Sent = Omit<DeckRequest, 'id'>;

class FakeLink implements LinkLike {
  public status: LinkStatus = 'online';
  public message: DeckStateMessage | null = stateMessage();
  public readonly requests: Sent[] = [];
  public answer: (request: Sent) => DeckAnswer | null = () => ({ type: 'result', id: 'k1', ok: true });
  public readonly listeners = new Set<() => void>();

  public onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public request(request: Sent): Promise<DeckAnswer | null> {
    this.requests.push(request);
    return Promise.resolve(this.answer(request));
  }

  public push(message: DeckStateMessage | null, status: LinkStatus = 'online'): void {
    this.message = message;
    this.status = status;
    for (const listener of this.listeners) listener();
  }
}

class FakeKey implements KeyHandle {
  public readonly images: string[] = [];
  public alerts = 0;
  public failDraws = false;
  constructor(public readonly id: string) {}

  public setImage(svg: string): Promise<void> {
    this.images.push(svg);
    return this.failDraws ? Promise.reject(new Error('socket closed')) : Promise.resolve();
  }

  public showAlert(): Promise<void> {
    this.alerts++;
    return Promise.resolve();
  }

  public get last(): string {
    return this.images.at(-1) ?? '';
  }
}

/** The texts a key image shows, in order. */
const textsOf = (svg: string): string[] => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]);

describe('DeckController', () => {
  let link: FakeLink;
  let clock: FakeClock;
  let logs: string[];
  let controller: DeckController;

  beforeEach(() => {
    link = new FakeLink();
    clock = new FakeClock();
    logs = [];
    controller = new DeckController(link, {
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      setInterval: clock.setInterval,
      clearInterval: clock.clearInterval,
      log: message => logs.push(message)
    });
  });

  const tracking = (overrides = {}) => stateMessage({ session: session(overrides) });
  /** A press and its release, at once: a tap. */
  const tap = async (id: string) => {
    await controller.keyDown(id);
    await controller.keyUp(id);
  };
  /** Lets the promise callbacks of a held press settle. */
  const settle = () => new Promise(resolve => setImmediate(resolve));

  it('Constructor_NoLink_Throws', () => {
    expect(() => new DeckController(null as unknown as LinkLike)).toThrow();
  });

  it('Appear_Offline_DrawsTheOfflineFace', () => {
    link.push(null, 'offline');
    const key = new FakeKey('a');
    controller.appear('session', key);
    expect(textsOf(key.last)).toEqual(['SESSION', 'offline']);
  });

  it('Press_Offline_AlertsAndSendsNothing', async () => {
    link.push(null, 'offline');
    const key = new FakeKey('a');
    controller.appear('not-done', key);
    await tap('a');
    expect(key.alerts).toBe(1);
    expect(link.requests).toEqual([]);
  });

  it('Press_SessionTracking_SendsPause', async () => {
    link.push(tracking());
    const key = new FakeKey('a');
    controller.appear('session', key);
    await tap('a');
    expect(link.requests).toEqual([{ action: 'pause' }]);
    expect(key.alerts).toBe(0);
  });

  it('Press_OnTheSession_NamesTheOneTheKeyShows', async () => {
    link.push(tracking({ sessionId: 's-1' }));
    controller.appear('not-done', new FakeKey('a'));
    controller.appear('interrupt', new FakeKey('b'));
    await tap('a');
    await tap('b');
    // Interrupt is about no task: it starts whatever runs.
    expect(link.requests).toEqual([{ action: 'stop', sessionId: 's-1' }, { action: 'interrupt' }]);
  });

  it('Press_AsTheNextTaskTakesOver_AlertsAndSendsNothing_ThenActs', async () => {
    link.push(tracking({ taskId: 'T-1', sessionId: 's-1' }));
    const stop = new FakeKey('a');
    const pause = new FakeKey('b');
    controller.appear('not-done', stop);
    controller.appear('session', pause);
    // T-1 was stopped, and T-2, which ran beside it, comes up under the finger.
    link.push(tracking({ taskId: 'T-2', sessionId: 's-2', elapsedSeconds: 900 }));
    clock.advance(ANSWER_SETTLE_MS - 1);
    await tap('a');
    await tap('b');
    expect(link.requests).toEqual([]);
    expect([stop.alerts, pause.alerts]).toEqual([1, 1]);

    clock.advance(1);
    await tap('b');
    expect(link.requests).toEqual([{ action: 'pause', sessionId: 's-2' }]);
  });

  it('Press_RightAfterATaskStarts_Acts', async () => {
    // Not a task that took over: whoever started it means it.
    link.push(tracking({ taskId: 'T-1' }));
    controller.appear('session', new FakeKey('a'));
    link.push(tracking({ taskId: 'T-2', elapsedSeconds: 0 }));
    await tap('a');
    expect(link.requests).toEqual([{ action: 'pause' }]);
  });

  it('Press_UnknownKey_DoesNothing', async () => {
    await tap('nobody');
    expect(link.requests).toEqual([]);
  });

  it('KeyDown_AKeyWithoutALongPress_ActsAtOnce', async () => {
    link.push(tracking());
    controller.appear('not-done', new FakeKey('a'));
    await controller.keyDown('a');
    expect(link.requests).toEqual([{ action: 'stop' }]);
    await controller.keyUp('a');
    expect(link.requests).toHaveLength(1);
  });

  it('KeyUp_WithoutAKeyDown_DoesNothing', async () => {
    link.push(tracking());
    controller.appear('session', new FakeKey('a'));
    await controller.keyUp('a');
    expect(link.requests).toEqual([]);
  });

  it('Hold_SessionPastTheThreshold_OpensThePickerWhileATaskRuns', async () => {
    link.push(tracking());
    const key = new FakeKey('a');
    controller.appear('session', key);
    await controller.keyDown('a');
    clock.advance(LONG_PRESS_MS);
    await settle();
    // At the threshold, before the key comes up: the window is the sign.
    expect(link.requests).toEqual([{ action: 'open-picker' }]);
    await controller.keyUp('a');
    expect(link.requests).toHaveLength(1);
    expect(key.alerts).toBe(0);
  });

  it('Hold_SessionLetGoBeforeTheThreshold_Pauses', async () => {
    link.push(tracking());
    controller.appear('session', new FakeKey('a'));
    await controller.keyDown('a');
    clock.advance(LONG_PRESS_MS - 1);
    await controller.keyUp('a');
    clock.advance(LONG_PRESS_MS);
    await settle();
    expect(link.requests).toEqual([{ action: 'pause' }]);
  });

  it('Hold_SessionNothingRunning_OpensThePickerEitherWay', async () => {
    controller.appear('session', new FakeKey('a'));
    await tap('a');
    await controller.keyDown('a');
    clock.advance(LONG_PRESS_MS);
    await settle();
    expect(link.requests).toEqual([{ action: 'open-picker' }, { action: 'open-picker' }]);
  });

  it('Hold_SessionOffline_Alerts', async () => {
    link.push(null, 'offline');
    const key = new FakeKey('a');
    controller.appear('session', key);
    await controller.keyDown('a');
    clock.advance(LONG_PRESS_MS);
    await settle();
    expect(key.alerts).toBe(1);
    expect(link.requests).toEqual([]);
  });

  it('Hold_KeyLeavesWhileDown_NothingHappens', async () => {
    link.push(tracking({ status: 'paused' }));
    controller.appear('session', new FakeKey('a'));
    await controller.keyDown('a');
    controller.disappear('a');
    expect(clock.pending).toBe(0);
    await controller.keyUp('a');
    expect(link.requests).toEqual([]);
  });

  it('Hold_TheHeldPressFails_IsLogged', async () => {
    link.push(null, 'offline');
    const key = new FakeKey('a');
    key.showAlert = () => Promise.reject(new Error('socket closed'));
    controller.appear('session', key);
    await controller.keyDown('a');
    clock.advance(LONG_PRESS_MS);
    await settle();
    expect(logs.join('\n')).toContain('A held press failed');
  });

  it('Press_DiscardTwiceInTheWindow_SendsAConfirmedDiscard', async () => {
    link.push(tracking());
    const key = new FakeKey('a');
    controller.appear('discard', key);
    await tap('a');
    expect(link.requests).toEqual([]);
    expect(textsOf(key.last)).toEqual(['DISCARD?', 'press again']);

    clock.advance(CONFIRM_WINDOW_MS - 1);
    await tap('a');
    expect(link.requests).toEqual([{ action: 'discard', confirmed: true }]);
    expect(textsOf(key.last)).toEqual(['DISCARD', 'press twice']);
  });

  it('Press_DiscardAfterTheWindow_AsksAgain', async () => {
    link.push(tracking());
    const key = new FakeKey('a');
    controller.appear('discard', key);
    await tap('a');
    clock.advance(CONFIRM_WINDOW_MS);
    expect(textsOf(key.last)).toEqual(['DISCARD', 'press twice']);
    await tap('a');
    expect(link.requests).toEqual([]);
    expect(textsOf(key.last)).toEqual(['DISCARD?', 'press again']);
  });

  it('Arm_AnotherTaskStarts_TheQuestionIsWithdrawn', async () => {
    link.push(tracking());
    const key = new FakeKey('a');
    controller.appear('discard', key);
    await tap('a');
    link.push(tracking({ taskId: 'T-2', taskKey: 'SPR-2' }));
    expect(textsOf(key.last)).toEqual(['DISCARD', 'press twice']);
    // The next press asks about the new task rather than throwing it away.
    await tap('a');
    expect(link.requests).toEqual([]);
  });

  it('Arm_SameTaskTicks_TheQuestionStands', async () => {
    link.push(tracking());
    const key = new FakeKey('a');
    controller.appear('discard', key);
    await tap('a');
    link.push(tracking({ elapsedSeconds: 700 }));
    await tap('a');
    expect(link.requests).toEqual([{ action: 'discard', confirmed: true }]);
  });

  it('Press_DoneOnce_AsksAndSendsNothing', async () => {
    // Two presses always (S29), even for the user's own task.
    link.push(tracking());
    const key = new FakeKey('a');
    controller.appear('done', key);
    await tap('a');
    expect(link.requests).toEqual([]);
    expect(textsOf(key.last)).toEqual(['DONE?', 'press again']);

    await tap('a');
    expect(link.requests).toEqual([{ action: 'finish', confirmed: true }]);
  });

  it('Press_AppAsksForConfirmation_TheKeyAsks', async () => {
    // A press the plugin thought final, which the app answers with a question.
    link.push(tracking());
    link.answer = () => ({ type: 'result', id: 'k1', ok: false, error: 'needs-confirmation', message: 'Confirm.' });
    const key = new FakeKey('a');
    controller.appear('discard', key);
    await tap('a');
    await tap('a');
    expect(link.requests).toEqual([{ action: 'discard', confirmed: true }]);
    expect(textsOf(key.last)).toEqual(['DISCARD?', 'press again']);
    expect(key.alerts).toBe(0);
  });

  describe('the answer keys', () => {
    const asked = () => stateMessage({ session: session(), prompt: 'standup' });

    it('Press_AnswerAWithNothingAsked_FinishesTheTaskOnTheSecondPress', async () => {
      link.push(tracking());
      controller.appear('answer-a', new FakeKey('a'));
      await tap('a');
      expect(link.requests).toEqual([]);
      await tap('a');
      expect(link.requests).toEqual([{ action: 'finish', confirmed: true }]);
    });

    it('Press_AnswerADuringAnInterruption_GoesBackInOnePress', async () => {
      link.push(stateMessage({ session: session({ interruption: { name: null, backToKey: 'MG-12' } }) }));
      const key = new FakeKey('a');
      controller.appear('answer-a', key);
      expect(textsOf(key.last)).toEqual(['BACK', 'MG-12']);
      await tap('a');
      expect(link.requests).toEqual([{ action: 'back' }]);
    });

    it('Press_AnswerAJustAsAQuestionArrives_OnlyFlashes', async () => {
      // The finger came down for DONE; joining the stand-up is not what it meant.
      link.push(tracking());
      const key = new FakeKey('a');
      controller.appear('answer-a', key);
      link.push(asked());
      clock.advance(ANSWER_SETTLE_MS - 1);
      await tap('a');
      expect(link.requests).toEqual([]);
      expect(key.alerts).toBe(1);
      expect(logs.join('\n')).toContain('ignored');
    });

    it('Press_AnswerAOnceSettled_AnswersTheQuestion', async () => {
      link.push(tracking());
      controller.appear('answer-a', new FakeKey('a'));
      link.push(asked());
      clock.advance(ANSWER_SETTLE_MS);
      await tap('a');
      expect(link.requests).toEqual([{ action: 'prompt-yes' }]);
    });

    it('Press_AnswerKeyThatWasAlreadyShowing_ActsAtOnce', async () => {
      // A key that appears changed for nobody: a page shown and pressed.
      link.push(asked());
      controller.appear('answer-b', new FakeKey('b'));
      await tap('b');
      expect(link.requests).toEqual([{ action: 'prompt-no' }]);
    });

    it('Press_AnswerCWhileAQuestionIsAsked_BlankAndOnlyFlashes', async () => {
      // A question has nothing to throw away: C goes blank (S29).
      link.push(tracking());
      const key = new FakeKey('c');
      controller.appear('answer-c', key);
      link.push(asked());
      clock.advance(ANSWER_SETTLE_MS);
      await tap('c');
      expect(key.alerts).toBe(1);
      expect(link.requests).toEqual([]);
      expect(textsOf(key.last)).toEqual(['']);
    });

    it('Arm_TheKeyChangesMeaning_TheQuestionIsWithdrawn', async () => {
      // DONE? armed on A, then the stand-up asks and leaves: A is DONE
      // again, and one press must not finish the task.
      link.push(tracking());
      const key = new FakeKey('a');
      controller.appear('answer-a', key);
      await tap('a');
      expect(textsOf(key.last)).toEqual(['DONE?', 'press again']);
      link.push(asked());
      link.push(tracking());
      clock.advance(ANSWER_SETTLE_MS);
      await tap('a');
      expect(link.requests).toEqual([]);
      expect(textsOf(key.last)).toEqual(['DONE?', 'press again']);
    });
  });

  it('Press_InterruptDuringAnInterruption_SendsAnother', async () => {
    link.push(stateMessage({ session: session({ interruption: { name: null, backToKey: null } }), toPlace: 3 }));
    const key = new FakeKey('i');
    controller.appear('interrupt', key);
    expect(textsOf(key.last)).toEqual(['ANOTHER', '3 to place']);
    await tap('i');
    expect(link.requests).toEqual([{ action: 'another' }]);
  });

  it('Press_Recent2_StartsTheSecondRecentTask', async () => {
    const recent = [
      { taskId: 'T-5', taskKey: 'MG-15', taskTitle: 'One' },
      { taskId: 'T-8', taskKey: 'SR-8', taskTitle: 'Two' }
    ];
    link.push(stateMessage({ recent }));
    const key = new FakeKey('r');
    controller.appear('recent-2', key);
    expect(textsOf(key.last)).toEqual(['SR-8', 'START']);
    await tap('r');
    expect(link.requests).toEqual([{ action: 'start-recent', index: 2 }]);
  });

  it('Press_Previous_StartsIt', async () => {
    link.push(stateMessage({ session: session(), previousTask: { taskId: 'T-3', taskKey: 'PF-31', taskTitle: 'Before' } }));
    const key = new FakeKey('p');
    controller.appear('previous', key);
    expect(textsOf(key.last)).toEqual(['PREV', 'PF-31']);
    await tap('p');
    expect(link.requests).toEqual([{ action: 'previous' }]);
  });

  it('Press_Interrupt_SendsItAndPlays', async () => {
    link.push(tracking());
    const key = new FakeKey('i');
    controller.appear('interrupt', key);
    const before = key.images.length;
    await tap('i');
    expect(link.requests).toEqual([{ action: 'interrupt' }]);
    clock.advance(ONE_SHOT_FRAME_MS * (ONE_SHOT_STEPS + 1));
    expect(key.images.length).toBeGreaterThan(before + 1);
  });

  it('Press_Refused_AlertsAndLogsWhy', async () => {
    link.push(tracking());
    link.answer = () => ({ type: 'result', id: 'k1', ok: false, error: 'failed', message: 'The database is locked.' });
    const key = new FakeKey('a');
    controller.appear('not-done', key);
    await tap('a');
    expect(key.alerts).toBe(1);
    expect(logs.join('\n')).toContain('stop refused: failed -- The database is locked.');
  });

  it('Press_NoAnswer_AlertsAndLogs', async () => {
    link.push(tracking());
    link.answer = () => null;
    const key = new FakeKey('a');
    controller.appear('session', key);
    await tap('a');
    expect(key.alerts).toBe(1);
    expect(logs.join('\n')).toContain('pause got no answer');
  });

  it('Draw_StateUnchanged_SendsNoImage', () => {
    const key = new FakeKey('a');
    controller.appear('yes', key);
    link.push(stateMessage());
    link.push(stateMessage());
    expect(key.images).toHaveLength(1);
    link.push(stateMessage({ prompt: 'standup' }));
    expect(key.images).toHaveLength(2);
  });

  it('Draw_ImageRefused_IsLogged', async () => {
    const key = new FakeKey('a');
    key.failDraws = true;
    controller.appear('yes', key);
    await Promise.resolve();
    await Promise.resolve();
    expect(logs.join('\n')).toContain('Could not draw a key');
  });

  it('Ticker_SessionTracking_RedrawsTheTimeEachSecond', () => {
    link.push(tracking());
    const key = new FakeKey('a');
    controller.appear('session', key);
    expect(textsOf(key.last)).toEqual(['SPR-1', '10:00']);
    clock.advance(TICK_MS);
    expect(textsOf(key.last)).toEqual(['SPR-1', '10:01']);
    clock.advance(TICK_MS * 59);
    expect(textsOf(key.last)).toEqual(['SPR-1', '11:00']);
  });

  it('Ticker_SessionPaused_Idles', () => {
    link.push(tracking({ status: 'paused' }));
    controller.appear('session', new FakeKey('a'));
    expect(clock.pending).toBe(0);
  });

  it('Ticker_NoKeyShowsTheTime_Idles', () => {
    link.push(tracking());
    controller.appear('discard', new FakeKey('a'));
    expect(clock.pending).toBe(0);
  });

  it('Ticker_SessionKeyLeaves_Stops', () => {
    link.push(tracking());
    controller.appear('session', new FakeKey('a'));
    expect(clock.pending).toBe(1);
    controller.disappear('a');
    expect(clock.pending).toBe(0);
  });

  it('Ticker_SessionEnds_Stops', () => {
    link.push(tracking());
    controller.appear('session', new FakeKey('a'));
    link.push(stateMessage());
    expect(clock.pending).toBe(0);
  });

  it('Disappear_ArmedKey_DropsItsQuestion', async () => {
    link.push(tracking());
    controller.appear('discard', new FakeKey('a'));
    await tap('a');
    expect(clock.pending).toBe(1);
    controller.disappear('a');
    expect(clock.pending).toBe(0);
    controller.disappear('a');
  });

  it('Dispose_StopsListeningAndTicking', () => {
    link.push(tracking());
    const key = new FakeKey('a');
    controller.appear('session', key);
    controller.dispose();
    expect(link.listeners.size).toBe(0);
    expect(clock.pending).toBe(0);
    link.push(stateMessage({ prompt: 'standup' }));
    expect(key.images).toHaveLength(1);
  });
  describe('one-shots', () => {
    const PLAY_MS = ONE_SHOT_FRAME_MS * (ONE_SHOT_STEPS + 1);

    it('Press_Done_PlaysItsFramesThenRestsOnTheStateThatFollowed', async () => {
      link.push(tracking());
      const key = new FakeKey('a');
      controller.appear('done', key);
      await tap('a');
      await tap('a');
      expect(link.requests).toEqual([{ action: 'finish', confirmed: true }]);
      const first = key.images.length;

      // The session ends while the check draws: the frames are not cut.
      link.push(stateMessage());
      clock.advance(ONE_SHOT_FRAME_MS * ONE_SHOT_STEPS);
      expect(key.images.length - first).toBe(ONE_SHOT_STEPS);
      expect(textsOf(key.last)).toEqual(['DONE', 'press twice']);
      expect(key.last).toContain('stroke="#22C55E"');

      clock.advance(ONE_SHOT_FRAME_MS);
      // At rest on what the state is now: nothing to finish, grey.
      expect(key.last).not.toContain('#22C55E');
      expect(clock.pending).toBe(0);
    });

    it.each(['not-done', 'discard'] as const)('Press_%s_PlaysAOneShot', async kind => {
      link.push(tracking());
      const key = new FakeKey('a');
      controller.appear(kind, key);
      await tap('a');
      if (kind === 'discard') await tap('a');
      const before = key.images.length;
      clock.advance(PLAY_MS);
      expect(key.images.length).toBeGreaterThan(before);
      expect(clock.pending).toBe(0);
    });

    it('Press_Pause_PlaysNothing', async () => {
      link.push(stateMessage({ session: session({ status: 'paused' }) }));
      const key = new FakeKey('a');
      controller.appear('session', key);
      await tap('a');
      expect(link.requests).toEqual([{ action: 'resume' }]);
      expect(clock.pending).toBe(0);
    });

    it('Question_Arrives_YesAndNoPlayOnceThenRest', () => {
      const yes = new FakeKey('y');
      const no = new FakeKey('n');
      const done = new FakeKey('d');
      controller.appear('yes', yes);
      controller.appear('no', no);
      controller.appear('done', done);
      link.push(tracking());
      const drawnDone = done.images.length;

      link.push(stateMessage({ session: session(), prompt: 'standup' }));
      clock.advance(PLAY_MS);
      for (const key of [yes, no]) {
        expect(key.images.length).toBeGreaterThanOrEqual(ONE_SHOT_STEPS + 1);
        expect(textsOf(key.last)[1]).toBe('stand-up');
      }
      expect(done.images.length).toBe(drawnDone);

      // The same question pushed again is not a new one.
      const drawnYes = yes.images.length;
      link.push(stateMessage({ session: session({ elapsedSeconds: 700 }), prompt: 'standup' }));
      expect(clock.pending).toBe(0);
      expect(yes.images.length).toBe(drawnYes);
    });

    it('Question_AppGoneAndBack_PlaysAgain', () => {
      const yes = new FakeKey('y');
      controller.appear('yes', yes);
      link.push(stateMessage({ prompt: 'wrap-up' }));
      clock.advance(PLAY_MS);
      link.push(null, 'offline');
      const drawn = yes.images.length;
      link.push(stateMessage({ prompt: 'wrap-up' }));
      clock.advance(PLAY_MS);
      expect(yes.images.length - drawn).toBeGreaterThan(1);
    });

    it('Disappear_WhilePlaying_StopsItsFrames', async () => {
      link.push(tracking());
      const key = new FakeKey('a');
      controller.appear('not-done', key);
      await tap('a');
      controller.disappear('a');
      const drawn = key.images.length;
      clock.advance(PLAY_MS);
      expect(key.images.length).toBe(drawn);
      expect(clock.pending).toBe(0);
    });
  });
  describe("the bar's icon in motion", () => {
    const motion = { fps: 10, poses: [[['#111111']], [['#222222']]], sequence: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1] };
    const moving = (status: 'tracking' | 'paused' = 'tracking') =>
      stateMessage({ session: session({ status }), icon: { pixels: [['#000001']], label: 'SPR-1', motion } });

    it('Ticker_IconMoves_RedrawsAtItsRateButSendsOnlyWhatChanged', () => {
      link.push(moving());
      const key = new FakeKey('a');
      controller.appear('session', key);
      const first = key.images.length;
      clock.advance(1000);
      // Ten ticks in the second; the pose changed twice and the time once.
      expect(key.images.length - first).toBeGreaterThanOrEqual(2);
      expect(key.images.length - first).toBeLessThanOrEqual(3);
      // Never the same image twice in a row: a tick that changes nothing sends nothing.
      expect(key.images.every((image, i) => i === 0 || image !== key.images[i - 1])).toBe(true);
    });

    it('Ticker_PausedWithAMovingIcon_KeepsTicking', () => {
      link.push(moving('paused'));
      controller.appear('session', new FakeKey('a'));
      expect(clock.pending).toBe(1);
    });

    it('Ticker_IconStopsMoving_BackToOnceASecond', () => {
      link.push(moving());
      const key = new FakeKey('a');
      controller.appear('session', key);
      link.push(tracking());
      const drawn = key.images.length;
      clock.advance(999);
      expect(key.images.length).toBe(drawn);
      clock.advance(1);
      expect(key.images.length).toBe(drawn + 1);
      expect(clock.pending).toBe(1);
    });

    it('Ticker_AppGone_Stops', () => {
      link.push(moving());
      controller.appear('session', new FakeKey('a'));
      link.push(null, 'offline');
      expect(clock.pending).toBe(0);
    });
  });
});
