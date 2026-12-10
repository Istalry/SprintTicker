import { spawn } from 'child_process';
import { unlinkSync, writeFileSync } from 'fs';
import path from 'path';
import { autoUpdater, ProgressInfo } from 'electron-updater';
import { UpdateBackend } from './update-installer';
import { folderNeedsElevation, psQuote, relaunchScript } from './update-relaunch';
import { fileSha512 } from './update-signature';

/**
 * electron-updater for the download, set up for Update and restart (U1);
 * the install is our helper's (`update-relaunch.ts`).
 *
 * - Nothing downloads by itself, and nothing installs at an ordinary quit:
 *   the user's click is the only start (2026-12-10).
 * - A `generic` feed pointed at one release's folder, rather than the
 *   `github` provider: that one reads the releases feed and installs
 *   whatever is newest then, which may not be the version the banner named.
 * - No differential download: releases carry no `.blockmap`, and each try
 *   would fail before the full download anyway.
 * - No signature check: the builds are unsigned, and electron-updater only
 *   checks one when `publisherName` is configured. The SHA-512 in
 *   `latest.yml` is checked whatever happens.
 * - Not `quitAndInstall`: its installer is meant to start the app again
 *   (`--force-run`) and, on our assisted installer, never did.
 *
 * `autoUpdater` is read on first use: reading it builds the updater, which
 * reads `app-update.yml` from the packaged app's resources.
 */
export function electronUpdaterBackend(app: { execPath: string; args: readonly string[] }): UpdateBackend {
  const updater = () => {
    const u = autoUpdater;
    u.autoDownload = false;
    u.autoInstallOnAppQuit = false;
    u.disableDifferentialDownload = true;
    u.allowDowngrade = false;
    return u;
  };
  let installerPath: string | null = null;
  return {
    setFeedURL: url => updater().setFeedURL({ provider: 'generic', url }),
    checkForUpdates: async () => {
      const result = await updater().checkForUpdates();
      return result?.isUpdateAvailable ? result.updateInfo.version : null;
    },
    downloadUpdate: async onProgress => {
      const u = updater();
      const listener = (progress: ProgressInfo): void => onProgress(progress.percent);
      u.on('download-progress', listener);
      try {
        const files = await u.downloadUpdate();
        const exe = files.find(file => file.toLowerCase().endsWith('.exe'));
        if (!exe) throw new Error('The download holds no installer.');
        installerPath = exe;
        return await fileSha512(exe);
      } finally {
        u.off('download-progress', listener);
      }
    },
    startInstallerAfterExit: version => {
      if (!installerPath) throw new Error('Nothing downloaded to install.');
      const script = relaunchScript({
        appPid: process.pid,
        installerPath,
        appExe: app.execPath,
        appArgs: app.args,
        elevate: folderNeedsElevation(path.dirname(app.execPath), { writeFileSync, unlinkSync }, process.pid),
        version
      });
      // A file rather than -Command: a long script survives no quoting
      // through cmd, and the transcript beside it says what happened when
      // an update does not come back.
      const dir = path.dirname(installerPath);
      const file = path.join(dir, 'install-update.ps1');
      const log = path.join(dir, 'install-update.log');
      // PowerShell 5.1 reads a file without a BOM as the ANSI code page: a path with an accent needs it.
      writeFileSync(file, `\uFEFFStart-Transcript -Path ${psQuote(log)} -Force | Out-Null\n${script}\n`, 'utf8');
      // Through `start`, never powershell.exe detached on its own: started
      // with no console (DETACHED_PROCESS) it exits 0 at once and runs
      // nothing (measured 2026-12-10). `start` gives it a console of its
      // own, hidden, that outlives this process.
      const line = `start "" /min powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${file}"`;
      const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true
      });
      child.unref();
    }
  };
}
