/**
 * Ends every login a user has when their password changes.
 *
 * Login tokens are signed and valid for hours, so clearing a stored token is
 * not enough. Instead, a token issued before hr_employees.password_changed_at
 * is refused wherever a token is accepted (middware/authentication.js, class
 * login, unlock, live notifications, restore progress).
 *
 * The time is written from this server's clock, the same clock that stamps the
 * tokens, so a database server with a different clock does not matter.
 */

"use strict";

const pool = require("../config/db");

const CACHE_MS = 60 * 1000;
const cache = new Map(); // SERVICE NUMBER -> { changed (seconds), at (ms) }

const keyOf = (userId) => String(userId).trim().toUpperCase();
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** When this user's password last changed (Unix seconds, 0 = never). */
async function changedAt(userId) {
  const key = keyOf(userId);
  const started = Date.now();
  const hit = cache.get(key);
  if (hit && started - hit.at < CACHE_MS) return hit.changed;

  let rows;
  try {
    [rows] = await pool.rawQuery(
      `SELECT UNIX_TIMESTAMP(password_changed_at) AS changed
         FROM \`${pool.getMasterDb()}\`.hr_employees WHERE Empl_ID = ? LIMIT 1`,
      [key],
    );
  } catch (err) {
    if (hit) return hit.changed; // e.g. while a restore replaces the table
    throw err;
  }
  // A password change while we were reading wins over what we read.
  const newer = cache.get(key);
  if (newer && newer.at > started) return newer.changed;
  const changed = Number(rows[0] && rows[0].changed) || 0;
  cache.set(key, { changed, at: Date.now() });
  return changed;
}

/** True when this (already verified) token is older than the password. */
async function isRevoked(decoded) {
  if (!decoded || !decoded.user_id) return false;
  const changed = await changedAt(decoded.user_id);
  // A time in the future can only come from data moved between time zones;
  // honouring it would lock the user out until then.
  if (!changed || changed > nowSeconds()) return false;
  return Number(decoded.iat || 0) < changed;
}

/** Call after saving a new password, with the time written to the row. */
function passwordChanged(userId, changed) {
  cache.set(keyOf(userId), { changed, at: Date.now() + 1 });
  require("../config/sockets").disconnectUser(userId);
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of cache) if (now - v.at > CACHE_MS) cache.delete(k);
}, 10 * 60 * 1000).unref();

module.exports = { isRevoked, passwordChanged, nowSeconds };
