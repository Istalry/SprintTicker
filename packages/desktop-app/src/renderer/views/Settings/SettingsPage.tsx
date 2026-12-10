import React, { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { AccountSettings } from './AccountSettings';
import { WorkdaySettings } from './WorkdaySettings';
import { DataSettings } from './DataSettings';
import { DeveloperSettings } from './DeveloperSettings';
import { DeviceSettings } from './DeviceSettings';
import { CloseToTraySetting } from '../../components/CloseToTraySetting';
import { LaunchAtLoginSetting } from '../../components/LaunchAtLoginSetting';
import { ShortcutSettings } from '../../components/ShortcutSettings';
import { SettingButton, SettingRow, SettingsList, SettingSwitch } from '../../components/SettingRow';
import { UpdateCheckSetting } from '../../components/UpdateNotice';
import {
  SETTINGS_GROUPS,
  SettingsEntry,
  SettingsGroupId,
  SHOW_DEVELOPER_KEY,
  searchSettings,
  visibleGroups
} from './settings-groups';

interface SettingsPageProps {
  group: SettingsGroupId;
  onGroupChange: (group: SettingsGroupId) => void;
  hasBar: boolean;
  onRunSetup: () => void;
}

export function readShowDeveloper(): boolean {
  try {
    return window.localStorage.getItem(SHOW_DEVELOPER_KEY) === 'true';
  } catch {
    // Storage refused (a locked-down profile): the tools stay hidden, which
    // is the default anyway.
    return false;
  }
}

/** How long a row the search opened stays lit. */
const FOUND_MS = 2000;
/** A group's rows may wait on a read: look for the row this often, this many times. */
const FIND_EVERY_MS = 100;
const FIND_TRIES = 15;

/**
 * Settings, in six groups (S19–S24): a side list, a search box, one page per
 * group, each a page of rows (P16). A result opens its group *at its row*,
 * scrolled to, lit and focused (2.1): it used to open the group's top and
 * leave the row to be found again. Enter opens the first result.
 */
export const SettingsPage: React.FC<SettingsPageProps> = ({ group, onGroupChange, hasBar, onRunSetup }) => {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<string | null>(null);
  const [showDeveloper, setShowDeveloperState] = useState<boolean>(readShowDeveloper);

  const setShowDeveloper = (value: boolean): void => {
    setShowDeveloperState(value);
    try {
      window.localStorage.setItem(SHOW_DEVELOPER_KEY, String(value));
    } catch {
      // Not kept across restarts, but the choice still holds for this window.
    }
    if (!value && group === 'developer') onGroupChange('general');
  };

  const groups = visibleGroups(showDeveloper);
  const current = group === 'developer' && !showDeveloper ? 'general' : group;
  const results = searchSettings(query, showDeveloper);
  const title = SETTINGS_GROUPS.find(g => g.id === current)?.label ?? 'Settings';

  const open = (entry: SettingsEntry): void => {
    onGroupChange(entry.group);
    setQuery('');
    setFound(entry.label);
  };

  useEffect(() => {
    if (!found) return undefined;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = (): void => {
      const row = Array.from(document.querySelectorAll<HTMLElement>('[data-setting]')).find(el => el.dataset.setting === found);
      if (!row) {
        tries += 1;
        if (tries < FIND_TRIES) timer = setTimeout(look, FIND_EVERY_MS);
        return;
      }
      row.dataset.found = 'true';
      row.scrollIntoView?.({ block: 'center' });
      row.querySelector<HTMLElement>('button, input, select, textarea')?.focus({ preventScroll: true });
      timer = setTimeout(() => { delete row.dataset.found; }, FOUND_MS);
    };
    look();
    return () => { if (timer) clearTimeout(timer); };
  }, [found, current]);

  return (
    <div className="flex gap-6 max-w-6xl">
      <nav aria-label="Settings groups" className="w-52 shrink-0 space-y-3">
        <label className="flex items-center gap-2 rounded-lg border border-border-field bg-dark-800 px-3 py-2 focus-within:border-focus">
          <Search className="h-3.5 w-3.5 shrink-0 text-text-secondary" />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && results.length > 0) open(results[0]); }}
            placeholder="Search settings"
            aria-label="Search settings"
            className="min-w-0 flex-1 bg-transparent text-xs text-text-primary placeholder:text-text-muted focus:outline-none"
          />
        </label>

        {query.trim() !== '' ? (
          <ul aria-label="Search results" className="space-y-0.5">
            {results.length === 0 && <li className="px-3 py-2 text-xs text-text-muted">No setting by that name.</li>}
            {results.map(entry => (
              <li key={`${entry.group}-${entry.label}`}>
                <button
                  type="button"
                  onClick={() => open(entry)}
                  className="w-full rounded-lg px-3 py-2 text-left text-xs text-text-primary hover:bg-dark-700"
                >
                  {entry.label}
                  <span className="block text-text-muted">{SETTINGS_GROUPS.find(g => g.id === entry.group)?.label}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="space-y-0.5">
            {groups.map(g => (
              <li key={g.id}>
                <button
                  type="button"
                  onClick={() => { setFound(null); onGroupChange(g.id); }}
                  aria-current={g.id === current ? 'page' : undefined}
                  className={`w-full rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                    g.id === current ? 'bg-select text-text-primary' : 'text-text-secondary hover:bg-dark-700 hover:text-text-primary'
                  }`}
                >
                  {g.label}
                </button>
              </li>
            ))}
          </ul>
        )}
      </nav>

      <section aria-label={title} className="min-w-0 flex-1 space-y-6">
        <h2 className="text-lg font-semibold text-text-primary">{title}</h2>
        {current === 'general' && (
          <GeneralGroup showDeveloper={showDeveloper} onShowDeveloper={setShowDeveloper} onRunSetup={onRunSetup} />
        )}
        {current === 'account' && <AccountSettings hasBar={hasBar} />}
        {current === 'workday' && <WorkdaySettings />}
        {current === 'devices' && <DeviceSettings />}
        {current === 'data' && <DataSettings />}
        {current === 'developer' && <DeveloperSettings />}
      </section>
    </div>
  );
};

/** General (S19): one row per setting, in the mockup's order. */
const GeneralGroup: React.FC<{ showDeveloper: boolean; onShowDeveloper: (value: boolean) => void; onRunSetup: () => void }> = ({
  showDeveloper,
  onShowDeveloper,
  onRunSetup
}) => (
  <SettingsList label="General">
    <LaunchAtLoginSetting />
    <CloseToTraySetting />
    <ShortcutSettings />
    <UpdateCheckSetting />
    <SettingRow
      title="Set up again"
      description="The first-run questions: account, bar, your day."
      control={<SettingButton onClick={onRunSetup}>Run setup</SettingButton>}
    />
    <SettingRow
      title="Show developer tools"
      description="The display debugger, test notifications, logs: a Developer group below Data."
      control={<SettingSwitch label="Show developer tools" checked={showDeveloper} onChange={onShowDeveloper} />}
    />
  </SettingsList>
);
