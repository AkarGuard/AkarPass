// End-to-end check against a running server: node packages/sync/test/e2e.mjs [apiUrl]
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { encryptVault, decryptVault } from "../../crypto/dist/index.js";
import * as sync from "../dist/index.js";

const ls = new Map();
globalThis.localStorage = new Proxy({
  getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k),
}, { ownKeys: () => [...ls.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
const device = () => {
  const m = new Map();
  return { saveVault: async (v) => void m.set(v.id, structuredClone(v)), loadVault: async (id) => structuredClone(m.get(id) ?? null), listVaults: async () => [...m.values()] };
};
const api = process.argv[2] ?? sync.DEFAULT_API_URL;
sync.configureApi(api);
const call = (method, path, body, token) => fetch(api + path, { method, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) });
const mail = () => `e2e-${randomBytes(6).toString("hex")}@example.invalid`;
const pw = randomBytes(12).toString("hex"), master = "correct horse", id = randomUUID();
const accounts = [];
const save = async (dev, text, at) => dev.saveVault({ id, name: "Personal", payload: await encryptVault(master, text), lastSyncedAt: null, dirty: true, updatedAt: at });
const open = async (dev) => decryptVault(master, (await dev.loadVault(id)).payload);

try {
  const alice = mail();
  ls.set("sb-old-auth-token", "x");
  assert.match((await sync.signUp(alice, "short")).error, /10 characters/);
  assert.deepEqual(await sync.signUp(alice, pw), {});
  accounts.push(sync.getAccountSession().token);
  assert.equal(ls.has("sb-old-auth-token"), false);
  assert.match((await sync.signUp(alice, pw)).error, /already registered/);

  const A = device(), B = device(), t0 = Date.now() - 60_000;
  await save(A, '{"v":1}', new Date(t0).toISOString());
  assert.equal((await sync.syncVault(id, A)).status, "pushed");
  assert.equal((await sync.syncVault(id, A)).status, "up-to-date");
  assert.equal(await sync.pullRemoteVaults(B), 1);
  assert.equal(await open(B), '{"v":1}');
  await save(B, '{"v":2}', new Date(t0 + 1000).toISOString());
  assert.equal((await sync.syncVault(id, B)).status, "pushed");
  assert.equal((await sync.syncVault(id, A)).status, "pulled");
  assert.equal(await open(A), '{"v":2}');
  // large vault (about 3 MB) and stale version
  const tok = accounts[0], put = (v, size = 10) => call("PUT", `/v1/vaults/${id}`, { name: "Personal", encryptedPayload: JSON.stringify("x".repeat(size)), updatedAt: new Date().toISOString(), baseVersion: v }, tok);
  assert.equal((await put(1)).status, 409);
  assert.equal((await put(2, 3_000_000)).status, 200);
  assert.equal((await put(3, 4_500_000)).status, 413);

  await sync.signOut();
  assert.equal((await call("GET", "/v1/session", null, tok)).status, 401);
  assert.match((await sync.signIn(alice, "wrong-password")).error, /Wrong email/);
  assert.deepEqual(await sync.signIn(alice.toUpperCase(), pw), {});
  accounts[0] = sync.getAccountSession().token;

  // another account can neither read, overwrite nor delete the vault
  ls.clear();
  assert.deepEqual(await sync.signUp(mail(), pw), {});
  const bob = sync.getAccountSession().token; accounts.push(bob);
  assert.equal((await call("GET", `/v1/vaults/${id}`, null, bob)).status, 404);
  assert.equal((await call("DELETE", `/v1/vaults/${id}`, null, bob)).status, 404);
  assert.equal((await sync.syncVault(id, A)).status, "error");
  assert.equal((await call("GET", "/v1/vaults", null, bob).then((r) => r.json())).vaults.length, 0);
  assert.equal((await call("GET", "/v1/vaults")).status, 401);
  assert.equal((await call("DELETE", "/v1/account", { password: "nope" }, bob)).status, 403);
  console.log("all checks passed");
} finally {
  for (const t of accounts) console.log("cleanup", (await call("DELETE", "/v1/account", { password: pw }, t)).status);
}
