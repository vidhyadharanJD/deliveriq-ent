/* "Sign in with Zoho" (OpenID Connect, Zoho Accounts). Mounted under /api/auth.
   Zoho only proves who the person is; DeliverIQ decides access: the verified email must belong to the allowed
   domain AND to an active DeliverIQ user (HR adds people and sets their role). Unknown people are refused.
   Security: state + nonce + PKCE in a short-lived signed cookie, ID token signature checked against Zoho's keys
   (RS256, Node crypto - no extra packages), audience/issuer/expiry/nonce checked, email_verified required,
   the Zoho user id (sub) is bound to the DeliverIQ user on first use and must match afterwards. */
const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('../db');
const A = require('../auth');
const { h, now, log } = require('../util');

const router = express.Router();
const FLOW_COOKIE = 'diq_zoho';
const ZOHO_SERVER = /^https:\/\/accounts\.zoho\.(com|in|eu|com\.au|jp|ca|sa|uk|com\.cn)$/;
const b64url = (buf) => buf.toString('base64url');

/* Zoho answers with the user's data centre (accounts-server). Only real Zoho account servers are trusted. */
function accountsServer(v, cfg) {
  const s = String(v || 'https://accounts.zoho.com').replace(/\/+$/, '');
  if (ZOHO_SERVER.test(s) || (cfg.testServer && s === cfg.testServer)) return s;
  return null;
}

const keyCache = new Map();   // server -> { at, keys }
async function zohoKey(server, kid) {
  let e = keyCache.get(server);
  if (!e || Date.now() - e.at > 3600e3 || !e.keys.some((k) => k.kid === kid)) {
    const r = await fetch(`${server}/oauth/v2/keys`);
    if (!r.ok) throw new Error(`Zoho keys: HTTP ${r.status}`);
    e = { at: Date.now(), keys: (await r.json()).keys || [] };
    keyCache.set(server, e);
  }
  const jwk = e.keys.find((k) => k.kid === kid);
  if (!jwk) throw new Error('Zoho signing key not found');
  return crypto.createPublicKey({ key: jwk, format: 'jwk' });
}

const fail = (res, code) => res.redirect(302, `/?zerr=${encodeURIComponent(code)}`);

router.get('/zoho/start', (req, res) => {
  const cfg = config.zoho();
  if (!cfg) return res.status(404).json({ error: 'Zoho sign-in is not set up.' });
  const state = b64url(crypto.randomBytes(18));
  const nonce = b64url(crypto.randomBytes(18));
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const flow = jwt.sign({ state, nonce, verifier }, config.jwtSecret, { expiresIn: '10m' });
  res.cookie(FLOW_COOKIE, flow, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, maxAge: 600e3, path: '/api/auth/zoho' });
  const q = new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, scope: 'openid email profile', redirect_uri: cfg.redirectUri,
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'online',
  });
  return res.redirect(302, `${cfg.startServer}/oauth/v2/auth?${q}`);
});

router.get('/zoho/callback', h(async (req, res) => {
  const cfg = config.zoho();
  if (!cfg) return fail(res, 'off');
  const flowTok = req.cookies && req.cookies[FLOW_COOKIE];
  res.clearCookie(FLOW_COOKIE, { path: '/api/auth/zoho' });
  if (req.query.error) return fail(res, 'denied');
  let flow;
  try { flow = jwt.verify(flowTok || '', config.jwtSecret); } catch (e) { return fail(res, 'expired'); }
  const st = String(req.query.state || '');
  if (!st || st.length !== flow.state.length || !crypto.timingSafeEqual(Buffer.from(st), Buffer.from(flow.state))) return fail(res, 'expired');
  const server = accountsServer(req.query['accounts-server'], cfg);
  if (!server || !req.query.code) return fail(res, 'zoho');

  let claims;
  try {
    const tr = await fetch(`${server}/oauth/v2/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: String(req.query.code), client_id: cfg.clientId,
        client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri, code_verifier: flow.verifier }),
    });
    const tj = await tr.json().catch(() => ({}));
    if (!tr.ok || !tj.id_token) throw new Error(`token exchange failed: ${tj.error || tr.status}`);
    const head = jwt.decode(tj.id_token, { complete: true });
    if (!head || !head.header || head.header.alg !== 'RS256') throw new Error('unexpected ID token');
    const key = await zohoKey(server, head.header.kid);
    claims = jwt.verify(tj.id_token, key, {
      algorithms: ['RS256'], audience: cfg.clientId, issuer: [server, server.replace(/^https:\/\//, '')], clockTolerance: 60,
    });
    if (claims.nonce !== flow.nonce) throw new Error('nonce mismatch');
  } catch (e) {
    console.error(new Date().toISOString(), 'Zoho sign-in:', e.message);
    return fail(res, 'zoho');
  }

  const email = String(claims.email || '').trim().toLowerCase();
  const verified = claims.email_verified === true || claims.email_verified === 'true';
  if (!email || !verified) return fail(res, 'unverified');
  if (!cfg.domains.includes(email.split('@')[1])) return fail(res, 'domain');
  const sub = String(claims.sub || '');
  const u = await db.read((c) => c.one('SELECT * FROM users WHERE email = :e', { e: email }));
  if (!u) return fail(res, 'notuser');
  if (!u.is_active) return fail(res, 'inactive');
  if (u.zoho_id && u.zoho_id !== sub) return fail(res, 'mismatch');

  await db.tx(async (c) => {
    await c.exec('UPDATE users SET last_login = :t, zoho_id = :z WHERE id = :id', { t: now(), z: sub, id: u.id });
    await log(c, u, 'user', u.id, 'Signed in with Zoho');
  });
  A.setCookie(res, A.sign(u, 'zoho'));
  return res.redirect(302, '/');
}));

module.exports = router;
