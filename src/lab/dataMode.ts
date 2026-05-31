import { runtimeConfig } from './runtimeConfig';

const env = (import.meta as ImportMeta & {
  env?: {
    VITE_GL_DATA?: string;
    VITE_GL_HUB_PRESENCE?: string;
    VITE_GL_HUB_ROUTE?: string;
  };
}).env;

export const LAB_DATA_MODE = runtimeConfig.dataMode ?? env?.VITE_GL_DATA ?? 'mock';
export const LAB_SERVICE_MODE = LAB_DATA_MODE === 'service';
export const LAB_HUB_PRESENCE = runtimeConfig.hubPresence ?? ((env?.VITE_GL_HUB_PRESENCE ?? '') === '1');
export const LAB_HUB_ROUTE = runtimeConfig.hubRoute ?? ((env?.VITE_GL_HUB_ROUTE ?? '') === '1');
export const LAB_SELF_PEER_ID = runtimeConfig.selfPeerId ?? null;
