/**
 * Tuning for the update check and Update and restart.
 *
 * The check only tells; nothing is downloaded before the user's click (U,
 * 2026-12-10). The builds are unsigned: an installer the app downloads
 * itself carries no "downloaded from the internet" mark, which is what
 * SmartScreen reads -- measured for U0, see ROADMAP.md §2.
 */

/**
 * The releases endpoint.
 *
 * `/releases/latest` deliberately: it returns the most recent **published,
 * non-draft, non-prerelease** release, which is what makes the draft releases
 * CI produces invisible here until they are reviewed and published.
 */
export const GITHUB_LATEST_RELEASE_URL =
  'https://api.github.com/repos/Istalry/SprintTicker/releases/latest';

/**
 * GitHub rejects unauthenticated API requests without a User-Agent, so this is
 * required rather than decorative.
 */
export const UPDATE_CHECK_USER_AGENT = 'SprintTicker';

/** Abort a check rather than leaving a request pending against a dead network. */
export const UPDATE_CHECK_TIMEOUT_MS = 10_000;

/**
 * Delay before the first check.
 *
 * Startup already opens the database, connects the device, binds the webhook
 * server and spawns the notification listener. An update check is the least
 * urgent thing the app does and should not compete with any of them.
 */
export const UPDATE_CHECK_STARTUP_DELAY_MS = 30_000;

/**
 * Between checks thereafter.
 *
 * Unauthenticated GitHub allows 60 requests an hour per address, so the ceiling
 * is nowhere near binding; this interval is about not being noisy, not about
 * rate limits.
 */
export const UPDATE_CHECK_INTERVAL_MS = 86_400_000; // 24 hours

/**
 * How long Update and restart lets `app.exit` take before ending the
 * process itself. The installer waits for this process to be gone, and
 * once, measured on 2026-12-10, the app stayed up after its teardown with
 * the database closed -- until a timer tripped on it.
 */
export const UPDATE_INSTALL_EXIT_FALLBACK_MS = 3_000;
