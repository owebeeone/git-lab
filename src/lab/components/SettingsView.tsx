import { GripTextarea, useGrip } from '@owebeeone/grip-react';
import {
  THEME, THEME_TAP,
  UI_SCALE, UI_SCALE_TAP,
  FILE_IGNORE_ENABLED, FILE_IGNORE_ENABLED_TAP,
  FILE_IGNORE_PATTERNS, FILE_IGNORE_PATTERNS_TAP,
  FILE_IGNORE_TEXT, FILE_IGNORE_TEXT_TAP,
} from '../grips';
import type { ThemeId, UiScaleId } from '../types';
import { LAB_SERVICE_MODE } from '../dataMode';
import { DEFAULT_FILE_IGNORE_PATTERNS, ignoreText, parseIgnoreText } from '../ignoreFilter';
import { updateServiceSettings } from '../serviceClient/settings';

const THEMES: { id: ThemeId; label: string }[] = [
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
];

const UI_SCALES: { id: UiScaleId; label: string }[] = [
  { id: 'compact', label: 'Compact' },
  { id: 'standard', label: 'Standard' },
  { id: 'large', label: 'Large' },
];

export default function SettingsView() {
  const theme = useGrip(THEME) ?? 'dark';
  const themeTap = useGrip(THEME_TAP);
  const uiScale = useGrip(UI_SCALE) ?? 'standard';
  const uiScaleTap = useGrip(UI_SCALE_TAP);
  const ignoreEnabled = useGrip(FILE_IGNORE_ENABLED) ?? true;
  const ignoreEnabledTap = useGrip(FILE_IGNORE_ENABLED_TAP);
  const ignorePatterns = useGrip(FILE_IGNORE_PATTERNS) ?? DEFAULT_FILE_IGNORE_PATTERNS;
  const ignorePatternsTap = useGrip(FILE_IGNORE_PATTERNS_TAP);
  const ignoreTextValue = useGrip(FILE_IGNORE_TEXT) ?? '';
  const ignoreTextTap = useGrip(FILE_IGNORE_TEXT_TAP);

  const persistIgnore = (enabled: boolean, patterns: string[]) => {
    ignoreEnabledTap?.set(enabled);
    ignorePatternsTap?.set(patterns);
    ignoreTextTap?.set(ignoreText(patterns));
    if (LAB_SERVICE_MODE) {
      void updateServiceSettings({ fileIgnore: { enabled, patterns } }).catch(() => undefined);
    }
  };

  const saveIgnoreText = () => {
    persistIgnore(ignoreEnabled, parseIgnoreText(ignoreTextValue));
  };

  return (
    <section className="view">
      <div className="settings-group">
        <h3>Theme</h3>
        <div className="segmented">
          {THEMES.map((t) => (
            <button
              key={t.id}
              className={theme === t.id ? 'active' : ''}
              onClick={() => themeTap?.set(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="settings-group">
        <h3>UI Scale</h3>
        <div className="segmented">
          {UI_SCALES.map((t) => (
            <button
              key={t.id}
              className={uiScale === t.id ? 'active' : ''}
              onClick={() => uiScaleTap?.set(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="settings-group wide">
        <h3>File Filters</h3>
        <label className="setting-check">
          <input
            type="checkbox"
            checked={ignoreEnabled}
            onChange={() => persistIgnore(!ignoreEnabled, ignorePatterns)}
          />
          Hide generated and noisy paths
        </label>
        <p className="muted settings-note">
          One pattern per line. Plain names match any path segment; slash patterns match the full workspace path.
        </p>
        <GripTextarea
          grip={FILE_IGNORE_TEXT}
          tapGrip={FILE_IGNORE_TEXT_TAP}
          className="settings-textarea"
          spellCheck={false}
        />
        <div className="settings-actions">
          <button className="ghost" onClick={() => persistIgnore(true, DEFAULT_FILE_IGNORE_PATTERNS)}>Use default</button>
          <button className="primary" onClick={saveIgnoreText}>Save filters</button>
        </div>
      </div>
    </section>
  );
}
