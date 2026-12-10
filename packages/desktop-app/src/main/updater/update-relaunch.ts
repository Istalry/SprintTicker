import path from 'path';
import { ArgumentNullException } from '../../shared/dtos';

/** What the helper needs to finish an update once the app has gone. */
export interface RelaunchPlan {
  /** This process: the helper waits for it to exit before installing. */
  appPid: number;
  /** The installer electron-updater downloaded and checked. */
  installerPath: string;
  /** The app to start again afterwards, at the same place. */
  appExe: string;
  /** Its own switches, passed on: a profile or a port it was started with. */
  appArgs: readonly string[];
  /** An install for every user, under Program Files: the installer asks Windows for admin rights. */
  elevate: boolean;
  version: string;
}

/** A PowerShell single-quoted string: nothing inside is expanded, a quote is doubled. */
export function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Switches the relaunch must not repeat: it is the user's start, not the login's. */
const NOT_PASSED_ON = ['--hidden', '--updated'];

/**
 * One Windows command line from the app's switches, each quoted when it
 * holds a space or a quote: PowerShell 5.1's Start-Process joins an array
 * without quoting it.
 */
export function relaunchArguments(args: readonly string[]): string {
  return ['--updated', ...args.filter(arg => arg.startsWith('--') && !NOT_PASSED_ON.includes(arg))]
    .map(arg => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg))
    .join(' ');
}

/** The two file calls the writability probe needs, so a test passes fakes. */
export interface ProbeFs {
  writeFileSync(file: string, data: string): void;
  unlinkSync(file: string): void;
}

/**
 * Whether the installer needs administrator rights: the app's folder is not
 * writable by this user. An install for every user is, under Program Files
 * or in a folder the user chose at install (`allowToChangeInstallationDirectory`);
 * a per-user one, wherever it is, is not. Probed by writing, because Node's
 * `access(W_OK)` on Windows reads only the read-only attribute, never the ACL.
 */
export function folderNeedsElevation(dir: string, fs: ProbeFs, pid: number): boolean {
  const probe = path.win32.join(dir, `.update-write-probe-${pid}`);
  try {
    fs.writeFileSync(probe, '');
  } catch {
    // Refused: only an administrator may write here, so only one may install.
    return true;
  }
  try {
    fs.unlinkSync(probe);
  } catch (err) {
    // Left behind, it is an empty file the next install replaces the folder around.
    console.warn('[Updates] Could not remove the write probe:', err);
  }
  return false;
}

/**
 * The helper that installs the update after the app has quit (U5).
 *
 * electron-builder's installer is meant to start the app again itself
 * (`--force-run`), and on the assisted installer it does not: measured on
 * 2026-12-10, a silent update installed every time and started nothing,
 * whether the app or a hand-run command launched it. And a silent install
 * takes about a minute with nothing on screen, which reads as the app
 * having crashed. So this helper, started detached just before the app
 * exits:
 *  1. waits for the app to be gone -- the installer kills a copy still
 *     running, and the app's teardown hands the bar back first;
 *  2. runs the installer silently, with a small window and a moving bar
 *     saying what is happening -- it reports no progress of its own;
 *  3. starts the app again, whatever happened, and says so if the
 *     installer failed: the old version is better than no app.
 */
export function relaunchScript(plan: RelaunchPlan): string {
  if (!plan) throw new ArgumentNullException('plan');
  if (!plan.installerPath) throw new ArgumentNullException('plan.installerPath');
  if (!plan.appExe) throw new ArgumentNullException('plan.appExe');
  const installer = psQuote(plan.installerPath);
  const exe = psQuote(plan.appExe);
  const title = psQuote(`Installing SprintTicker ${plan.version}`);
  const verb = plan.elevate ? " -Verb 'RunAs'" : '';
  return [
    `try { Wait-Process -Id ${Math.trunc(plan.appPid)} -Timeout 60 -ErrorAction Stop } catch { }`,
    'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
    '[System.Windows.Forms.Application]::EnableVisualStyles()',
    '$form = New-Object System.Windows.Forms.Form',
    `$form.Text = ${title}`,
    "$form.FormBorderStyle = 'FixedDialog'; $form.MaximizeBox = $false; $form.MinimizeBox = $false",
    // On top: Windows does not give the foreground to a process the user
    // is not using, so it opened behind other windows (2026-12-10).
    "$form.StartPosition = 'CenterScreen'; $form.TopMost = $true; $form.ClientSize = New-Object System.Drawing.Size(420, 112)",
    `try { $form.Icon = [System.Drawing.Icon]::ExtractAssociatedIcon(${exe}) } catch { }`,
    '$label = New-Object System.Windows.Forms.Label',
    `$label.Text = ${psQuote(`Installing SprintTicker ${plan.version}.`)} + [Environment]::NewLine + 'SprintTicker opens again when it is done, in about a minute.'`,
    "$label.Font = New-Object System.Drawing.Font('Segoe UI', 10); $label.AutoSize = $false",
    '$label.SetBounds(20, 16, 380, 44); $form.Controls.Add($label)',
    '$bar = New-Object System.Windows.Forms.ProgressBar',
    "$bar.Style = 'Marquee'; $bar.MarqueeAnimationSpeed = 30; $bar.SetBounds(20, 72, 380, 14); $form.Controls.Add($bar)",
    '$form.Show()',
    // Declining Windows' admin prompt throws: no installer, and no endless wait.
    `try { $installer = Start-Process -FilePath ${installer} -ArgumentList '--updated', '/S' -PassThru${verb}; $null = $installer.Handle } catch { $installer = $null }`,
    'if ($installer) {',
    '  while (-not $installer.HasExited) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 50 }',
    '  $code = $installer.ExitCode',
    "} else { $code = 'not started' }",
    '$form.Close()',
    'if ($code -ne 0) {',
    `  [System.Windows.Forms.MessageBox]::Show(${psQuote(`The update to ${plan.version} could not be installed`)} + " (code $code). SprintTicker opens as it was.", 'SprintTicker') | Out-Null`,
    '}',
    `Start-Process -FilePath ${exe} -ArgumentList ${psQuote(relaunchArguments(plan.appArgs))}`
  ].join('\n');
}
