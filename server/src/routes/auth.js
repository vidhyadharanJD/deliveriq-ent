const router = require('express').Router();
const db = require('../db');
const A = require('../auth');
const { h, bad, HttpError, str, now, THEMES, companyTheme, log } = require('../util');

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
    theme: u.theme || null, company_theme: await companyTheme(c),
    attendiq: Boolean(require('../config').attendiq()),     // show the Attendance menu
    zoho_linked: Boolean(u.zoho_id), signed_in_with: u.via || 'password',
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

router.use(require('./zoho'));
router.use(require('./face').router);

/* Public: which sign-in options the login page should show. */
router.get('/options', (req, res) => res.json({ zoho: Boolean(require('../config').zoho()), face: Boolean(require('./face').enabled()) }));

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

/* Colour themes. Public: the company default (used by the login page). */
router.get('/theme', h(async (req, res) => {
  res.json({ themes: THEMES, company_theme: await db.read((c) => companyTheme(c)) });
}));

/* My own theme; null / '' = follow the company default. */
router.post('/theme', h(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  const t = req.body.theme ? String(req.body.theme) : null;
  if (t && !THEMES.includes(t)) throw bad('Unknown theme.');
  await db.tx((c) => c.exec('UPDATE users SET theme = :t WHERE id = :id', { t, id: req.user.id }));
  res.json({ ok: true, theme: t });
}));

/* Company default theme: MD / AMD / HR only. */
router.post('/company-theme', h(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  if (!['MD', 'AMD', 'HR'].includes(req.user.role_code)) throw new HttpError(403, 'Only MD, AMD or HR can change the company theme.');
  const t = String(req.body.theme || '');
  if (!THEMES.includes(t)) throw bad('Unknown theme.');
  await db.tx(async (c) => {
    await c.exec("UPDATE app_settings SET setting_value = :v WHERE setting_key = 'company_theme'", { v: t });
    if (!(await c.one("SELECT setting_key FROM app_settings WHERE setting_key = 'company_theme'"))) {
      await c.exec("INSERT INTO app_settings (setting_key, setting_value) VALUES ('company_theme', :v)", { v: t });
    }
    await log(c, req.user, 'settings', 0, `Company theme set to ${t}`);
  });
  res.json({ ok: true, company_theme: t });
}));

router.post('/contact', h(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  await db.tx((c) => c.exec('UPDATE users SET phone = :p WHERE id = :id', { p: str(req.body.phone, 40), id: req.user.id }));
  res.json({ ok: true });
}));

module.exports = { router, ROLE_LABELS };
