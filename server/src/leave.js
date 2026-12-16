/* Leave & WFH helpers shared by routes (leave.js, tasks.js, work.js) and jobs.js.
   Settings (app_settings): leave_year_start = first month of the leave year (1 = January),
   weekly_off = days not counted as leave, 0 = Monday ... 6 = Sunday (default "5,6" = Saturday, Sunday). */
const W = require('./workdays');

async function setting(c, key, def) {
  const r = await c.one('SELECT setting_value AS v FROM app_settings WHERE setting_key = :k', { k: key });
  return r && r.v !== null && r.v !== undefined ? r.v : def;
}
async function setSetting(c, key, value) {
  const r = await c.exec('UPDATE app_settings SET setting_value = :v WHERE setting_key = :k', { v: String(value), k: key });
  if (!r.rowsAffected) await c.insert('app_settings', { setting_key: key, setting_value: String(value) });
}
async function weeklyOff(c) {
  return new Set(String(await setting(c, 'weekly_off', '5,6')).split(',').map((x) => parseInt(x, 10)).filter((n) => n >= 0 && n <= 6));
}
async function yearStart(c) { return Math.min(12, Math.max(1, parseInt(await setting(c, 'leave_year_start', '1'), 10) || 1)); }
const pyDay = (ymd) => (W.weekday(ymd) + 6) % 7;                 // 0 = Monday (same numbers as the settings)

function yearOf(ymd, start) { const [y, m] = ymd.split('-').map(Number); return m >= start ? y : y - 1; }
function yearRange(year, start) {
  const s = `${year}-${String(start).padStart(2, '0')}-01`;
  const e = start === 1 ? `${year}-12-31` : W.addDays(`${year + 1}-${String(start).padStart(2, '0')}-01`, -1);
  return { from: s, to: e };
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const yearLabel = (year, start) => (start === 1 ? String(year) : `${MON[start - 1]} ${year} – ${MON[(start + 10) % 12]} ${year + 1}`);

/* Leave days between a and b: weekly-offs and (non-optional) holidays are not counted. Half day = 0.5. */
async function countDays(c, a, b, half) {
  const off = await weeklyOff(c); const hol = await W.holidaySet(c);
  const counts = (d) => !off.has(pyDay(d)) && !hol.has(d);
  if (half) return a === b && counts(a) ? 0.5 : 0;
  let n = 0;
  for (let d = a; d <= b && n < 400; d = W.addDays(d, 1)) if (counts(d)) n += 1;
  return n;
}

const LEAVE_SELECT = `SELECT r.id, r.user_id, r.leave_type_id, r.date_from, r.date_to, r.half_day, r.days, r.reason, r.contact, r.status,
       r.approver_id, r.decided_by, r.decided_at, r.decision_note, r.created_at,
       u.name AS user_name, u.designation, u.employee_code, t.name AS type_name, t.code AS type_code, t.kind, t.color,
       a.name AS approver_name, d.name AS decided_by_name
  FROM leave_requests r JOIN users u ON u.id = r.user_id JOIN leave_types t ON t.id = r.leave_type_id
  LEFT JOIN users a ON a.id = r.approver_id LEFT JOIN users d ON d.id = r.decided_by`;

async function balances(c, userId, year) {
  const start = await yearStart(c);
  const { from, to } = yearRange(year, start);
  const used = await c.query(`SELECT leave_type_id, status, SUM(days) AS d FROM leave_requests WHERE user_id = :u AND date_from >= :f AND date_from <= :t
      AND status IN ('APPROVED','PENDING') GROUP BY leave_type_id, status`, { u: userId, f: from, t: to });
  const q = Object.fromEntries((await c.query('SELECT leave_type_id, quota FROM leave_quota WHERE user_id = :u AND leave_year = :y', { u: userId, y: year }))
    .map((r) => [r.leave_type_id, Number(r.quota)]));
  const types = await c.query('SELECT * FROM leave_types WHERE is_active = 1 ORDER BY kind, sort_order, name');
  return types.map((t) => {
    const taken = Number((used.find((x) => x.leave_type_id === t.id && x.status === 'APPROVED') || {}).d || 0);
    const pending = Number((used.find((x) => x.leave_type_id === t.id && x.status === 'PENDING') || {}).d || 0);
    const quota = q[t.id] !== undefined ? q[t.id] : t.annual_quota === null || t.annual_quota === undefined ? null : Number(t.annual_quota);
    return { leave_type_id: t.id, code: t.code, name: t.name, kind: t.kind, color: t.color, quota, custom: q[t.id] !== undefined, taken, pending,
      balance: quota === null ? null : Math.round((quota - taken) * 10) / 10, excess: quota === null ? 0 : Math.round(Math.max(0, taken - quota) * 10) / 10 };
  });
}

/* Approved requests overlapping [from, to]. kind: 'LEAVE' (default), 'WFH' or 'ALL'. */
async function approvedBetween(c, from, to, kind = 'LEAVE') {
  const rows = await c.query(`SELECT r.user_id, r.date_from, r.date_to, r.half_day, t.name AS type_name, t.code, t.kind FROM leave_requests r
      JOIN leave_types t ON t.id = r.leave_type_id WHERE r.status = 'APPROVED' AND r.date_from <= :t AND r.date_to >= :f`, { f: from, t: to });
  return rows.filter((r) => kind === 'ALL' || r.kind === kind);
}
/* Map user_id -> Set of dates with a FULL-day approved leave (WFH and half days still work / fill timesheets). */
async function fullLeaveDays(c, from, to) {
  const out = new Map();
  for (const r of await approvedBetween(c, from, to)) {
    if (r.half_day) continue;
    if (!out.has(r.user_id)) out.set(r.user_id, new Set());
    for (let d = [r.date_from, from].sort()[1]; d <= r.date_to && d <= to; d = W.addDays(d, 1)) out.get(r.user_id).add(d);
  }
  return out;
}
/* Text if the person is on a full-day approved leave on that date (blocks new assignments). */
async function blockReason(c, userId, date = W.istToday()) {
  const r = (await approvedBetween(c, date, date)).find((x) => x.user_id === userId && !x.half_day);
  if (!r) return null;
  const u = await c.one('SELECT name FROM users WHERE id = :id', { id: userId });
  return `${u ? u.name : 'This person'} is on ${r.type_name} until ${r.date_to} - assign someone else or wait until they are back.`;
}

module.exports = { setting, setSetting, weeklyOff, yearStart, yearOf, yearRange, yearLabel, countDays, LEAVE_SELECT, balances, approvedBetween, fullLeaveDays, blockReason, pyDay };
