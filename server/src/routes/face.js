/* "Sign in with face" via AttendIQ (face engine with a liveness head-turn). Mounted under /api/auth.
   GET  /face/start     -> state cookie (5 min, this browser) -> redirect to ATTENDIQ_URL/face-login?state=...
   (AttendIQ recognises the person, then sends the browser to DeliverIQ /face-callback#t=<pass>)
   POST /face/complete  -> { token }: checks the one-time pass and signs the person in (via:'face').
   Pass: diqf1.<base64url JSON {aud:'deliveriq', sub, email, state, iat, exp, nonce}>.<base64url HMAC-SHA256>
   signed with ATTENDIQ_SSO_SECRET (the same shared secret, different prefix and audience than the aiq1 pass).
   Shown only when ATTENDIQ_URL + ATTENDIQ_SSO_SECRET are set AND ATTENDIQ_FACE_LOGIN=1 (AttendIQ supports it). */
const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('../db');
const A = require('../auth');
const { h, HttpError, now, log } = require('../util');

const router = express.Router();
const FLOW = 'diq_face';
const enabled = () => { const a = config.attendiq(); return a && String(process.env.ATTENDIQ_FACE_LOGIN || '') === '1' ? a : null; };
const used = new Map();                     // nonce -> expiry (this process); the state cookie is single-use as well
setInterval(() => { const t = Date.now(); for (const [k, v] of used) if (v < t) used.delete(k); }, 60000).unref();

router.get('/face/start', (req, res) => {
  const a = enabled();
  if (!a) return res.status(404).json({ error: 'Face sign-in is not set up.' });
  const state = crypto.randomBytes(24).toString('base64url');
  res.cookie(FLOW, jwt.sign({ state }, config.jwtSecret, { expiresIn: '5m' }),
    { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, maxAge: 300e3, path: '/api/auth/face' });
  return res.redirect(302, `${a.url}/face-login?state=${state}`);
});

/* Verify a diqf1 pass. Returns the payload or throws HttpError(401, code). */
function verifyPass(token, secretHex, state) {
  const m = /^diqf1\.([A-Za-z0-9_-]{10,2000})\.([A-Za-z0-9_-]{43})$/.exec(String(token || ''));
  if (!m) throw new HttpError(401, 'bad');
  const want = crypto.createHmac('sha256', Buffer.from(secretHex, 'hex')).update(`diqf1.${m[1]}`).digest();
  const got = Buffer.from(m[2], 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw new HttpError(401, 'bad');
  let p; try { p = JSON.parse(Buffer.from(m[1], 'base64url').toString()); } catch (e) { throw new HttpError(401, 'bad'); }
  const sec = Math.floor(Date.now() / 1000);
  if (!p || p.aud !== 'deliveriq' || !Number.isFinite(Number(p.sub)) || !p.nonce || !(p.exp >= sec) || p.iat > sec + 60 || p.exp - p.iat > 120) throw new HttpError(401, 'expired');
  if (!state || p.state !== state) throw new HttpError(401, 'browser');
  if (used.has(p.nonce)) throw new HttpError(401, 'used');
  used.set(p.nonce, Date.now() + 300e3);
  return p;
}

router.post('/face/complete', h(async (req, res) => {
  const a = enabled();
  if (!a) throw new HttpError(404, 'off');
  const flowTok = req.cookies && req.cookies[FLOW];
  res.clearCookie(FLOW, { path: '/api/auth/face' });
  let state = null;
  try { state = jwt.verify(flowTok || '', config.jwtSecret).state; } catch (e) { /* no / old cookie -> 'browser' below */ }
  const p = verifyPass(req.body && req.body.token, a.secret, state);
  const u = await db.read((c) => c.one('SELECT * FROM users WHERE id = :id', { id: Number(p.sub) }));
  if (!u) throw new HttpError(401, 'notuser');
  if (!u.is_active) throw new HttpError(401, 'inactive');
  if (p.email && String(p.email).toLowerCase() !== String(u.email).toLowerCase()) throw new HttpError(401, 'bad');
  await db.tx(async (c) => {
    await c.exec('UPDATE users SET last_login = :t WHERE id = :id', { t: now(), id: u.id });
    await log(c, u, 'user', u.id, 'Signed in with face (AttendIQ)');
  });
  A.setCookie(res, A.sign(u, 'face'));
  res.json({ ok: true });
}));

module.exports = { router, enabled, verifyPass };
