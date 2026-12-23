export { syncVault, syncAllDirty, pullRemoteVaults } from "./sync-engine.js";
export type { SyncResult } from "./sync-engine.js";
export {
  DEFAULT_API_URL,
  ApiError,
  configureApi,
  getAccountSession,
  signIn,
  signUp,
  signOut,
} from "./api-client.js";
export type { AccountSession, RemoteVault } from "./api-client.js";
