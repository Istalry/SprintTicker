/**
 * Where an update's files come from.
 *
 * A release's own download folder on GitHub, which holds its `latest.yml`
 * and installer. `--update-feed=<url>` replaces it, check included, for a
 * packaged build updating itself from a local folder (U5) -- and only with
 * a loopback http address, so the switch can never point an installed app
 * at someone else's installer.
 */
export const UPDATE_FEED_SWITCH = '--update-feed=';

const RELEASE_DOWNLOAD_ROOT = 'https://github.com/Istalry/SprintTicker/releases/download';

/** The folder holding `version`'s `latest.yml` and installer. */
export function releaseFeedUrl(version: string): string {
  return `${RELEASE_DOWNLOAD_ROOT}/v${version.replace(/^v/, '')}`;
}

/** The test feed named on the command line, or null. A non-loopback address is ignored, with a warning. */
export function updateFeedFrom(argv: readonly string[]): string | null {
  const arg = argv.find(a => a.startsWith(UPDATE_FEED_SWITCH));
  if (!arg) return null;
  const value = arg.slice(UPDATE_FEED_SWITCH.length);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    console.warn(`[Updates] Ignoring ${UPDATE_FEED_SWITCH}: not a URL.`);
    return null;
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  if (url.protocol !== 'http:' || !loopback) {
    console.warn(`[Updates] Ignoring ${UPDATE_FEED_SWITCH}: only a loopback http address is allowed.`);
    return null;
  }
  return value.replace(/\/+$/, '');
}
