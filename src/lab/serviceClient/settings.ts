import { defaultServiceClient } from './client';

export interface FileIgnorePayload {
  enabled: boolean;
  patterns: string[];
}

export interface SettingsPayload {
  fileIgnore: FileIgnorePayload;
}

export async function updateServiceSettings(payload: Partial<SettingsPayload>): Promise<SettingsPayload> {
  const response = await defaultServiceClient.request('settings.update', payload as Record<string, unknown>);
  return response.payload as unknown as SettingsPayload;
}
