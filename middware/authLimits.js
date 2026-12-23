/**
 * Rate limits for sign in and password reset — by network (IP) address only.
 *
 * Not by service number: service numbers are printed on payslips and are not
 * secret, so a per-service lock could be abused to lock a real member out of
 * their own pay records (a denial of service). Limiting by IP blocks the
 * source of the attempts instead, and leaves everyone else able to sign in.
 *
 * Only failed requests count, except asking for a reset e-mail, where every
 * request counts (each one can send mail).
 *
 * 127.0.0.1 is never limited: behind a proxy that does not pass the real
 * address on, every user looks like 127.0.0.1, and one shared limit would lock
 * everybody out together. (server.js sets "trust proxy" and proxy.js forwards
 * the real address, so ordinary users are limited by their own IP.)
 *
 * Counts are kept in memory and start again when the app restarts.
 */

"use strict";

const { rateLimit, ipKeyGenerator } = require("express-rate-limit");

const MINUTE = 60 * 1000;
const isLoopback = (ip) => !ip || ip === "::1" || /^(::ffff:)?127\./.test(ip);

function tooMany(req, res) {
  const reset = req.rateLimit && req.rateLimit.resetTime;
  const minutes = reset ? Math.max(1, Math.ceil((reset - Date.now()) / MINUTE)) : 15;
  const message = `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
  res.status(429).json({ error: message, message, reason: "rate_limited" });
}

function byIp({ minutes, limit, countAll = false }) {
  return rateLimit({
    windowMs: minutes * MINUTE,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: tooMany,
    skipSuccessfulRequests: !countAll,
    // our own server errors are not the user's failed attempts
    requestWasSuccessful: (req, res) => res.statusCode < 400 || res.statusCode >= 500,
    skip: (req) => isLoopback(req.ip),
    keyGenerator: (req) => ipKeyGenerator(req.ip),
  });
}

module.exports = {
  login: byIp({ minutes: 15, limit: 100 }),
  forgotPassword: byIp({ minutes: 60, limit: 60, countAll: true }),
  // Many officers sign in from one office address; each person also waits a
  // minute between codes (lib/mfa.js)
  mfaEmail: byIp({ minutes: 60, limit: 600, countAll: true }),
  checkOtp: byIp({ minutes: 60, limit: 100 }),
  verifyIdentity: byIp({ minutes: 15, limit: 50 }),
  setPassword: byIp({ minutes: 15, limit: 50 }),
};
