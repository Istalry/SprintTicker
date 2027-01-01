/**
 * Enumeration of all IPC channel names used for communication
 * between Electron Main and Renderer processes.
 */
export enum IPCChannel {
  // Session & Timer Controls
  GET_CURRENT_SESSION = 'session:get-current',
  START_TASK = 'session:start-task',
  START_OWN_WORK = 'session:start-own-work',
  /** Every open task, the main one first: several can be timed at once. */
  GET_OPEN_SESSIONS = 'session:get-open',
  ON_OPEN_SESSIONS_UPDATED = 'session:on-open-updated',
  /** Pauses, resumes, ends or makes main the one open task named; answers false when it is no longer open. */
  ACT_ON_SESSION = 'session:act',
  /** Starts a task, or work of the user's own, while the open ones go on. */
  START_ALONGSIDE = 'session:start-alongside',
  MOVE_SESSION = 'session:move-to',
  /** Interrupt: a timer at once on a new ad-hoc task, the task it stops asked about at its end. */
  /** Kept as an alias of `interruption:start` for one release (P6). */
  START_INTERRUPTION = 'session:start-interruption',
  /** Interrupt (P6): `{ source?, startedAtUtc? }`; during an interruption it is Another. */
  INTERRUPTION_START = 'interruption:start',
  INTERRUPTION_ANOTHER = 'interruption:another',
  /** Back to the held task: `addGapMinutes?` counts the gap after a Stop as work. */
  INTERRUPTION_BACK = 'interruption:back',
  INTERRUPTION_STOP = 'interruption:stop',
  /** `taskId`, `takeAlong`: end it, stop the held task, start `taskId`. */
  INTERRUPTION_SWITCH = 'interruption:switch',
  /** The running one, or one waiting (`id`): ten seconds to undo. */
  INTERRUPTION_DISCARD = 'interruption:discard',
  INTERRUPTION_RENAME = 'interruption:rename',
  /** The running one began earlier: an ISO time ("started 5 min ago", S9). */
  INTERRUPTION_MOVE_START = 'interruption:move-start',
  /** The task the running one's time goes to when it ends, or null for Later (S9). */
  INTERRUPTION_CHOOSE_TASK = 'interruption:choose-task',
  /** "Which tasks should wait?": the ones to keep running; none for "All of them". */
  INTERRUPTION_WHICH_WAIT = 'interruption:which-wait',
  /** One task, during an interruption: it waits for it, or runs on beside it. */
  INTERRUPTION_TASK_WAITS = 'interruption:task-waits',
  INTERRUPTION_PLACE = 'interruption:place',
  INTERRUPTION_PLACE_MANY = 'interruption:place-many',
  INTERRUPTION_KEEP_OFF = 'interruption:keep-off',
  INTERRUPTION_GET_TO_PLACE = 'interruption:get-to-place',
  ON_INTERRUPTIONS_UPDATED = 'interruption:on-updated',
  /** Names the open ad-hoc session, and its task. */
  RENAME_SESSION = 'session:rename',
  /** Assigns the open ad-hoc session to a task, in place. */
  ASSIGN_SESSION = 'session:assign',
  PAUSE_SESSION = 'session:pause',
  RESUME_SESSION = 'session:resume',
  COMPLETE_SESSION = 'session:complete',
  DISCARD_SESSION = 'session:discard',
  GET_SESSION_DAYS = 'session:get-days',
  GET_FORGOTTEN_REVIEW = 'session:get-forgotten-review',
  // The first run (S1-S3, P11a)
  GET_FIRST_RUN = 'first-run:should-show',
  FINISH_FIRST_RUN = 'first-run:finish',
  TEST_PROVIDER_CONNECTION = 'first-run:test-connection',
  DETECT_DESK = 'first-run:detect-desk',
  INSTALL_DECK_PLUGIN = 'first-run:install-deck-plugin',
  OPEN_TOKEN_PAGE = 'first-run:open-token-page',
  // S31's states (P11b)
  GET_SYNC_HEALTH = 'sync:get-health',
  ON_SYNC_HEALTH = 'sync:on-health',
  GET_NOTICES = 'notices:get',
  DISMISS_NOTICE = 'notices:dismiss',
  // The window opened on something from outside it (P12)
  ON_OPEN_ROUTE = 'window:on-open-route',
  // One entry refused (P11c)
  GET_REFUSED_WORKLOGS = 'worklogs:get-refused',
  KEEP_WORKLOG_OFF = 'worklogs:keep-off',
  RESOLVE_FORGOTTEN_SESSION = 'session:resolve-forgotten',
  ON_FORGOTTEN_SESSION_REVIEW = 'session:on-forgotten-review',
  ON_SESSION_UPDATED = 'session:on-updated',
  /** The last action Undo can take back, or null (P5). */
  GET_UNDO = 'undo:get',
  /** Takes it back; false when its window ended or something was sent. */
  RUN_UNDO = 'undo:run',
  ON_UNDO_CHANGED = 'undo:on-changed',
  /** A flow setting (`shared/flow-settings.ts`), read through its reader. */
  GET_FLOW_SETTING = 'flow-settings:get',
  /** Stores one, made whole and valid by the same reader; answers what was stored. */
  SAVE_FLOW_SETTING = 'flow-settings:save',
  /** The task to switch back to (`shared/previous-task.ts`), or null. */
  GET_PREVIOUS_TASK = 'session:get-previous',

  // Task Provider & Task Query
  GET_PROVIDERS = 'provider:get-all',
  GET_PROVIDER_CAPABILITIES = 'provider:get-capabilities',
  SET_ACTIVE_PROVIDER = 'provider:set-active',
  GET_PROJECTS = 'provider:get-projects',
  GET_TASKS = 'provider:get-tasks',
  /** Everything the task picker lists, in one read (P7): `PickerDataDTO`. */
  GET_PICKER_DATA = 'tasks:get-picker',
  /** `(key)`: one task by the key the user typed, kept and answered; null when the provider has none. */
  FETCH_TASK_BY_KEY = 'tasks:fetch-by-key',
  CREATE_AD_HOC_TASK = 'provider:create-adhoc',
  // `provider:reconcile` was declared here and on the preload bridge with no
  // handler in main, so calling it rejected -- the F-18 updater-stub shape, an
  // API surface that throws when used. The providers keep their
  // `reconcileRemoteState` methods; re-declare the channel the day a UI needs
  // a server-side day total, together with the handler.
  FETCH_OP_STATUSES = 'provider:fetch-op-statuses',

  // Projects & Tasks Management
  CREATE_PROJECT = 'projects:create',
  RENAME_PROJECT = 'projects:rename',
  DELETE_PROJECT = 'projects:delete',
  DELETE_TASK = 'tasks:delete',
  UPDATE_TASK = 'tasks:update',
  IMPORT_TASKS = 'tasks:import',
  GET_WORKLOGS_BY_DATE = 'worklogs:get-by-date',
  /** The worklogs of local days `from` to `to`, both included, oldest first (S15). */
  GET_WORKLOGS_RANGE = 'worklogs:get-range',
  /** Saves those days' worklogs as CSV where the user chooses; answers the path, or null. */
  EXPORT_WORKLOGS_CSV = 'worklogs:export-csv',
  GET_WEEK_CHANGES = 'worklogs:get-week-changes',
  SPLIT_WORKLOG = 'worklog:split',
  GET_UNSORTED_WORKLOGS = 'worklogs:get-unsorted',
  RENAME_AD_HOC_TASK = 'tasks:rename-ad-hoc',
  /** Stars a task by its provider and key (migration 14); answers the starred list. */
  STAR_TASK = 'tasks:star',
  UNSTAR_TASK = 'tasks:unstar',
  GET_STARRED_TASKS = 'tasks:get-starred',
  /** The last tasks timed, each once, newest first. */
  GET_RECENT_TASKS = 'tasks:get-recent',
  MOVE_WORKLOG = 'worklogs:move',
  /** Time nobody timed, added by hand (S16b): a worklog and its send, with Undo. */
  CREATE_MANUAL_WORKLOG = 'worklog:create-manual',
  GET_DAILY_WORKLOG_SUMMARY = 'worklogs:get-daily-summary',
  WIPE_ALL_DATA = 'db:wipe-all-data',

  // Hardware input
  INJECT_REMOTE_KEY = 'input:inject-remote-key',
  ON_HARDWARE_INPUT_EVENT = 'input:on-hardware-event',
  /** Every input the bar sends, with its outcome -- `NONE` too (`BarInputDTO`). */
  ON_BAR_INPUT = 'input:on-bar-input',

  // Priority Matrix & Display
  GET_PRIORITY_RULES = 'priority:get-rules',
  SAVE_PRIORITY_RULES = 'priority:save-rules',
  SET_USER_MODE = 'priority:set-user-mode',
  GET_USER_MODE = 'priority:get-user-mode',
  ON_USER_MODE_UPDATED = 'priority:on-user-mode-updated',

  // Device Management & SDK
  GET_DEVICE_STATUS = 'device:get-status',
  GET_DEVICE_CONFIG = 'device:get-config',
  SET_DEVICE_CONFIG = 'device:set-config',
  ON_DEVICE_STATUS_CHANGED = 'device:on-status-changed',

  // Ceremonies & Schedule
  GET_SCHEDULE_SETTINGS = 'schedule:get-settings',
  SAVE_SCHEDULE_SETTINGS = 'schedule:save-settings',
  TRIGGER_EOD_PROMPT = 'schedule:trigger-eod-prompt',
  TRIGGER_EOD_WRAP_UP = 'schedule:trigger-eod-wrapup',
  CANCEL_EOD_WRAP_UP = 'schedule:cancel-eod-wrapup',
  TRIGGER_STANDUP_PROMPT = 'schedule:trigger-standup-prompt',
  CANCEL_STANDUP_PROMPT = 'schedule:cancel-standup-prompt',
  JOIN_STANDUP = 'schedule:join-standup',
  GET_WEEK_ENDED = 'schedule:get-week-ended',
  GET_LAST_WEEK_CLOSED = 'schedule:get-last-week-closed',
  // AI agents' access (AGENT-INTERFACE.md): the switch and the token.
  AGENT_ACCESS_GET = 'agent:get-access',
  AGENT_ACCESS_SET = 'agent:set-access',
  AGENT_ACCESS_NEW_TOKEN = 'agent:new-token',
  DISMISS_WEEK_ENDED = 'schedule:dismiss-week-ended',
  SNOOZE_CEREMONY = 'schedule:snooze-ceremony',
  ON_CEREMONY_PROMPT = 'schedule:on-ceremony-prompt',
  GET_CEREMONY_PROMPT = 'schedule:get-ceremony-prompt',
  GET_REMINDER = 'reminders:get',
  DISMISS_REMINDER = 'reminders:dismiss',
  GIVE_AWAY_TIME = 'reminders:give-away-time',
  ON_REMINDER = 'reminders:on-changed',
  GET_MORNING = 'morning:get',
  MORNING_SEEN = 'morning:seen',
  ANSWER_LUNCH_QUESTION = 'schedule:answer-lunch-question',
  GET_STANDUP_TASK = 'schedule:get-standup-task',
  SET_STANDUP_TASK = 'schedule:set-standup-task',
  UPDATE_CEREMONY_PROMPT = 'schedule:update-ceremony-prompt',
  GET_RESUME_PROMPT = 'schedule:get-resume-prompt',
  ANSWER_RESUME_PROMPT = 'schedule:answer-resume-prompt',
  ON_RESUME_PROMPT = 'schedule:on-resume-prompt',

  // Worklogs
  GET_TODAYS_WORKLOGS = 'worklog:get-todays',
  ON_WORKLOGS_UPDATED = 'worklog:on-updated',
  UPDATE_WORKLOG = 'worklog:update',
  DELETE_WORKLOG = 'worklog:delete',

  // Provider events: toasts (and bar banners) for Jira / OpenProject activity
  GET_PROVIDER_EVENT_SETTINGS = 'provider-events:get-settings',
  /** Answers the settings as stored, normalised. */
  SAVE_PROVIDER_EVENT_SETTINGS = 'provider-events:save-settings',
  TEST_PROVIDER_EVENTS = 'provider-events:test',

  // Windows Notification Listener
  GET_NOTIFICATION_SETTINGS = 'notifications:get-settings',
  SAVE_NOTIFICATION_SETTINGS = 'notifications:save-settings',
  SIMULATE_NOTIFICATION = 'notifications:simulate',
  GET_NOTIFICATION_LISTENER_STATUS = 'notifications:get-listener-status',
  ON_NOTIFICATION_LOG = 'notifications:on-log',
  OPEN_NOTIFICATION_SETTINGS = 'notifications:open-settings',

  // Hardware Display Animation & Live Emulator
  GET_DISPLAY_STATE = 'display:get-state',
  ON_DISPLAY_STATE_UPDATED = 'display:on-state-updated',
  /** The icon of the screen on the bar, for the mini timer; pushed only when it changes. */
  GET_SCREEN_ICON = 'display:get-screen-icon',
  ON_SCREEN_ICON = 'display:on-screen-icon',
  SET_COLOR_THEME = 'display:set-color-theme',
  GET_COLOR_THEME = 'display:get-color-theme',
  TRIGGER_CONFETTI_BURST = 'display:trigger-confetti-burst',
  /**
   * Draws one real screen, for the debug panel.
   *
   * The panel used to hand-build DisplayElementDTO[] and push them straight
   * into the emulator, which meant its previews were a second implementation of
   * every layout -- and a stale one: it still drew text at x=16 in a 56px field
   * with a scroll rate, against the renderer's x=17, 55px and no scrolling at
   * all. This runs the actual renderer instead, so a preview cannot disagree
   * with the device.
   */
  PREVIEW_DISPLAY_SCREEN = 'display:preview-screen',

  // Diagnostics
  EXPORT_DIAGNOSTIC_LOGS = 'diagnostics:export-logs',

  // Updates. Nothing is downloaded before INSTALL_UPDATE, the user's click.
  CHECK_FOR_UPDATE = 'updates:check',
  /** Update and restart: downloads the release the last check found, then restarts into it. */
  INSTALL_UPDATE = 'updates:install',
  /**
   * Windows' regional format, e.g. `en-BE` or `fr-FR`, for formatting times.
   *
   * Not the app's locale: only `en-US` ships, so Chromium's own locale -- what
   * `toLocaleTimeString()` uses by default -- is en-US on every machine, and a
   * French Windows would read `2:05:33 PM`. The formatting data is all there
   * regardless; only the UI translations were dropped.
   */
  GET_SYSTEM_LOCALE = 'app:get-system-locale',
  /** Opens or closes the always-on-top mini timer; answers whether it is open. */
  MINI_TOGGLE = 'mini:toggle',
  MINI_IS_OPEN = 'mini:is-open',
  /** The height the mini timer's rows need. */
  MINI_SET_HEIGHT = 'mini:set-height',
  ON_MINI_VISIBILITY = 'mini:on-visibility',
  /** Brings the dashboard forward with its task picker open. */
  OPEN_TASK_PICKER = 'mini:open-task-picker',
  /** Brings the dashboard forward with its task picker open to assign the open ad-hoc session. */
  OPEN_ASSIGN_PICKER = 'mini:open-assign-picker',
  OPEN_PLACE_PICKER = 'mini:open-place-picker',
  GET_STANDUP_RUNNING = 'schedule:get-standup-running',
  GET_WORKING_NOW = 'schedule:get-working-now',
  /** "Only my projects": whether project lists hide those with no open task. */
  GET_ONLY_PROJECTS_WITH_TASKS = 'projects:get-only-with-tasks',
  SET_ONLY_PROJECTS_WITH_TASKS = 'projects:set-only-with-tasks',
  ON_ONLY_PROJECTS_WITH_TASKS = 'projects:on-only-with-tasks',
  /** Whether the task lists show unassigned tasks and teammates' tasks. */
  GET_TASK_VISIBILITY = 'tasks:get-visibility',
  SET_TASK_VISIBILITY = 'tasks:set-visibility',
  ON_TASK_VISIBILITY = 'tasks:on-visibility',
  /** Starting with Windows: Windows' own answer, and the switch. */
  GET_LAUNCH_AT_LOGIN = 'app:get-launch-at-login',
  SET_LAUNCH_AT_LOGIN = 'app:set-launch-at-login',
  GET_SHORTCUTS = 'app:get-shortcuts',
  SET_SHORTCUT = 'app:set-shortcut',
  SET_SHORTCUTS_RECORDING = 'app:set-shortcuts-recording',
  GET_UPDATE_CHECK_ENABLED = 'updates:get-enabled',
  SET_UPDATE_CHECK_ENABLED = 'updates:set-enabled',
  OPEN_RELEASE_PAGE = 'updates:open-release-page',
  /** Opens a task's page on its provider, in the browser. */
  OPEN_TASK_PAGE = 'tasks:open-page',
  ON_UPDATE_STATUS = 'updates:on-status',

  /** Fetches projects and tasks from the active provider immediately. */
  SYNC_PROVIDER_NOW = 'provider:sync-now',
  GET_SYNC_QUEUE = 'provider:get-sync-queue',
  RETRY_FAILED_WORKLOGS = 'provider:retry-failed-worklogs',

  /**
   * The cached project list changed.
   *
   * The Projects view reads the cache, which only the background worker fills,
   * so without this it showed an empty list until the next five-minute tick.
   */
  ON_PROJECTS_UPDATED = 'projects:on-updated',
  ON_WEEK_ENDED = 'schedule:on-week-ended'
}
