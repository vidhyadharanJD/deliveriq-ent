/* Authentication: bcrypt passwords, JWT in an httpOnly cookie, role guards, CSRF header check. */
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('./config');
const db = require('./db');
const { HttpError, forbidden } = require('./util');

const COOKIE = 'diq_session';

function sign(user, via) {
  const claims = { uid: user.id, pv: (user.password_hash || '').slice(-8) };
  if (via) claims.via = via;              // 'zoho' / 'face' = signed in without the DeliverIQ password
  return jwt.sign(claims, config.jwtSecret, { expiresIn: `${config.sessionHours}h` });
}

function setCookie(res, token) {
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, maxAge: config.sessionHours * 3600 * 1000, path: '/',
  });
}

/* Loads req.user from the cookie (if valid). Password changes invalidate old sessions via the 'pv' claim. */
async function loadUser(req, res, next) {
  const tok = req.cookies && req.cookies[COOKIE];
  if (!tok) return next();
  try {
    const p = jwt.verify(tok, config.jwtSecret);
    const u = await db.read((c) => c.one('SELECT * FROM users WHERE id = :id AND is_active = 1', { id: p.uid }));
    if (u && (u.password_hash || '').slice(-8) === p.pv) {
      delete u.password_hash;
      if (p.via === 'zoho' || p.via === 'face') { u.via = p.via; u.must_change_pw = 0; }   // Zoho / face sign-in: no forced password change
      req.user = u;
      req.user.teamIds = await db.read((c) => c.query('SELECT team_id FROM team_members WHERE user_id = :u', { u: u.id }))
        .then((r) => r.map((x) => x.team_id));
    }
  } catch (e) { /* expired / tampered -> anonymous */ }
  return next();
}

/* Mutating requests must carry the X-DIQ header: browsers cannot add it cross-site, which blocks CSRF. */
function csrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-DIQ') !== '1') return next(new HttpError(403, 'Missing request header.'));
  return next();
}

function requireUser(req, res, next) {
  if (!req.user) return next(new HttpError(401, 'Please sign in.'));
  if (req.user.must_change_pw && !req.path.startsWith('/auth/')) return next(new HttpError(428, 'Please set a new password first.'));
  return next();
}

const roles = (...allowed) => (req, res, next) => (allowed.includes(req.user.role_code) ? next() : next(forbidden()));

async function hashPassword(pw) { return bcrypt.hash(pw, 10); }
async function checkPassword(pw, hash) { return bcrypt.compare(pw || '', hash || ''); }
function passwordProblem(pw) {
  if (!pw || pw.length < 8) return 'Password must be at least 8 characters.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Password must contain letters and numbers.';
  return null;
}
function tempPassword() {
  return 'Piq@' + require('crypto').randomBytes(3).toString('hex') + '9';
}

/* simple in-memory login throttle: 8 failures / 15 min per email+ip */
const fails = new Map();
function throttled(key) {
  const f = fails.get(key);
  return f && f.n >= 8 && Date.now() - f.t < 15 * 60 * 1000;
}
function failed(key) { const f = fails.get(key) || { n: 0, t: Date.now() }; f.n += 1; f.t = Date.now(); fails.set(key, f); }
function cleared(key) { fails.delete(key); }

module.exports = {
  COOKIE, sign, setCookie, loadUser, csrf, requireUser, roles, hashPassword, checkPassword, passwordProblem, tempPassword,
  throttled, failed, cleared,
};
