/**
 * AkarPass sync server.
 *
 * Stores accounts (email + scrypt hash) and vaults that were already encrypted
 * on the client. It never receives a master password or a vault key.
 * Request bodies are never logged.
 */
import http from "node:http";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import pg from "pg";

const PORT = Number(process.env.PORT ?? 3020);
const HOST = process.env.HOST ?? "127.0.0.1";
const SESSION_DAYS = 90;
const MAX_VAULT_BYTES = 4 * 1024 * 1024;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_USER_BYTES = 8 * 1024 * 1024;
const MAX_VAULTS = 10;
/** New data is refused past this size, so sign-up abuse cannot fill the disk. */
const MAX_DB_BYTES = Number(process.env.MAX_DB_MB ?? 500) * 1024 * 1024;
const ORIGINS = new Set((process.env.ALLOWED_ORIGINS ??
  "http://tauri.localhost,https://tauri.localhost,tauri://localhost").split(","));

// Without DATABASE_URL, pg uses PGHOST/PGUSER/PGDATABASE (peer auth over the socket).
const pool = new pg.Pool({
  ...(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {}),
  max: 10, connectionTimeoutMillis: 5000, statement_timeout: 10_000,
});
pool.on("error", (e) => console.error("pg pool:", e.message));

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ── Password hashing (scrypt, 64 MiB; at most 4 at once) ─────────────────────
const scryptAsync = promisify(scrypt);
const KDF = { N: 65536, r: 8, p: 2, maxmem: 128 * 1024 * 1024 };
let running = 0;
const waiting = [];
async function kdf(password, salt) {
  if (running >= 4) {
    if (waiting.length >= 50) throw new HttpError(503, "Server is busy. Try again in a moment.");
    await new Promise((r) => waiting.push(r)); // the finishing call hands over its slot
  } else running++;
  try { return await scryptAsync(password.normalize("NFKC"), salt, 32, KDF); }
  finally { const next = waiting.shift(); if (next) next(); else running--; }
}
async function hashPassword(password) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64")}$${(await kdf(password, salt)).toString("base64")}`;
}
const DUMMY = `scrypt$${randomBytes(16).toString("base64")}$${randomBytes(32).toString("base64")}`;
async function verifyPassword(password, stored) {
  const [, salt, hash] = stored.split("$");
  return timingSafeEqual(await kdf(password, Buffer.from(salt, "base64")), Buffer.from(hash, "base64"));
}

// ── Rate limiting (fixed window, in memory) ──────────────────────────────────
const buckets = new Map();
function limit(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset <= now) buckets.set(key, (b = { n: 0, reset: now + windowMs }));
  if (++b.n > max) throw new HttpError(429, "Too many attempts. Please wait and try again.");
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k);
}, 60_000).unref();
setInterval(() => {
  pool.query("DELETE FROM sessions WHERE expires_at < now()").catch((e) => console.error("cleanup:", e.message));
}, 3_600_000).unref();

// ── Helpers ──────────────────────────────────────────────────────────────────
const sha256 = (s) => createHash("sha256").update(s).digest();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "Expected JSON.");
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    if ((size += c.length) > MAX_BODY_BYTES) throw new HttpError(413, "Vault is too large.");
    chunks.push(c);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new HttpError(400, "Invalid JSON."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Invalid JSON.");
  return body;
}
function credentials(body) {
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const { password } = body;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Enter a valid email address.");
  if (typeof password !== "string" || password.length < 1 || password.length > 256) throw new HttpError(400, "Enter a password.");
  return { email, password };
}
async function newSession(user) {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))",
    [sha256(token), user.id, SESSION_DAYS]);
  return { token, user: { id: user.id, email: user.email } };
}
async function requireUser(req) {
  const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "");
  if (!m) throw new HttpError(401, "Not signed in.");
  const tokenHash = sha256(m[1]);
  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.password_hash, s.expires_at < now() + interval '60 days' AS stale
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`, [tokenHash]);
  if (!rows[0]) throw new HttpError(401, "Session expired. Sign in again.");
  if (rows[0].stale) await pool.query(
    "UPDATE sessions SET expires_at = now() + make_interval(days => $2) WHERE token_hash = $1", [tokenHash, SESSION_DAYS]);
  return { ...rows[0], tokenHash };
}
const toVault = (r) => ({
  id: r.id, name: r.name, encryptedPayload: r.encrypted_payload,
  version: r.version, updatedAt: r.updated_at.toISOString(),
});

// ── Routes ───────────────────────────────────────────────────────────────────
async function route(req, path, ip) {
  const key = `${req.method} ${path}`;
  if (key === "GET /v1/health") { await pool.query("SELECT 1"); return { ok: true }; }

  if (key === "POST /v1/signup") {
    limit(`signup:${ip}`, 5, 3_600_000);
    const { email, password } = credentials(await readJson(req));
    if (password.length < 10) throw new HttpError(400, "Use an account password of at least 10 characters.");
    const hash = await hashPassword(password);
    const { rows } = await pool.query(
      "INSERT INTO users (email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING id, email",
      [email, hash]);
    if (!rows[0]) throw new HttpError(409, "This email is already registered. Sign in instead.");
    return newSession(rows[0]);
  }
  if (key === "POST /v1/signin") {
    limit(`signin-ip:${ip}`, 30, 900_000);
    const { email, password } = credentials(await readJson(req));
    limit(`signin:${ip}:${email}`, 10, 900_000);
    const { rows } = await pool.query("SELECT id, email, password_hash FROM users WHERE email = $1", [email]);
    const ok = await verifyPassword(password, rows[0]?.password_hash ?? DUMMY);
    if (!rows[0] || !ok) throw new HttpError(401, "Wrong email or password.");
    return newSession(rows[0]);
  }

  limit(`api:${ip}`, 240, 60_000);
  const user = await requireUser(req);

  if (key === "POST /v1/signout") {
    await pool.query("DELETE FROM sessions WHERE token_hash = $1", [user.tokenHash]);
    return { ok: true };
  }
  if (key === "GET /v1/session") return { user: { id: user.id, email: user.email } };
  if (key === "DELETE /v1/account") {
    limit(`delete:${user.id}`, 5, 900_000);
    const { password } = await readJson(req);
    if (typeof password !== "string" || !(await verifyPassword(password, user.password_hash))) throw new HttpError(403, "Wrong password.");
    await pool.query("DELETE FROM users WHERE id = $1", [user.id]);
    return { ok: true };
  }
  if (key === "GET /v1/vaults") {
    const { rows } = await pool.query("SELECT * FROM vaults WHERE user_id = $1 ORDER BY created_at", [user.id]);
    return { vaults: rows.map(toVault) };
  }

  const m = /^\/v1\/vaults\/([^/]+)$/.exec(path);
  if (m && UUID.test(m[1])) {
    const id = m[1].toLowerCase();
    if (req.method === "GET") {
      const { rows } = await pool.query("SELECT * FROM vaults WHERE id = $1 AND user_id = $2", [id, user.id]);
      if (!rows[0]) throw new HttpError(404, "Vault not found.");
      return toVault(rows[0]);
    }
    if (req.method === "DELETE") {
      const r = await pool.query("DELETE FROM vaults WHERE id = $1 AND user_id = $2", [id, user.id]);
      if (!r.rowCount) throw new HttpError(404, "Vault not found.");
      return { ok: true };
    }
    if (req.method === "PUT") return putVault(req, user, id);
  }
  throw new HttpError(404, "Not found.");
}

async function putVault(req, user, id) {
  const { name, encryptedPayload, updatedAt, baseVersion } = await readJson(req);
  if (typeof name !== "string" || !name || name.length > 200) throw new HttpError(400, "Invalid vault name.");
  if (typeof encryptedPayload !== "string" || !encryptedPayload) throw new HttpError(400, "Invalid payload.");
  const bytes = Buffer.byteLength(encryptedPayload);
  if (bytes > MAX_VAULT_BYTES) throw new HttpError(413, "Vault is too large.");
  const ts = Date.parse(updatedAt);
  if (typeof updatedAt !== "string" || Number.isNaN(ts)) throw new HttpError(400, "Invalid timestamp.");
  if (!Number.isInteger(baseVersion) || baseVersion < 0) throw new HttpError(400, "Invalid version.");
  // A client clock far in the future must not win every later conflict.
  const when = new Date(Math.min(ts, Date.now() + 300_000));

  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [user.id]); // one writer per account
    const { rows: [use] } = await db.query(
      `SELECT count(*)::int AS n, coalesce(sum(octet_length(encrypted_payload)), 0)::bigint AS bytes,
              pg_database_size(current_database()) AS db
         FROM vaults WHERE user_id = $1 AND id <> $2`, [user.id, id]);
    if (use.n >= MAX_VAULTS || Number(use.bytes) + bytes > MAX_USER_BYTES) throw new HttpError(413, "Account storage limit reached.");
    if (Number(use.db) > MAX_DB_BYTES) { console.error("database size limit reached"); throw new HttpError(507, "Sync storage is full. Your vault is still saved on this device."); }
    const { rows } = baseVersion === 0
      ? await db.query(
          `INSERT INTO vaults (id, user_id, name, encrypted_payload, updated_at) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (id) DO NOTHING RETURNING version, updated_at`, [id, user.id, name, encryptedPayload, when])
      : await db.query(
          `UPDATE vaults SET name = $3, encrypted_payload = $4, updated_at = $5, version = version + 1
            WHERE id = $1 AND user_id = $2 AND version = $6 RETURNING version, updated_at`,
          [id, user.id, name, encryptedPayload, when, baseVersion]);
    if (!rows[0]) throw new HttpError(409, "The vault changed on another device. Sync again.");
    await db.query("COMMIT");
    return { version: rows[0].version, updatedAt: rows[0].updated_at.toISOString() };
  } catch (e) {
    await db.query("ROLLBACK").catch(() => {});
    throw e;
  } finally { db.release(); }
}

// ── HTTP ─────────────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const headers = {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", Vary: "Origin",
  };
  const { origin } = req.headers;
  if (origin && ORIGINS.has(origin)) Object.assign(headers, {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
  });
  if (req.method === "OPTIONS") { res.writeHead(204, headers).end(); return; }
  let status = 200, body;
  try {
    // Set by our reverse proxy; the port only listens on localhost.
    const ip = String(req.headers["x-real-ip"] ?? req.socket.remoteAddress);
    body = await route(req, req.url.split("?")[0], ip);
  } catch (e) {
    if (e instanceof HttpError) { status = e.status; body = { error: e.message }; }
    else { console.error(req.method, "failed:", e.message); status = 500; body = { error: "Server error. Try again later." }; }
  }
  if (status === 413 || status === 415) headers.Connection = "close";
  if (!res.destroyed) res.writeHead(status, headers).end(JSON.stringify(body));
});
server.requestTimeout = 60_000;
server.headersTimeout = 15_000;
server.listen(PORT, HOST, () => console.log(`akarpass-server on ${HOST}:${PORT}`));
process.on("SIGTERM", () => { server.close(() => pool.end().then(() => process.exit(0))); setTimeout(() => process.exit(0), 5000).unref(); });
