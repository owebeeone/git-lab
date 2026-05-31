import { createAsyncMultiTap, type Tap } from '@owebeeone/grip-react';
import {
  FILE_IGNORE_ENABLED,
  FILE_IGNORE_PATTERNS,
  FILE_IGNORE_TEXT,
} from '../grips';
import { defaultServiceClient, type ServiceClient } from '../serviceClient/client.ts';
import type { SettingsPayload } from '../serviceClient/settings.ts';
import { ignoreText, normalizePatterns } from '../ignoreFilter';
import { SERVICE_STREAM_RETRY } from './retry';

type SettingsOuts = {
  fileIgnoreEnabled: typeof FILE_IGNORE_ENABLED;
  fileIgnorePatterns: typeof FILE_IGNORE_PATTERNS;
  fileIgnoreText: typeof FILE_IGNORE_TEXT;
};

export function createServiceSettingsTap(client: ServiceClient = defaultServiceClient): Tap {
  return createAsyncMultiTap<SettingsOuts, SettingsPayload>({
    provides: [FILE_IGNORE_ENABLED, FILE_IGNORE_PATTERNS, FILE_IGNORE_TEXT],
    requestKeyOf: () => 'settings.get',
    fetcher: async (_params, signal) => {
      const response = await client.request('settings.get', {}, signal);
      return response.payload as unknown as SettingsPayload;
    },
    mapResult: (_params, result) => {
      const patterns = normalizePatterns(result.fileIgnore?.patterns ?? []);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const values = new Map<any, any>();
      values.set(FILE_IGNORE_ENABLED, result.fileIgnore?.enabled ?? true);
      values.set(FILE_IGNORE_PATTERNS, patterns);
      values.set(FILE_IGNORE_TEXT, ignoreText(patterns));
      return values;
    },
    initialState: [
      [FILE_IGNORE_ENABLED, true],
      [FILE_IGNORE_PATTERNS, FILE_IGNORE_PATTERNS.defaultValue!],
      [FILE_IGNORE_TEXT, FILE_IGNORE_TEXT.defaultValue!],
    ],
    cacheTtlMs: 10_000,
    retry: SERVICE_STREAM_RETRY,
  }) as unknown as Tap;
}
