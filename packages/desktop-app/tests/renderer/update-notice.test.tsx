import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { UpdateBanner, UpdateCheckSetting } from '../../src/renderer/components/UpdateNotice';
import type { UpdateStatusDTO } from '../../src/shared/dtos';
import { installElectronApi } from './electron-api-mock';

const RELEASE_URL = 'https://github.com/Istalry/SprintTicker/releases/tag/v2.1.0';
const FOUND = {
  status: 'update-available',
  currentVersion: '2.0.2',
  latestVersion: '2.1.0',
  releaseUrl: RELEASE_URL,
  canInstall: true
} as const satisfies UpdateStatusDTO;
const PORTABLE: UpdateStatusDTO = { ...FOUND, canInstall: false };

/** What a user on an older version sees, and how they get to the new one. */
describe('the update notice', () => {
  it('Banner_UpdateFound_UpdateAndRestartIsTheMainAnswer_AtTheRight', () => {
    const bridge = installElectronApi();
    render(<UpdateBanner />);
    expect(screen.queryByText(/is available/)).toBeNull();

    act(() => bridge.emit('onUpdateStatus', FOUND));

    expect(screen.getByText(/is available/).textContent).toBe('SprintTicker 2.1.0 is available.You have 2.0.2.');
    const buttons = screen.getAllByRole('button');
    expect(buttons.map(b => b.textContent)).toEqual(['View release', 'Later', 'Update and restart']);
    expect(buttons[2].className).toContain('bg-primary');
    expect(buttons[0].className).not.toContain('bg-primary');

    fireEvent.click(buttons[2]);
    expect(bridge.api.installUpdate).toHaveBeenCalledTimes(1);
    fireEvent.click(buttons[0]);
    expect(bridge.api.openReleasePage).toHaveBeenCalledWith(RELEASE_URL);
  });

  it('Banner_Portable_CannotReplaceItself_KeepsViewRelease', () => {
    const bridge = installElectronApi();
    render(<UpdateBanner />);

    act(() => bridge.emit('onUpdateStatus', PORTABLE));

    expect(screen.queryByRole('button', { name: 'Update and restart' })).toBeNull();
    const view = screen.getByRole('button', { name: 'View release' });
    expect(view.className).toContain('bg-primary');
    fireEvent.click(view);
    expect(bridge.api.openReleasePage).toHaveBeenCalledWith(RELEASE_URL);
  });

  it('Banner_Later_HidesIt_UntilTheNextCheckAnswers', () => {
    const bridge = installElectronApi();
    render(<UpdateBanner />);
    act(() => bridge.emit('onUpdateStatus', FOUND));

    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByText(/is available/)).toBeNull();

    // The next day's check: the same version comes back.
    act(() => bridge.emit('onUpdateStatus', FOUND));
    expect(screen.getByText(/is available/)).toBeTruthy();
  });

  it('Banner_Downloading_StepOne_TheBarFollowsThePercent_NoButtons', () => {
    const bridge = installElectronApi();
    render(<UpdateBanner />);

    act(() => bridge.emit('onUpdateStatus', { status: 'downloading', currentVersion: '2.0.2', latestVersion: '2.1.0', percent: 42 }));

    const bar = screen.getByRole('progressbar', { name: 'Updating to SprintTicker 2.1.0' });
    expect(bar.getAttribute('aria-valuenow')).toBe('42');
    expect(bar.getAttribute('aria-valuetext')).toBe('Step 1 of 2: Downloading · 42%');
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('42%');
    expect(screen.getByText('Downloading · 42%')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('Banner_Installing_StepTwo_BarWithoutAPercent_SaysItClosesAndReopens', () => {
    const bridge = installElectronApi();
    render(<UpdateBanner />);

    act(() => bridge.emit('onUpdateStatus', { status: 'restarting', currentVersion: '2.0.2', latestVersion: '2.1.0' }));

    const bar = screen.getByRole('progressbar', { name: 'Updating to SprintTicker 2.1.0' });
    // The installer reports nothing: no number to claim.
    expect(bar.getAttribute('aria-valuenow')).toBeNull();
    expect(bar.getAttribute('aria-valuetext')).toContain('Step 2 of 2: Installing');
    expect(screen.getByRole('region', { name: 'Update' }).textContent).toContain('your time is sent before the restart');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('Banner_InstallFailed_SaysWhy_TryAgainOrTheReleasePage', () => {
    const bridge = installElectronApi();
    render(<UpdateBanner />);

    act(() => bridge.emit('onUpdateStatus', {
      status: 'install-failed', currentVersion: '2.0.2', latestVersion: '2.1.0', releaseUrl: RELEASE_URL, reason: 'sha512 checksum mismatch'
    }));

    expect(screen.getByText('Could not update to 2.1.0.')).toBeTruthy();
    expect(screen.getByText('sha512 checksum mismatch')).toBeTruthy();
    expect(screen.queryByText(/Up to date/)).toBeNull();
    const buttons = screen.getAllByRole('button');
    expect(buttons.map(b => b.textContent)).toEqual(['View release', 'Later', 'Try again']);
    fireEvent.click(buttons[2]);
    expect(bridge.api.installUpdate).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ status: 'up-to-date', currentVersion: '2.0.2' }],
    [{ status: 'failed', currentVersion: '2.0.2', reason: 'Could not reach GitHub' }]
  ] as const)('Banner_%#_NothingToDo_ShowsNothing', status => {
    const bridge = installElectronApi();
    render(<UpdateBanner />);

    act(() => bridge.emit('onUpdateStatus', status));

    expect(screen.queryByRole('button', { name: 'View release' })).toBeNull();
  });

  it('CheckNow_Found_SaysSo_AndOpensTheRelease', async () => {
    const bridge = installElectronApi({ checkForUpdate: vi.fn().mockResolvedValue(FOUND) });
    render(<UpdateCheckSetting />);

    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));

    const link = await screen.findByRole('button', { name: /2\.1\.0 is out/ });
    expect(link.textContent).toBe('You have 2.0.2; 2.1.0 is out — view release');
    fireEvent.click(link);
    expect(bridge.api.openReleasePage).toHaveBeenCalledWith(RELEASE_URL);
  });

  it('CheckNow_UpToDate_SaysTheVersion', async () => {
    installElectronApi({ checkForUpdate: vi.fn().mockResolvedValue({ status: 'up-to-date', currentVersion: '2.1.0' }) });
    render(<UpdateCheckSetting />);

    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));

    expect(await screen.findByText('Up to date (2.1.0).')).toBeTruthy();
  });

  it('CheckNow_Failed_SaysWhy_NeverUpToDate', async () => {
    installElectronApi({ checkForUpdate: vi.fn().mockResolvedValue({ status: 'failed', currentVersion: '2.0.2', reason: 'Could not reach GitHub: offline' }) });
    render(<UpdateCheckSetting />);

    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Could not check: Could not reach GitHub: offline');
    expect(screen.queryByText(/Up to date/)).toBeNull();
  });

  it('Switch_Off_StopsTheAutomaticCheck', async () => {
    const bridge = installElectronApi({ setUpdateCheckEnabled: vi.fn().mockResolvedValue(false) });
    render(<UpdateCheckSetting />);
    const toggle = screen.getByRole('switch', { name: 'Check for updates automatically' }) as HTMLInputElement;
    await waitFor(() => expect(toggle.checked).toBe(true));

    fireEvent.click(toggle);

    await waitFor(() => expect(bridge.api.setUpdateCheckEnabled).toHaveBeenCalledWith(false));
    await waitFor(() => expect(toggle.checked).toBe(false));
  });
});
