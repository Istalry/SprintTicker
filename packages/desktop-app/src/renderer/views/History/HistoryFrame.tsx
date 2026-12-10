import React from 'react';
import { WorklogDTO } from '../../../shared/dtos';
import { summarizeDay } from '../../../shared/day-summary';
import { countOf, formatHoursAndMinutes } from '../../utils/formatters';

/** "+ Add time", the same button in every view that adds time. */
export const ADD_TIME_BUTTON =
  'px-2.5 py-1 rounded-lg text-xs font-semibold border border-border-dark text-text-secondary hover:text-white hover:border-focus';

/**
 * The top row of Day, Week and Calendar (2.1): what the span holds on the
 * left, where it stands and what to do on the right. Each view had grown
 * its own -- a summary, a paragraph of help with the button beside it, a
 * sentence under the table -- so the same page changed shape with the tab.
 */
export const HistoryToolbar: React.FC<{
  entries: readonly WorklogDTO[];
  /** Where the entries stand with the provider, in a few words. */
  status?: React.ReactNode;
  children?: React.ReactNode;
}> = ({ entries, status, children }) => {
  const summary = summarizeDay(entries);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-base font-bold text-white">
        <span className="font-mono">{formatHoursAndMinutes(summary.totalSeconds)}</span>
        <span className="text-text-secondary font-normal"> · {countOf(summary.tasks.length, 'task')} · {countOf(summary.entries, 'entry', 'entries')}</span>
      </h3>
      <div className="flex flex-wrap items-center gap-3">
        {status && <span className="text-xs text-text-secondary">{status}</span>}
        {children}
      </div>
    </div>
  );
};

/** The one hint under a view's grid: what a click or a drag does there. */
export const HistoryHint: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className = '' }) => (
  <p className={`text-xs text-text-secondary ${className}`}>{children}</p>
);
