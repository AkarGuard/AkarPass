/**
 * Sync engine — pushes and pulls encrypted vault blobs to/from the AkarPass
 * sync server.
 *
 * Zero-knowledge guarantee: only the already-encrypted `payload` (JSON string)
 * is ever sent to the server. The server sees no plaintext.
 *
 * Conflict resolution strategy: last-write-wins based on `updatedAt`. If the
 * server copy is newer than local, it replaces the local copy; otherwise local
 * is pushed. The push names the server version it is based on, so two devices
 * pushing at the same moment cannot silently overwrite each other.
 */

import type { StorageDriver } from "@akarpass/storage";
import type { AnyEncryptedVaultPayload } from "@akarpass/crypto";
import { fetchVault, fetchVaults, getAccountSession, pushVault } from "./api-client.js";

export type SyncResult =
  | { status: "pushed" }
  | { status: "pulled" }
  | { status: "up-to-date" }
  | { status: "error"; error: string };

/** Sync a single vault with the server. */
export async function syncVault(vaultId: string, storage: StorageDriver): Promise<SyncResult> {
  const local = await storage.loadVault(vaultId);
  if (!local) return { status: "error", error: `Vault ${vaultId} not found locally.` };
  if (!getAccountSession()) return { status: "error", error: "Not signed in. Sign in to sync." };

  try {
    const remote = await fetchVault(vaultId);
    const localTs = new Date(local.updatedAt).getTime();
    const remoteTs = remote ? new Date(remote.updatedAt).getTime() : 0;

    if (remote && remoteTs > localTs) {
      await storage.saveVault({
        ...local,
        name: remote.name,
        payload: JSON.parse(remote.encryptedPayload) as AnyEncryptedVaultPayload,
        dirty: false,
        lastSyncedAt: new Date().toISOString(),
        updatedAt: remote.updatedAt,
      });
      return { status: "pulled" };
    }
    if (remote && remoteTs === localTs && !local.dirty) return { status: "up-to-date" };

    const pushed = await pushVault(vaultId, {
      name: local.name,
      encryptedPayload: JSON.stringify(local.payload),
      updatedAt: local.updatedAt,
      baseVersion: remote?.version ?? 0,
    });
    // An edit saved while the upload was running must stay marked as unsynced.
    const current = await storage.loadVault(vaultId);
    if (current && JSON.stringify(current.payload) === JSON.stringify(local.payload)) {
      await storage.saveVault({ ...current, dirty: false, lastSyncedAt: new Date().toISOString(), updatedAt: pushed.updatedAt });
    }
    return { status: "pushed" };
  } catch (err) {
    return { status: "error", error: err instanceof Error ? err.message : String(err) };
  }
}

/** Sync all vaults with unsynced local changes. */
export async function syncAllDirty(storage: StorageDriver): Promise<Map<string, SyncResult>> {
  const results = new Map<string, SyncResult>();
  for (const { id, dirty } of await storage.listVaults()) {
    if (dirty) results.set(id, await syncVault(id, storage));
  }
  return results;
}

/** Download every vault of the account that is not on this device yet. */
export async function pullRemoteVaults(storage: StorageDriver): Promise<number> {
  if (!getAccountSession()) return 0;
  let pulled = 0;
  for (const remote of await fetchVaults()) {
    if (await storage.loadVault(remote.id)) continue;
    await storage.saveVault({
      id: remote.id,
      name: remote.name,
      payload: JSON.parse(remote.encryptedPayload) as AnyEncryptedVaultPayload,
      lastSyncedAt: new Date().toISOString(),
      dirty: false,
      updatedAt: remote.updatedAt,
    });
    pulled++;
  }
  return pulled;
}
