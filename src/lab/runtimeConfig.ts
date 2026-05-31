export interface GripLabRuntimeConfig {
  dataMode?: string;
  serviceUrl?: string;
  hubRoute?: boolean;
  hubPresence?: boolean;
  selfPeerId?: string;
  fileIgnore?: {
    enabled?: boolean;
    patterns?: string[];
  };
}

type RuntimeGlobal = typeof globalThis & {
  __GRIPLAB_RUNTIME__?: GripLabRuntimeConfig;
};

export const runtimeConfig: GripLabRuntimeConfig = (globalThis as RuntimeGlobal).__GRIPLAB_RUNTIME__ ?? {};
