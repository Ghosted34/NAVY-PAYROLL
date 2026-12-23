"use strict";
// The browser cannot send the login token when it opens a page, so signing in
// also sets this cookie. It only opens page files (middware/pageGate.js): it is
// signed with a different key, so it is no use as a login token.
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const config = require("../config");

const NAME = "np_page";
const KEY = crypto.createHmac("sha256", String(config.jwt.secret)).update("page files").digest();

function setFrom(req, res, payload, seconds = 24 * 3600) {
  const { user_id, current_class, mfa, mfa_at } = payload;
  const value = jwt.sign({ user_id, current_class, mfa, mfa_at }, KEY, { expiresIn: seconds });
  res.cookie(NAME, value, { httpOnly: true, sameSite: "lax", secure: !!req.secure, maxAge: seconds * 1000, path: "/" });
}
const clear = (res) => res.clearCookie(NAME, { path: "/" });
function read(req) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === NAME) {
      try { return jwt.verify(part.slice(i + 1).trim(), KEY); } catch { return null; }
    }
  }
  return null;
}
module.exports = { setFrom, clear, read, NAME };
