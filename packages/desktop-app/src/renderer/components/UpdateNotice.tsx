import React, { useEffect, useState } from 'react';
import { AlertTriangle, Download, Loader2, RefreshCw, CheckCircle2 } from 'lucide-react';
import { UpdateStatusDTO } from '../../shared/dtos';
import { SettingButton, SettingProblem, SettingRow, SettingSwitch } from './SettingRow';
import { DISMISS_BUTTON } from './button-classes';
import { useAnnounce } from './LiveAnnouncer';
import { isUpdating, UpdateProgress } from './UpdateProgress';

const PRIMARY = 'rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-dark-900 transition-colors hover:bg-primary/90';
const SECONDARY = 'rounded-lg border border-border-dark bg-dark-700 px-3 py-2 text-xs font-semibold text-text-primary transition-colors hover:bg-dark-600';

type BannerStatus = Extract<UpdateStatusDTO, { status: 'update-available' | 'downloading' | 'restarting' | 'install-failed' }>;

function isBannerStatus(status: UpdateStatusDTO | null): status is BannerStatus {
  return status !== null && ['update-available', 'downloading', 'restarting', 'install-failed'].includes(status.status);
}

/** What the banner says to a screen reader, once per stage; the percentages are the progress bar's. */
function spoken(status: BannerStatus): string {
  switch (status.status) {
    case 'update-available': return `SprintTicker ${status.latestVersion} is available. You have ${status.currentVersion}.`;
    case 'downloading': return `Downloading SprintTicker ${status.latestVersion}.`;
    case 'restarting': return `Installing SprintTicker ${status.latestVersion}. It closes for about a minute, then opens again.`;
    case 'install-failed': return `Could not update to ${status.latestVersion}. ${status.reason}`;
  }
}

/**
 * The update banner, above every place of the window.
 *
 * Found: **Update and restart** on an installed build, which downloads,
 * sends the day's time, quits the normal way and starts the new version;
 * the portable build keeps **View release**, since it cannot replace
 * itself. Nothing is downloaded before the click (2026-12-10). **Later**
 * hides it until the next answer of the check -- the next day, or the
 * next start -- so an update is never put away for good.
 *
 * It never takes the focus (CLAUDE.md §5): while the window is hidden,
 * main announces the update with a toast instead. A check that *failed*
 * shows in Settings' row, never here: the rule from audit F-18 is that the
 * app must never claim to be up to date when it does not know, not that it
 * must interrupt to say so.
 */
export const UpdateBanner: React.FC = () => {
  const [status, setStatus] = useState<UpdateStatusDTO | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!window.electronAPI?.onUpdateStatus) return undefined;
    const unsubscribe = window.electronAPI.onUpdateStatus(next => {
      setStatus(next);
      // Every answer is news: the next day's check, or the update's progress.
      setDismissed(false);
    });
    return () => unsubscribe();
  }, []);

  const shown = !dismissed && isBannerStatus(status) ? status : null;
  useAnnounce(shown && shown.status !== 'update-available' ? shown.status : null, shown ? spoken(shown) : '');
  if (!shown) return null;

  const install = (): void => {
    window.electronAPI?.installUpdate?.().catch(err => console.warn('[UpdateBanner] Update and restart failed:', err));
  };
  const viewRelease = (url: string) => (): void => {
    void window.electronAPI?.openReleasePage(url);
  };
  const later = (
    <button type="button" onClick={() => setDismissed(true)} className={DISMISS_BUTTON}>
      Later
    </button>
  );
  const failed = shown.status === 'install-failed';
  const working = shown.status === 'downloading' || shown.status === 'restarting';

  return (
    <div
      role="region"
      aria-label="Update"
      className={`mb-4 rounded-lg border px-4 py-3 ${failed ? 'border-accent-amber/50 bg-dark-800' : 'border-focus/40 bg-select'}`}
    >
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          {shown.status === 'update-available' && <Download className="h-4 w-4 shrink-0 text-text-primary" aria-hidden />}
          {working && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-text-primary" aria-hidden />}
          {failed && <AlertTriangle className="h-4 w-4 shrink-0 text-accent-amber" aria-hidden />}
          <div className="min-w-0 text-sm text-text-primary">
            {shown.status === 'update-available' && (
              <>
                <p>
                  <span className="font-semibold">SprintTicker {shown.latestVersion}</span> is available.
                  <span className="ml-2 text-xs text-text-secondary">You have {shown.currentVersion}.</span>
                </p>
                {shown.canInstall && (
                  <p className="mt-0.5 text-xs text-text-secondary">
                    Takes a minute. Your timer keeps running, and your time is sent before the restart.
                  </p>
                )}
              </>
            )}
            {working && (
              <p>
                Updating to <span className="font-semibold">SprintTicker {shown.latestVersion}</span>.
                <span className="ml-2 text-xs text-text-secondary">Your timer keeps running; your time is sent before the restart.</span>
              </p>
            )}
            {failed && (
              <p>
                <span className="font-semibold">Could not update to {shown.latestVersion}.</span>{' '}
                <span className="text-text-secondary">{shown.reason}</span>
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {shown.status === 'update-available' && shown.canInstall && (
            <>
              <button type="button" onClick={viewRelease(shown.releaseUrl)} className={SECONDARY}>View release</button>
              {later}
              <button type="button" onClick={install} className={PRIMARY}>Update and restart</button>
            </>
          )}
          {shown.status === 'update-available' && !shown.canInstall && (
            <>
              {later}
              <button type="button" onClick={viewRelease(shown.releaseUrl)} className={PRIMARY}>View release</button>
            </>
          )}
          {failed && (
            <>
              <button type="button" onClick={viewRelease(shown.releaseUrl)} className={SECONDARY}>View release</button>
              {later}
              <button type="button" onClick={install} className={PRIMARY}>Try again</button>
            </>
          )}
        </div>
      </div>
      {isUpdating(shown) && <UpdateProgress status={shown} className="mt-2" />}
    </div>
  );
};

/**
 * "Check for updates" (S19): check on demand, and turn the check off.
 *
 * Turning it off stops the request being made at all, rather than hiding its
 * result -- this is the app's only outbound connection, and someone running an
 * offline-first tracker may reasonably want none.
 */
export const UpdateCheckSetting: React.FC = () => {
  const [enabled, setEnabled] = useState(true);
  const [status, setStatus] = useState<UpdateStatusDTO | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    void window.electronAPI?.getUpdateCheckEnabled().then(setEnabled);
  }, []);

  const runCheck = async (): Promise<void> => {
    setChecking(true);
    try {
      const result = await window.electronAPI?.checkForUpdate();
      if (result) setStatus(result);
    } finally {
      setChecking(false);
    }
  };

  const toggle = async (next: boolean): Promise<void> => {
    const applied = await window.electronAPI?.setUpdateCheckEnabled(next);
    setEnabled(applied ?? next);
    if (!next) setStatus(null);
  };

  return (
    <SettingRow
      title="Check for updates"
      description="Asks GitHub once a day whether a newer release is out. Nothing is downloaded until you choose Update and restart."
      control={
        <>
          <SettingButton tone="ghost" disabled={checking} onClick={() => void runCheck()}>
            <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
            {checking ? 'Checking…' : 'Check now'}
          </SettingButton>
          <SettingSwitch label="Check for updates automatically" checked={enabled} onChange={next => void toggle(next)} />
        </>
      }
    >
      {status?.status === 'up-to-date' && (
        <p className="flex items-center gap-1.5 text-xs text-accent-green">
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span>Up to date ({status.currentVersion}).</span>
        </p>
      )}
      {status?.status === 'update-available' && (
        <button
          type="button"
          onClick={() => void window.electronAPI?.openReleasePage(status.releaseUrl)}
          className="text-xs font-semibold text-text-primary hover:underline"
        >
          You have {status.currentVersion}; {status.latestVersion} is out — view release
        </button>
      )}
      {status?.status === 'disabled' && <p className="text-xs text-text-secondary">Automatic checking is off.</p>}
      {/* Stated plainly rather than shown as "up to date". */}
      {status?.status === 'failed' && <SettingProblem>Could not check: {status.reason}</SettingProblem>}
    </SettingRow>
  );
};
