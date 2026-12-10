import { describe, it, expect, vi } from 'vitest';
import { folderNeedsElevation, psQuote, relaunchArguments, relaunchScript, RelaunchPlan } from '../src/main/updater/update-relaunch';

const PLAN: RelaunchPlan = {
  appPid: 4242,
  installerPath: "C:\\Users\\o'brien\\AppData\\Local\\sprintticker-updater\\pending\\SprintTicker-2.1.1-win-x64-setup.exe",
  appExe: 'C:\\Users\\obrien\\AppData\\Local\\Programs\\SprintTicker\\SprintTicker.exe',
  appArgs: [],
  elevate: false,
  version: '2.1.1'
};

/** The helper that finishes an update once the app has gone (U5). */
describe('update relaunch', () => {
  it('Script_WaitsForTheApp_ThenInstallsSilently_ThenStartsItAgain', () => {
    const script = relaunchScript(PLAN);
    const at = (text: string) => script.indexOf(text);

    expect(at('Wait-Process -Id 4242')).toBeGreaterThanOrEqual(0);
    expect(at("-ArgumentList '--updated', '/S'")).toBeGreaterThan(at('Wait-Process'));
    expect(at("Start-Process -FilePath 'C:\\Users\\obrien\\AppData\\Local\\Programs\\SprintTicker\\SprintTicker.exe'")).toBeGreaterThan(at("'/S'"));
    // A quote in a path is doubled, never ends the string.
    expect(script).toContain("'C:\\Users\\o''brien\\AppData");
    expect(script).not.toContain('RunAs');
  });

  it('Script_ShowsAMovingBar_WhileTheInstallerRuns', () => {
    const script = relaunchScript(PLAN);

    expect(script).toContain("$bar.Style = 'Marquee'");
    expect(script).toContain('Installing SprintTicker 2.1.1');
    expect(script).toContain('while (-not $installer.HasExited)');
  });

  it('Script_InstallFailed_SaysSo_AndStillStartsTheApp', () => {
    const script = relaunchScript(PLAN);

    expect(script).toContain('if ($code -ne 0)');
    expect(script.lastIndexOf('Start-Process -FilePath')).toBeGreaterThan(script.indexOf('if ($code -ne 0)'));
  });

  it('Script_ForEveryUser_AsksForAdminRights_AndSurvivesARefusal', () => {
    const script = relaunchScript({ ...PLAN, elevate: true });

    expect(script).toContain("-Verb 'RunAs'");
    expect(script).toContain("$code = 'not started'");
  });

  it('FolderNeedsElevation_WritableFolder_No_AndTheProbeIsRemoved', () => {
    const writeFileSync = vi.fn();
    const unlinkSync = vi.fn();

    expect(folderNeedsElevation('D:\\Tools\\SprintTicker', { writeFileSync, unlinkSync }, 7)).toBe(false);
    expect(unlinkSync).toHaveBeenCalledWith('D:\\Tools\\SprintTicker\\.update-write-probe-7');
  });

  it('FolderNeedsElevation_WriteRefused_Yes', () => {
    const writeFileSync = vi.fn(() => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); });

    expect(folderNeedsElevation('D:\\Apps\\SprintTicker', { writeFileSync, unlinkSync: vi.fn() }, 7)).toBe(true);
  });

  it('FolderNeedsElevation_ProbeNotRemoved_StillNo', () => {
    const unlinkSync = vi.fn(() => { throw new Error('EBUSY'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(folderNeedsElevation('D:\\Tools', { writeFileSync: vi.fn(), unlinkSync }, 7)).toBe(false);
    warn.mockRestore();
  });

  it('RelaunchArguments_KeepsTheAppsSwitches_QuotedWhereNeeded_NeverHidden', () => {
    expect(relaunchArguments(['--hidden', '--user-data-dir=C:\\My Data', '--local-api-port=39188', 'stray', '--updated']))
      .toBe('--updated "--user-data-dir=C:\\My Data" --local-api-port=39188');
  });

  it('Script_StartsTheAppWithItsSwitches', () => {
    const script = relaunchScript({ ...PLAN, appArgs: ['--local-api-port=39188'] });
    expect(script).toContain("-ArgumentList '--updated --local-api-port=39188'");
  });

  it('PsQuote_DoublesQuotes', () => {
    expect(psQuote("it's")).toBe("'it''s'");
  });

  it('Script_NoInstaller_Throws', () => {
    expect(() => relaunchScript({ ...PLAN, installerPath: '' })).toThrow(/installerPath/);
  });
});
