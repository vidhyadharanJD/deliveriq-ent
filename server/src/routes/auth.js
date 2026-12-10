const router = require('express').Router();
const db = require('../db');
const A = require('../auth');
const { h, bad, HttpError, str, now } = require('../util');

const ROLE_LABELS = { MD: 'Managing Director', AMD: 'AMD', HR: 'Human Resources', PM: 'Project Manager', EMP: 'Employee' };

async function profile(c, u) {
  const teams = await c.query(`SELECT t.id, t.name, t.team_type FROM teams t JOIN team_members m ON m.team_id = t.id
                               WHERE m.user_id = :u ORDER BY t.name`, { u: u.id });
  const rm = u.reporting_manager_id ? await c.one('SELECT id, name FROM users WHERE id = :id', { id: u.reporting_manager_id }) : null;
  const reportees = await c.one('SELECT COUNT(*) AS n FROM users WHERE reporting_manager_id = :u AND is_active = 1', { u: u.id });
  return {
    id: u.id, name: u.name, email: u.email, role: u.role_code, role_label: ROLE_LABELS[u.role_code], designation: u.designation,
    department: u.department, phone: u.phone, employee_code: u.employee_code, must_change_pw: !!u.must_change_pw,
    last_login: u.last_login, teams, reporting_manager: rm, has_reportees: Number(reportees.n) > 0,
  };
}

router.post('/login', h(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const key = `${email}|${req.ip}`;
  if (A.throttled(key)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
  const u = await db.read((c) => c.one('SELECT * FROM users WHERE email = :e', { e: email }));
  if (!u || !u.is_active || !(await A.checkPassword(req.body.password, u.password_hash))) {
    A.failed(key);
    throw new HttpError(401, 'Invalid email or password, or the account is inactive.');
  }
  A.cleared(key);
  await db.tx((c) => c.exec('UPDATE users SET last_login = :t WHERE id = :id', { t: now(), id: u.id }));
  A.setCookie(res, A.sign(u));
  const p = await db.read((c) => profile(c, u));
  res.json({ user: p });
}));

router.post('/logout', (req, res) => { res.clearCookie(A.COOKIE, { path: '/' }); res.json({ ok: true }); });

router.get('/me', h(async (req, res) => {
  if (!req.user) return res.json({ user: null });
  return res.json({ user: await db.read((c) => profile(c, req.user)) });
}));

router.post('/password', h(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  const full = await db.read((c) => c.one('SELECT password_hash FROM users WHERE id = :id', { id: req.user.id }));
  if (!(await A.checkPassword(req.body.current, full.password_hash))) throw bad('Current password is incorrect.');
  const p = A.passwordProblem(req.body.new);
  if (p) throw bad(p);
  if (req.body.new !== req.body.confirm) throw bad('New password and confirmation do not match.');
  const hash = await A.hashPassword(req.body.new);
  await db.tx((c) => c.exec('UPDATE users SET password_hash = :h, must_change_pw = 0 WHERE id = :id', { h: hash, id: req.user.id }));
  A.setCookie(res, A.sign({ id: req.user.id, password_hash: hash }));   // keep this session valid
  res.json({ ok: true });
}));

router.post('/contact', h(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  await db.tx((c) => c.exec('UPDATE users SET phone = :p WHERE id = :id', { p: str(req.body.phone, 40), id: req.user.id }));
  res.json({ ok: true });
}));

module.exports = { router, ROLE_LABELS };
