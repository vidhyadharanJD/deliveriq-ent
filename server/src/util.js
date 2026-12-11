/* Shared helpers: errors, validation, audit log, notifications, codes. */
const db = require('./db');

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const bad = (msg) => new HttpError(400, msg);
const forbidden = (msg = 'Your role does not have permission for this.') => new HttpError(403, msg);
const notFound = (msg = 'Not found.') => new HttpError(404, msg);

/* wrap async route handlers */
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const ROLES = ['MD', 'AMD', 'HR', 'PM', 'EMP'];
const EXEC = ['MD', 'AMD'];
const PRIORITIES = ['Critical', 'High', 'Medium', 'Low'];
const TEAM_TYPES = ['Development', 'Code Review', 'Testing', 'Cloud / DevOps', 'Database', 'Support', 'Business Analysis', 'Other'];
const TASK_TYPES = ['Enhancement', 'New Development', 'Bug Fix', 'Change Request', 'Support', 'Report', 'Integration', 'Migration'];
const MODULE_KINDS = ['Implementation', 'Enhancement', 'Change Request', 'Support', 'Migration', 'Other'];

function now() { return new Date(); }
function today() { return db.fmtTs(new Date()).slice(0, 10); }

function str(v, max = 4000) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}
function int(v) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; }
function num(v) { if (v === '' || v === null || v === undefined) return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
function day(v) { const s = str(v, 10); return s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; }
function bool(v) { return v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0; }

const THEMES = ['prowess', 'dark', 'ocean', 'forest', 'royal'];   // must match client/src/themes.js
async function companyTheme(c) {
  const r = await c.one("SELECT setting_value AS v FROM app_settings WHERE setting_key = 'company_theme'");
  return r && THEMES.includes(r.v) ? r.v : 'prowess';
}

async function log(c, user, entityType, entityId, action, details) {
  await c.exec(`INSERT INTO activity (entity_type, entity_id, user_id, action, details, created_at)
                VALUES (:et, :eid, :usr, :action, :details, :at)`,
  { et: entityType, eid: entityId, usr: user ? user.id : null, action: action.slice(0, 200), details: details ? String(details).slice(0, 4000) : null, at: now() });
}

async function notify(c, user, userIds, message, link) {
  const seen = new Set();
  for (const id of userIds || []) {
    if (!id || seen.has(id) || (user && id === user.id)) continue;
    seen.add(id);
    await c.exec(`INSERT INTO notifications (user_id, message, link, is_read, created_at) VALUES (:u, :m, :l, 0, :at)`,
      { u: id, m: message.slice(0, 1000), l: link || null, at: now() });
  }
}

async function userIdsByRole(c, roles) {
  const { sql, binds } = db.inList('r', roles);
  return (await c.query(`SELECT id FROM users WHERE is_active = 1 AND role_code IN (${sql})`, binds)).map((r) => r.id);
}

async function teamMemberIds(c, teamId) {
  return (await c.query(`SELECT m.user_id FROM team_members m JOIN users u ON u.id = m.user_id
                         WHERE m.team_id = :t AND u.is_active = 1`, { t: teamId })).map((r) => r.user_id);
}

async function myTeamIds(c, userId) {
  return (await c.query('SELECT team_id FROM team_members WHERE user_id = :u', { u: userId })).map((r) => r.team_id);
}

/* ---------- codes ---------- */
function abbr3(text, fill = 'X') {
  const t = String(text || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return (t.slice(0, 3) || fill.repeat(3)).padEnd(3, fill);
}
/** Indian financial year (Apr-Mar) as 4 digits: 2026-12-09 -> '2627'. */
function fyCode(isoDay) {
  const d = isoDay ? new Date(isoDay + 'T00:00:00') : new Date();
  const y = d.getFullYear() % 100;
  const p = (n) => String((n + 100) % 100).padStart(2, '0');
  return d.getMonth() >= 3 ? `${p(y)}${p(y + 1)}` : `${p(y - 1)}${p(y)}`;
}
/** CLIENT(3)-TEAM(3)-PROJECT(3)-FY-SEQ e.g. TJD-APX-POS-2627-001; SEQ runs company-wide per financial year. */
async function nextProjectCode(c, clientId, teamId, name, startDate) {
  const cl = await c.one('SELECT code, name FROM clients WHERE id = :id', { id: clientId });
  const tm = teamId ? await c.one('SELECT code, name FROM teams WHERE id = :id', { id: teamId }) : null;
  const fy = fyCode(day(startDate));
  const prefix = `${cl ? abbr3(cl.code || cl.name) : 'GEN'}-${tm ? abbr3(tm.code || tm.name) : 'GEN'}-${abbr3(name)}-${fy}`;
  const rows = await c.query('SELECT code FROM projects WHERE code LIKE :p', { p: `%-${fy}-%` });
  let n = 0;
  for (const r of rows) {
    const m = r.code.match(new RegExp(`-${fy}-(\\d+)$`));
    if (m) n = Math.max(n, parseInt(m[1], 10));
  }
  n += 1;
  while (await c.one('SELECT 1 AS x FROM projects WHERE code = :c', { c: `${prefix}-${String(n).padStart(3, '0')}` })) n += 1;
  return `${prefix}-${String(n).padStart(3, '0')}`;
}

module.exports = {
  HttpError, bad, forbidden, notFound, h, ROLES, EXEC, PRIORITIES, TEAM_TYPES, TASK_TYPES, MODULE_KINDS,
  THEMES, companyTheme,
  now, today, str, int, num, day, bool, log, notify, userIdsByRole, teamMemberIds, myTeamIds, abbr3, fyCode, nextProjectCode,
};
