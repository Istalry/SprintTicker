import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { UpdateBanner, UpdateCheckSetting } from '../../src/renderer/components/UpdateNotice';
import type { UpdateStatusDTO } from '../../src/shared/dtos';
import { installElectronApi } from './electron-api-mock';

const FOUND: UpdateStatusDTO = {
  status: 'update-available',
  currentVersion: '2.0.2',
  latestVersion: '2.1.0',
  releaseUrl: 'https://github.com/Istalry/SprintTicker/releases/tag/v2.1.0'
};

/** What a user on an older version sees, and how they get to the new one. */
describe('the update notice', () => {
  it('Banner_UpdateFound_SaysBothVersions_ViewReleaseOpensItsPage', () => {
    const bridge = installElectronApi();
    render(<UpdateBanner />);
    expect(screen.queryByText(/is available/)).toBeNull();

    act(() => bridge.emit('onUpdateStatus', FOUND));

    expect(screen.getByText(/is available/).textContent).toBe('SprintTicker 2.1.0 is available.You have 2.0.2.');
    fireEvent.click(screen.getByRole('button', { name: 'View release' }));
    expect(bridge.api.openReleasePage).toHaveBeenCalledWith(FOUND.releaseUrl);
  });

  it('Banner_Dismissed_StaysAway_UntilANewerVersion', () => {
    const bridge = installElectronApi();
    render(<UpdateBanner />);
    act(() => bridge.emit('onUpdateStatus', FOUND));

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss update notice' }));
    expect(screen.queryByText(/is available/)).toBeNull();

    act(() => bridge.emit('onUpdateStatus', { ...FOUND, latestVersion: '2.1.1' }));
    expect(screen.getByText(/2\.1\.1/)).toBeTruthy();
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
    expect(bridge.api.openReleasePage).toHaveBeenCalledWith(FOUND.releaseUrl);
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
