/**
 * URL hash that makes the renderer mount the mini timer instead of the app.
 *
 * Shared because main loads the window with it and the renderer reads it; two
 * literals would drift, and the symptom would be the whole dashboard squeezed
 * into the mini timer's small always-on-top window (`MINI_WINDOW_SIZE`).
 */
export const MINI_WINDOW_HASH = 'mini';

/**
 * The mini timer's heights, in CSS pixels. The renderer asks main for the
 * height its rows need, and main holds the request to the same bounds.
 */
export const MINI_MAIN_ROW_PX = 56;
/** Another open task. */
export const MINI_TASK_ROW_PX = 40;
/** "Which tasks should wait?", under the main row: an answer is a target to hit mid-call. */
export const MINI_QUESTION_ROW_PX = 44;
/** "Show 2 more", Undo, or a word about a task already stopped. */
export const MINI_FOOT_ROW_PX = 28;
/** An icon button: a 16 px icon with 6 px around it. */
export const MINI_ICON_PX = 28;
/** The room after a row's last button. */
export const MINI_ROW_END_PX = 8;
/** The other tasks scroll past this: eight of them. */
export const MINI_LIST_MAX_PX = 8 * MINI_TASK_ROW_PX;
/** The most the window is ever asked for: every kind of foot at once. */
export const MINI_WINDOW_MAX_PX = MINI_MAIN_ROW_PX + MINI_QUESTION_ROW_PX + MINI_LIST_MAX_PX + 3 * MINI_FOOT_ROW_PX;

/** The height of the mini timer with `tasks` rows under the main one, and `feet` lines under those; `asking`, with the question between. */
export function miniWindowHeight(tasks: number, feet: number, asking = false): number {
  return MINI_MAIN_ROW_PX + (asking ? MINI_QUESTION_ROW_PX : 0) + Math.min(tasks * MINI_TASK_ROW_PX, MINI_LIST_MAX_PX) + feet * MINI_FOOT_ROW_PX;
}
