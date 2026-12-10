import React from 'react';
import { UpdateStatusDTO } from '../../shared/dtos';

export type UpdatingStatus = Extract<UpdateStatusDTO, { status: 'downloading' | 'restarting' }>;

export function isUpdating(status: UpdateStatusDTO | null | undefined): status is UpdatingStatus {
  return status?.status === 'downloading' || status?.status === 'restarting';
}

/**
 * Where Update and restart stands, in two steps: the download, whose size
 * is known, then the install, whose length is not -- the time is sent, the
 * app quits, and the installer runs silently while no window is open.
 */
export function updateStep(status: UpdatingStatus): { step: 1 | 2; label: string; percent: number | null } {
  return status.status === 'downloading'
    ? { step: 1, label: `Downloading · ${status.percent}%`, percent: status.percent }
    : { step: 2, label: 'Installing · SprintTicker closes for about a minute, then opens again', percent: null };
}

/**
 * The progress bar of an update: the banner's and the status panel's, one
 * look for both. Determinate while downloading, a pulsing full bar while
 * installing, which reports no progress of its own.
 */
export const UpdateProgress: React.FC<{ status: UpdatingStatus; className?: string }> = ({ status, className = '' }) => {
  const { step, label, percent } = updateStep(status);
  return (
    <div className={className}>
      <div className="flex items-baseline justify-between gap-3 text-xs text-text-secondary">
        <span>{label}</span>
        <span className="shrink-0">Step {step} of 2</span>
      </div>
      <div
        role="progressbar"
        aria-label={`Updating to SprintTicker ${status.latestVersion}`}
        aria-valuetext={`Step ${step} of 2: ${label}`}
        aria-valuemin={percent === null ? undefined : 0}
        aria-valuemax={percent === null ? undefined : 100}
        aria-valuenow={percent ?? undefined}
        className="mt-1 h-1.5 overflow-hidden rounded-full bg-dark-700"
      >
        <div
          className={`h-full rounded-full bg-primary ${percent === null ? 'animate-pulse' : 'transition-[width]'}`}
          style={{ width: `${percent ?? 100}%` }}
        />
      </div>
    </div>
  );
};
