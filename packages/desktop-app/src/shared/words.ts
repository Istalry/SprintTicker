import { DECK_WORDS, othersRunningLabel } from './deck-protocol';
import { DISPLAY_CONSTANTS } from './render-constants';
import type { InterruptionSource } from './interruption';

/**
 * The words of the 2026-11 redesign: one meaning per word, one word per
 * action, on every surface (the glossary of
 * `Documentation/design-history/Redesign-2026-11-screens.html`).
 *
 * A view, the tray, the bar and the deck read their words here and never
 * spell one themselves. Copies drifted before: the bar's paused menu says
 * DROP and FINISH where the window says Discard and Done, and the deck's B
 * key says NOT DONE where the screens say STOP. Words of the same action
 * that differ between surfaces read as two different actions.
 *
 * Pure data and pure functions, safe on both sides of the context bridge.
 */

/** The verbs, as the window and the tray write them. */
export const Verb = {
  /** Start a task when nothing runs. */
  START: 'Start',
  /** Change what the timer runs; the task before stops and stays open. */
  SWITCH: 'Switch',
  /** Go back to the task before the one running. */
  PREVIOUS: 'Previous',
  /** Hold the timer on the same entry. */
  PAUSE: 'Pause',
  /** Go on after a pause, Lunch or Away -- never after an interruption, which is Back. */
  RESUME: 'Resume',
  /** End the timer; the task stays open. On a task, Stop is "not done". */
  STOP: 'Stop',
  /** Stop, and move the task to its project's done state at the provider. */
  DONE: 'Done',
  /** Stop, and keep and send nothing. */
  DISCARD: 'Discard',
  /** Time something apart from the task, which waits as it was. */
  INTERRUPT: 'Interrupt',
  /** End the interruption running and start the next one. */
  ANOTHER: 'Another',
  /** End the interruption and return to the task it interrupted. */
  BACK: 'Back',
  /** Put an interruption's time on a task. */
  PLACE: 'Place',
  /** Put an entry already on a task onto another task. */
  MOVE: 'Move',
  /** Leave an interruption to place later. */
  LATER: 'Later',
  /** Answer no to a question; nothing changes. */
  NOT_NOW: 'Not now',
  /** Take back the last action while its sends are held (P5). */
  UNDO: 'Undo'
} as const;

/**
 * The end of the day, one name on every surface (P15a3, REVIEW-2026-11
 * C9/W11): the header's button, the prompt, Settings and the bar said End
 * my day, End-of-Day Wrap-Up, End of day and EOD WRAP-UP.
 */
export const END_MY_DAY = 'End my day';

/**
 * Whose tasks a list shows (W26): the picker said "Unassigned" and
 * "Teammates'", Tasks "unassigned" and "teammates'".
 */
export const WhoseWord = {
  MINE: 'Mine',
  UNASSIGNED: 'Unassigned',
  TEAMMATES: 'Teammates’'
} as const;

/**
 * Several tasks timed at once (2026-12-30). *Alongside* is a start that
 * stops nothing; the *main task* is the one the bar, the deck and the
 * shortcuts act on.
 */
export const START_ALONGSIDE = 'Start alongside';
export const ALONGSIDE = 'Alongside';
export const ALONGSIDE_STARTED = 'started alongside';
export const MAIN_TASK = 'Main task';
export const MAKE_MAIN = 'Make main';

/** A button's task was stopped in another window, on the bar or the deck, before the click. */
export function alreadyStopped(taskKey: string): string {
  return `${taskKey} was already stopped. No other task changed.`;
}

/**
 * Which tasks an interruption pauses (the mockup approved on 2026-12-30).
 * *Waiting* is a task held by the interruption, which its Stop brings back;
 * *Paused* is one the user paused, which it does not.
 */
export const WaitWord = {
  QUESTION: 'Which tasks should wait?',
  NONE: 'None, run alongside',
  ALL: 'All of them',
  WAITING: 'Waiting',
  KEEP_RUNNING: 'Keep running',
  YOUR_TASKS: 'Your tasks'
} as const;

/** The third answer: one task waits, the others run on. */
export function onlyThisWaits(name: string, isMain: boolean): string {
  return `Only ${name}${isMain ? ' (main)' : ''}`;
}

/** "2 tasks wait", or what it means that none does. */
export function howManyWait(waiting: number): string {
  if (waiting === 0) return 'runs alongside';
  return waiting === 1 ? '1 task waits' : `${waiting} tasks wait`;
}

/** What Stop does to an interruption, as its button's tooltip. `backTo` is the task it goes back to, if any. */
export function stopInterruptionMeans(backTo: string | null): string {
  return backTo
    ? `End the interruption and go back to ${backTo}; place it on a task afterwards`
    : 'End the interruption; place it on a task afterwards';
}

/** What Interrupt does to the tasks running, as its button's tooltip. */
export function interruptMeans(several: boolean): string {
  return `Start a timer now; ${several ? 'every running task waits' : 'the task waits'} paused, and you place the time afterwards`;
}

export const WORK_TIME = 'work time';

/**
 * A day's or a week's two figures, once tasks ran together: the work time
 * counts each hour once, the time on tasks is every task's own. Null when
 * they are the same to the minute, and one figure says it all.
 */
export function twoTotals(workSeconds: number, taskSeconds: number, format: (seconds: number) => string): { work: string; onTasks: string; note: string } | null {
  // From the minutes shown, so the difference is what the reader subtracts.
  const minutes = Math.floor(taskSeconds / 60) - Math.floor(workSeconds / 60);
  if (minutes < 1) return null;
  return {
    work: format(workSeconds),
    onTasks: format(taskSeconds),
    note: `The difference is ${format(minutes * 60)}: tasks that ran at the same time count once in the work time.`
  };
}

/** Union of the verb strings above. */
export type VerbValue = (typeof Verb)[keyof typeof Verb];

/** What the timer and an entry are doing, as the window writes it. */
export const StateWord = {
  /** Nothing runs and nothing is asked. */
  NOTHING_TIMING: 'Nothing timing',
  RUNNING: 'Running',
  PAUSED: 'Paused',
  /** An interruption whose time is not on a task yet. Never sent. */
  TO_PLACE: 'To place',
  /** Saved here. */
  LOGGED: 'Logged',
  /** Will be sent when the provider answers, or once an overlap is fixed. */
  WAITING: 'Waiting to send',
  /** The provider has it. */
  SENT: 'Sent'
} as const;

/** Union of the state strings above. */
export type StateWordValue = (typeof StateWord)[keyof typeof StateWord];

/**
 * Where an interruption was started, as its row says it (S5): "from the
 * Stream Deck". So a list read at 18:00 still says which one it was. An
 * interruption of the model before has no source to tell.
 */
export const INTERRUPTION_SOURCE_WORDS: Record<InterruptionSource, string | null> = {
  window: 'from the window',
  mini: 'from the mini timer',
  tray: 'from the tray',
  bar: 'from the bar',
  deck: 'from the Stream Deck',
  shortcut: 'from the shortcut',
  notification: 'from a notification',
  legacy: null
};

/**
 * What keeping an interruption without placing it is called (2026-11-12):
 * it stays in History as its own entry and is never sent. "Keep off Jira"
 * read as a deletion, and with no provider -- "Keep off This computer" --
 * as nothing at all.
 */
export const KEEP_AS_OWN_ENTRY = 'Keep as its own entry';

/**
 * What {@link KEEP_AS_OWN_ENTRY} does, said under or beside it. `local` when
 * no provider receives time, where there is nothing to not send.
 */
export function keepAsOwnEntryMeaning(providerName: string, local: boolean): string {
  const name = providerName.trim();
  if (local || !name) return 'Its time stays in your history as its own entry.';
  return `Its time stays in your history as its own entry, never sent to ${name}.`;
}

/**
 * What the interruptions to place are, said once under their list wherever
 * it is (Today, End my day, History). `local` when no provider receives time.
 */
export function toPlaceHint(providerName: string, local: boolean): string {
  const name = providerName.trim();
  if (local || !name) {
    return `Name each and ${Verb.PLACE.toLowerCase()} it on a task, or ${KEEP_AS_OWN_ENTRY.toLowerCase()} in your history. Tick some to ${Verb.PLACE.toLowerCase()} them together.`;
  }
  return `${name} gets this time once it is on a task. ${KEEP_AS_OWN_ENTRY} keeps it in your history, never sent. Tick some to ${Verb.PLACE.toLowerCase()} them together.`;
}

/**
 * "Keep off Jira": keep an entry the provider refused on this computer only
 * (P11c). The provider's own name, from `providerDisplayName`, never a
 * generic one. Interruptions say {@link KEEP_AS_OWN_ENTRY} instead.
 */
export function keepOffLabel(providerName: string): string {
  const name = providerName.trim();
  return name ? `Keep off ${name}` : 'Keep off the provider';
}

/**
 * What the Undo bar says was done, naming the task by its key: "Stopped
 * MG-12 · 1h 05m". `kind` is `UndoKind`, plus `done` for a stop that marked
 * the task done. Main writes it, so the window and the mini timer agree.
 */
export function undoLabel(
  kind: 'stop' | 'done' | 'discard' | 'correct' | 'move' | 'delete' | 'place' | 'end-day' | 'add' | 'split' | 'keep-off',
  taskKey: string,
  duration?: string
): string {
  const withTime = (text: string) => (duration ? `${text} · ${duration}` : text);
  switch (kind) {
    case 'stop':
      return withTime(`Stopped ${taskKey}`);
    case 'done':
      return withTime(`${Verb.DONE} ${taskKey}`);
    case 'discard':
      return withTime(`Discarded ${taskKey}`);
    case 'correct':
      return withTime(`Corrected ${taskKey}`);
    case 'move':
      return withTime(`Moved to ${taskKey}`);
    case 'delete':
      return withTime(`Deleted ${taskKey}`);
    case 'place':
      return withTime(`Placed on ${taskKey}`);
    case 'add':
      return withTime(`Added to ${taskKey}`);
    case 'split':
      return withTime(`Split ${taskKey}`);
    case 'keep-off':
      return withTime(`Kept ${taskKey} here`);
    case 'end-day':
      return 'Day ended';
  }
}

/**
 * What the Undo bar says beside its button while the window runs, by what
 * the action comes to: "Sent in 7 s" only when something will be.
 */
export function undoCountdown(outcome: 'sent' | 'kept' | 'to-place' | 'nothing', seconds: number): string {
  switch (outcome) {
    case 'sent':
      return `Sent in ${seconds}s`;
    case 'kept':
      return `Kept here · ${seconds}s to undo`;
    case 'to-place':
      return `Waits to place · ${seconds}s to undo`;
    case 'nothing':
      return `Nothing kept or sent · ${seconds}s to undo`;
  }
}

/** "3 to place", for the window, the tray and the mini timer. */
export function toPlaceLabel(count: number): string {
  return `${wholeCount(count)} to place`;
}

/**
 * Which row of the bar a word is drawn in, and how wide its field is. The
 * width test (`words.test.ts`) measures every word against its field in that
 * row's font, so a word that stops fitting fails there and not on the bar.
 */
export interface BarWordField {
  readonly row: 0 | 1;
  readonly widthPx: number;
}

/** Row 0 beside the 16 px icon: the panel less the icon and its gutter. */
export const BAR_FIELD_BESIDE_ICON: BarWordField = { row: 0, widthPx: DISPLAY_CONSTANTS.LAYOUT_OFFSETS.TEXT_FIELD_WIDTH };
/** Row 0 across the whole panel, with no icon. */
export const BAR_FIELD_FULL_WIDTH: BarWordField = { row: 0, widthPx: DISPLAY_CONSTANTS.FRONT_GRID_WIDTH };

/**
 * The bar's words. Printable ASCII only (CLAUDE.md §4), capitals, and each
 * fits {@link BAR_FIELD_BESIDE_ICON} unless {@link BAR_WORD_FIELDS} says
 * otherwise. The shorter forms of D5 (REDESIGN-PLAN §2) are chosen here:
 * "3 TO PLACE", not "3 TO PLACE IN APP"; NOTHING TIMING without the icon.
 */
export const BarWord = {
  START: 'START',
  SWITCH: 'SWITCH',
  PREVIOUS: 'PREV',
  PAUSE: 'PAUSE',
  RESUME: 'RESUME',
  STOP: 'STOP',
  DONE: 'DONE',
  DISCARD: 'DISCARD',
  INTERRUPT: 'INTERRUPT',
  ANOTHER: 'ANOTHER',
  BACK: 'BACK',
  LATER: 'LATER',
  NOT_NOW: 'NOT NOW',
  NOTHING_TIMING: 'NOTHING TIMING',
  STAND_UP: 'STAND-UP',
  END_MY_DAY: 'END MY DAY',
  NOT_YOURS: 'NOT YOURS',
  DONE_ANYWAY: 'DONE ANYWAY',
  // Pause says yes everywhere and the wheel's click no on a question (P14b),
  // so the hints name only what a second Pause does; the OK= words went with
  // the click's old meaning.
  AGAIN_STOP: 'AGAIN=STOP',
  AGAIN_YES: 'AGAIN=YES',
  // The wheel's menu (P14c).
  RECENT: 'RECENT'
} as const;

/** Union of the bar's word strings. */
export type BarWordValue = (typeof BarWord)[keyof typeof BarWord];

/** The words whose field is not {@link BAR_FIELD_BESIDE_ICON}. */
export const BAR_WORD_FIELDS: Partial<Record<keyof typeof BarWord, BarWordField>> = {
  // 63 px in row 0: it does not fit beside the icon, so it is drawn alone (D5).
  NOTHING_TIMING: BAR_FIELD_FULL_WIDTH
};

/** The field a bar word is measured against. */
export function barWordField(word: keyof typeof BarWord): BarWordField {
  return BAR_WORD_FIELDS[word] ?? BAR_FIELD_BESIDE_ICON;
}

/** Largest count the bar writes; more reads as this many and a plus. */
export const BAR_MAX_COUNT = 99;

/** "3 TO PLACE" on the bar; "99+ TO PLACE" beyond {@link BAR_MAX_COUNT}. */
export function barToPlaceLabel(count: number): string {
  const n = wholeCount(count);
  return n > BAR_MAX_COUNT ? `${BAR_MAX_COUNT}+ TO PLACE` : `${n} TO PLACE`;
}

/** The deck's words; they live in `deck-protocol.ts`, the one file the plugin may import. */
export { DECK_WORDS, othersRunningLabel };

function wholeCount(count: number): number {
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}
