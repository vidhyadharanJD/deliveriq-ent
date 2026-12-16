/* Leave & WFH: apply, cancel, approvals (reporting manager; HR / MD / AMD for anyone), team calendar,
   balances + quota report, and setup (leave types, holidays, leave year, weekly off). */
const express = require('express');
const db = require('../db');
const A = require('../auth');
const U = require('../util');
const W = require('../workdays');
const L = require('../leave');

const router = express.Router();
const { h, bad, forbidden, notFound, str, int, day, now, EXEC } = U;
const ADMIN = ['MD', 'AMD', 'HR'];
const isAdmin = (u) => ADMIN.includes(u.role_code);
const COLORS = ['blue', 'purple', 'green', 'red', 'amber', 'orange', 'navy', 'gray'];
const hasReportees = async (c, uid) => !!(await c.one('SELECT id FROM users WHERE reporting_manager_id = :u AND is_active = 1 FETCH FIRST 1 ROWS ONLY', { u: uid }));
const fix = (r) => ({ ...r, days: Number(r.days) });

/* ------------------------------------------------------------ my leave */
router.get('/leave', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const start = await L.yearStart(c);
    const year = int(req.query.year) || L.yearOf(W.istToday(), start);
    const types = await c.query('SELECT id, code, name, kind, annual_quota, paid, allow_half, color, description FROM leave_types WHERE is_active = 1 ORDER BY kind, sort_order, name');
    const mine = await c.query(`${L.LEAVE_SELECT} WHERE r.user_id = :me ORDER BY r.date_from DESC FETCH FIRST 60 ROWS ONLY`, { me: me.id });
    const rm = me.reporting_manager_id ? await c.one('SELECT name FROM users WHERE id = :id', { id: me.reporting_manager_id }) : null;
    const holidays = await c.query('SELECT hdate, name, optional FROM holidays WHERE hdate >= :d ORDER BY hdate FETCH FIRST 10 ROWS ONLY', { d: W.istToday() });
    const canApprove = isAdmin(me) || (await hasReportees(c, me.id));
    const pending = canApprove ? Number((await c.one(`SELECT COUNT(*) AS n FROM leave_requests WHERE status = 'PENDING'${isAdmin(me) ? '' : ' AND approver_id = :me'}`, isAdmin(me) ? {} : { me: me.id })).n) : 0;
    return { year, year_label: L.yearLabel(year, start), balances: await L.balances(c, me.id, year), types: types.map((t) => ({ ...t, allow_half: Number(t.allow_half) === 1 })),
      mine: mine.map(fix), approver: rm ? rm.name : null, holidays, can_approve: canApprove, can_admin: isAdmin(me), pending_approvals: pending };
  });
  res.json(out);
}));

router.post('/leave', h(async (req, res) => {
  const me = req.user; const b = req.body;
  const from = day(b.date_from); const to = day(b.date_to) || from;
  const half = ['FIRST', 'SECOND'].includes(b.half_day) ? b.half_day : null;
  const reason = str(b.reason, 1000);
  if (!from || !to) throw bad('Choose the dates.');
  if (to < from) throw bad("'To' date cannot be before 'From' date.");
  if (!reason) throw bad('Please give a reason.');
  if (from < W.addDays(W.istToday(), -30)) throw bad('Leave more than 30 days in the past cannot be applied - ask HR.');
  const out = await db.tx(async (c) => {
    const t = await c.one('SELECT * FROM leave_types WHERE id = :id AND is_active = 1', { id: int(b.leave_type_id) });
    if (!t) throw bad('Choose the leave type.');
    if (half && (from !== to || !Number(t.allow_half))) throw bad('Half day is only for a single date and for leave types that allow it.');
    if (await c.one(`SELECT id FROM leave_requests WHERE user_id = :me AND status IN ('PENDING','APPROVED') AND date_from <= :t AND date_to >= :f FETCH FIRST 1 ROWS ONLY`, { me: me.id, f: from, t: to })) {
      throw bad('You already have a leave / WFH request overlapping these dates.');
    }
    const days = await L.countDays(c, from, to, half);
    if (days <= 0) throw bad('The selected dates are all weekly offs or holidays.');
    const approver = me.reporting_manager_id || null;
    const id = await c.insert('leave_requests', { user_id: me.id, leave_type_id: t.id, date_from: from, date_to: to, half_day: half, days, reason,
      contact: str(b.contact, 200), status: 'PENDING', approver_id: approver, created_at: now() });
    const start = await L.yearStart(c);
    const bal = (await L.balances(c, me.id, L.yearOf(from, start))).find((x) => x.leave_type_id === t.id);
    const over = !!(bal && bal.quota !== null && bal.taken + bal.pending > bal.quota);
    const span = `${from}${to !== from ? ` → ${to}` : ''}${half ? ` (${half === 'FIRST' ? 'first' : 'second'} half)` : ''}`;
    const hr = await U.userIdsByRole(c, ['HR']);
    await U.notify(c, me, [approver, ...hr].filter((x) => x && x !== me.id), `${me.name} requested ${t.name} · ${span} · ${days} day${days === 1 ? '' : 's'}${over ? ' - exceeds quota' : ''}`, '/leave/approvals');
    await U.log(c, me, 'leave', id, `${t.kind === 'WFH' ? 'WFH' : 'Leave'} requested`, `${t.name} · ${span} · ${days} d`);
    return { id, days, over, approver: approver ? (await c.one('SELECT name FROM users WHERE id = :id', { id: approver })).name : 'HR' };
  });
  res.json(out);
}));

router.post('/leave/:id/cancel', h(async (req, res) => {
  const me = req.user;
  await db.tx(async (c) => {
    const r = await c.one('SELECT * FROM leave_requests WHERE id = :id', { id: int(req.params.id) });
    if (!r) throw notFound();
    if (r.user_id !== me.id) throw forbidden();
    if (!(r.status === 'PENDING' || (r.status === 'APPROVED' && r.date_from > W.istToday()))) throw bad('Only pending requests, or approved leave that has not started, can be cancelled.');
    await c.exec("UPDATE leave_requests SET status = 'CANCELLED', decided_by = :me, decided_at = :at, decision_note = 'Cancelled by the employee' WHERE id = :id", { me: me.id, at: now(), id: r.id });
    await U.log(c, me, 'leave', r.id, 'Leave cancelled by the employee', `${r.date_from} → ${r.date_to}`);
    if (r.approver_id) await U.notify(c, me, [r.approver_id], `${me.name} cancelled a leave request (${r.date_from} → ${r.date_to})`, '/leave/approvals');
  });
  res.json({ ok: true });
}));

/* ------------------------------------------------------------ approvals */
router.get('/leave/approvals', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    if (!isAdmin(me) && !(await hasReportees(c, me.id))) throw forbidden('Only reporting managers, HR, MD and AMD approve leave.');
    const where = isAdmin(me) ? '1 = 1' : 'r.approver_id = :me';
    const binds = isAdmin(me) ? {} : { me: me.id };
    const pending = (await c.query(`${L.LEAVE_SELECT} WHERE ${where} AND r.status = 'PENDING' ORDER BY r.date_from`, binds)).map(fix);
    const recent = (await c.query(`${L.LEAVE_SELECT} WHERE ${where} AND r.status <> 'PENDING' ORDER BY COALESCE(r.decided_at, r.created_at) DESC FETCH FIRST 40 ROWS ONLY`, binds)).map(fix);
    const start = await L.yearStart(c);
    for (const r of pending) {
      r.balance = (await L.balances(c, r.user_id, L.yearOf(r.date_from, start))).find((x) => x.leave_type_id === r.leave_type_id) || null;
      // their tasks due during the leave (or up to 3 days after it)
      r.impact = await c.query(`SELECT t.id, t.code, t.title, t.due_date FROM tasks t WHERE t.assignee_id = :u AND t.status IN ('IN_PROGRESS','NEW','PENDING_PM','AWAITING_PICKUP')
          AND t.due_date >= :d AND t.due_date <= :e ORDER BY t.due_date FETCH FIRST 5 ROWS ONLY`, { u: r.user_id, d: r.date_from, e: W.addDays(r.date_to, 3) });
      r.can_decide = r.user_id !== me.id || EXEC.includes(me.role_code);
    }
    return { pending, recent };
  });
  res.json(out);
}));

router.post('/leave/:id/decide', h(async (req, res) => {
  const me = req.user;
  const st = { approve: 'APPROVED', reject: 'REJECTED', revoke: 'CANCELLED' }[req.body.action];
  const note = str(req.body.note, 1000);
  if (!st) throw bad('Unknown action.');
  if (st === 'REJECTED' && !note) throw bad('Give a reason when rejecting.');
  await db.tx(async (c) => {
    const r = await c.one(`${L.LEAVE_SELECT} WHERE r.id = :id`, { id: int(req.params.id) });
    if (!r) throw notFound();
    if (!isAdmin(me) && r.approver_id !== me.id) throw forbidden('Only their reporting manager, HR, MD or AMD can decide this request.');
    if (r.user_id === me.id && !EXEC.includes(me.role_code)) throw forbidden('You cannot approve your own request.');
    if (!(r.status === 'PENDING' || (st === 'CANCELLED' && r.status === 'APPROVED'))) throw bad('This request was already decided.');
    await c.exec('UPDATE leave_requests SET status = :st, decided_by = :me, decided_at = :at, decision_note = :n WHERE id = :id', { st, me: me.id, at: now(), n: note, id: r.id });
    const word = { APPROVED: 'approved', REJECTED: 'rejected', CANCELLED: 'revoked' }[st];
    await U.log(c, me, 'leave', r.id, `Leave ${word}`, `${r.user_name} · ${r.type_name} · ${r.date_from} → ${r.date_to}${note ? ` · ${note}` : ''}`);
    await U.notify(c, me, [r.user_id], `Your ${r.type_name} (${r.date_from}${r.date_to !== r.date_from ? ` → ${r.date_to}` : ''}) was ${word} by ${me.name}${note ? `: ${note}` : ''}`, '/leave');
  });
  res.json({ ok: true });
}));

/* ------------------------------------------------------------ calendar (everyone: who is away / WFH) */
router.get('/leave/calendar', h(async (req, res) => {
  const out = await db.read(async (c) => {
    const m = /^\d{4}-\d{2}$/.test(String(req.query.m || '')) ? req.query.m : W.istToday().slice(0, 7);
    const first = `${m}-01`;
    const [y, mo] = m.split('-').map(Number);
    const last = W.addDays(new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 10), -1);
    let rows = await c.query(`${L.LEAVE_SELECT} WHERE r.status IN ('APPROVED','PENDING') AND r.date_from <= :l AND r.date_to >= :f ORDER BY u.name`, { f: first, l: last });
    const team = int(req.query.team);
    if (team) { const ids = new Set(await U.teamMemberIds(c, team)); rows = rows.filter((r) => ids.has(r.user_id)); }
    // other people's reasons are private: only HR / MD / AMD / the approver see them
    const me = req.user;
    rows = rows.map((r) => ({ ...fix(r), reason: isAdmin(me) || r.approver_id === me.id || r.user_id === me.id ? r.reason : null }));
    const holidays = await c.query('SELECT hdate, name, optional FROM holidays WHERE hdate >= :f AND hdate <= :l ORDER BY hdate', { f: first, l: last });
    const off = [...(await L.weeklyOff(c))];
    const today = W.istToday();
    const todayRows = await c.query(`${L.LEAVE_SELECT} WHERE r.status = 'APPROVED' AND r.date_from <= :d AND r.date_to >= :d ORDER BY t.kind, u.name`, { d: today });
    return { month: m, first, last, rows, holidays, weekly_off: off, today, away_today: todayRows.map((r) => ({ user_name: r.user_name, type_name: r.type_name, kind: r.kind, color: r.color, half_day: r.half_day, date_to: r.date_to })),
      teams: await c.query('SELECT id, name FROM teams WHERE is_active = 1 ORDER BY name') };
  });
  res.json(out);
}));

/* ------------------------------------------------------------ balances report + quotas (MD / AMD / HR) */
router.get('/leave/report', A.roles(...ADMIN), h(async (req, res) => {
  const out = await db.read(async (c) => {
    const start = await L.yearStart(c);
    const year = int(req.query.year) || L.yearOf(W.istToday(), start);
    const users = await c.query(`SELECT u.id, u.name, u.employee_code, u.designation, rm.name AS manager FROM users u LEFT JOIN users rm ON rm.id = u.reporting_manager_id
        WHERE u.is_active = 1 ORDER BY u.name`);
    const types = await c.query('SELECT id, code, name, kind, annual_quota FROM leave_types WHERE is_active = 1 ORDER BY kind, sort_order, name');
    const rows = [];
    for (const u of users) rows.push({ ...u, balances: await L.balances(c, u.id, year) });
    return { year, year_label: L.yearLabel(year, start), types, rows, excess: rows.reduce((a, r) => a + r.balances.filter((b) => b.excess > 0).length, 0) };
  });
  res.json(out);
}));

router.put('/leave/quota', A.roles(...ADMIN), h(async (req, res) => {
  const b = req.body; const uid = int(b.user_id); const year = int(b.year); const lt = int(b.leave_type_id);
  const val = b.quota === '' || b.quota === null || b.quota === undefined ? null : Number(b.quota);
  if (!uid || !year || !lt) throw bad('Person, year and leave type are required.');
  if (val !== null && !(val >= 0 && val <= 366)) throw bad('Quota must be 0 to 366 days.');
  await db.tx(async (c) => {
    await c.exec('DELETE FROM leave_quota WHERE user_id = :u AND leave_year = :y AND leave_type_id = :t', { u: uid, y: year, t: lt });
    if (val !== null) await c.insert('leave_quota', { user_id: uid, leave_year: year, leave_type_id: lt, quota: val });
    await U.log(c, req.user, 'user', uid, 'Leave quota changed', `${year}: type ${lt} = ${val === null ? 'default' : val}`);
  });
  res.json({ ok: true });
}));

/* ------------------------------------------------------------ setup (MD / AMD / HR) */
router.get('/leave/setup', A.roles(...ADMIN), h(async (req, res) => {
  const out = await db.read(async (c) => {
    const hy = int(req.query.year) || Number(W.istToday().slice(0, 4));
    return { types: await c.query('SELECT * FROM leave_types ORDER BY kind, sort_order, name'),
      holidays: await c.query('SELECT id, hdate, name, optional FROM holidays WHERE hdate >= :f AND hdate <= :t ORDER BY hdate', { f: `${hy}-01-01`, t: `${hy}-12-31` }),
      holiday_year: hy, leave_year_start: await L.yearStart(c), weekly_off: [...(await L.weeklyOff(c))], colors: COLORS };
  });
  res.json(out);
}));

router.post('/leave/types', A.roles(...ADMIN), h(async (req, res) => {
  const b = req.body;
  const code = String(b.code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
  const name = str(b.name, 100);
  if (!code || !name) throw bad('Code and name are required.');
  const quota = b.annual_quota === '' || b.annual_quota === null || b.annual_quota === undefined ? null : Number(b.annual_quota);
  if (quota !== null && !(quota >= 0 && quota <= 366)) throw bad('Yearly quota must be 0 to 366 days (empty = no limit).');
  const vals = { code, name, kind: b.kind === 'WFH' ? 'WFH' : 'LEAVE', annual_quota: quota, paid: b.paid ? 1 : 0, allow_half: b.allow_half ? 1 : 0,
    color: COLORS.includes(b.color) ? b.color : 'blue', description: str(b.description, 500), is_active: b.is_active === false || b.is_active === 0 ? 0 : 1 };
  const id = int(b.id);
  const out = await db.tx(async (c) => {
    if (await c.one('SELECT id FROM leave_types WHERE code = :c AND id <> :id', { c: code, id: id || 0 })) throw bad('That leave code already exists.');
    let tid = id;
    if (id) await c.exec(`UPDATE leave_types SET code = :code, name = :name, kind = :kind, annual_quota = :annual_quota, paid = :paid, allow_half = :allow_half,
        color = :color, description = :description, is_active = :is_active WHERE id = :id`, { ...vals, id });
    else tid = await c.insert('leave_types', { ...vals, sort_order: 99 });
    await U.log(c, req.user, 'leave', tid, 'Leave type saved', `${code} · ${name}`);
    return { id: tid };
  });
  res.json(out);
}));

router.post('/holidays', A.roles(...ADMIN), h(async (req, res) => {
  const d = day(req.body.hdate); const name = str(req.body.name, 100);
  if (!d || !name) throw bad('Date and name are required.');
  await db.tx(async (c) => {
    const ex = await c.one('SELECT id FROM holidays WHERE hdate = :d', { d });
    if (ex) await c.exec('UPDATE holidays SET name = :n, optional = :o WHERE id = :id', { n: name, o: req.body.optional ? 1 : 0, id: ex.id });
    else await c.insert('holidays', { hdate: d, name, optional: req.body.optional ? 1 : 0 });
    await U.log(c, req.user, 'holiday', 0, 'Holiday saved', `${d} · ${name}${req.body.optional ? ' (optional)' : ''}`);
  });
  res.json({ ok: true });
}));
router.delete('/holidays/:id', A.roles(...ADMIN), h(async (req, res) => {
  await db.tx(async (c) => {
    const x = await c.one('SELECT hdate, name FROM holidays WHERE id = :id', { id: int(req.params.id) });
    if (!x) throw notFound();
    await c.exec('DELETE FROM holidays WHERE id = :id', { id: int(req.params.id) });
    await U.log(c, req.user, 'holiday', 0, 'Holiday removed', `${x.hdate} · ${x.name}`);
  });
  res.json({ ok: true });
}));

router.put('/leave/settings', A.roles(...ADMIN), h(async (req, res) => {
  const start = Math.min(12, Math.max(1, int(req.body.leave_year_start) || 1));
  const off = (Array.isArray(req.body.weekly_off) ? req.body.weekly_off : []).map(Number).filter((n) => n >= 0 && n <= 6);
  if (off.length > 5) throw bad('At least two working days per week are needed.');
  await db.tx(async (c) => {
    await L.setSetting(c, 'leave_year_start', start);
    await L.setSetting(c, 'weekly_off', [...new Set(off)].sort().join(','));
    await U.log(c, req.user, 'settings', 0, 'Leave settings saved', `year starts month ${start}; weekly off ${off.join(',') || 'none'}`);
  });
  res.json({ ok: true });
}));

module.exports = { router };
