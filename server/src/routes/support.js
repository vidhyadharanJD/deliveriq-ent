/* Support roster: shifts per team (e.g. Morning 08:00-20:00, Night 20:00-08:00), who is on support per shift
   (optionally per client) for a date range, with a backup person. "On duty now" uses India time; night shifts that
   cross midnight count from the day they started. Managed by MD / AMD / HR and the team's manager (PM). */
const express = require('express');
const db = require('../db');
const U = require('../util');
const W = require('../workdays');
const L = require('../leave');

const router = express.Router();
const { h, bad, forbidden, notFound, str, int, day, now, EXEC } = U;
const DEFAULT_SHIFTS = [['Morning', '08:00', '20:00'], ['Night', '20:00', '08:00']];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function shiftActive(s, t) {                     // -> { active, offset } (offset -1 = started yesterday)
  const st = s.start_time; const en = s.end_time;
  if (st < en) return { active: st <= t && t < en, offset: 0 };
  if (t >= st) return { active: true, offset: 0 };
  if (t < en) return { active: true, offset: -1 };
  return { active: false, offset: 0 };
}
const ROSTER_SELECT = `SELECT r.id, r.team_id, r.shift_id, r.client_id, r.user_id, r.backup_id, r.date_from, r.date_to, r.notes, r.created_at,
       u.name AS user_name, u.phone, u.email, u.designation, b.name AS backup_name, b.phone AS backup_phone, c.name AS client_name,
       t.name AS team_name, s.name AS shift_name, s.start_time, s.end_time, cb.name AS created_by_name
  FROM support_roster r JOIN users u ON u.id = r.user_id LEFT JOIN users b ON b.id = r.backup_id LEFT JOIN clients c ON c.id = r.client_id
  JOIN teams t ON t.id = r.team_id JOIN support_shifts s ON s.id = r.shift_id LEFT JOIN users cb ON cb.id = r.created_by`;

/* Latest entry per client scope covering date d (a newer assignment overrides an older one). */
function rosterFor(entries, teamId, shiftId, d) {
  const rows = entries.filter((r) => r.team_id === teamId && r.shift_id === shiftId && r.date_from <= d && (!r.date_to || r.date_to >= d))
    .sort((a, b) => b.id - a.id);
  const seen = new Set(); const out = [];
  for (const r of rows) { const k = r.client_id || 0; if (seen.has(k)) continue; seen.add(k); out.push(r); }
  return out.sort((a, b) => (a.client_id ? 1 : 0) - (b.client_id ? 1 : 0) || String(a.client_name || '').localeCompare(String(b.client_name || '')));
}
const canManage = (u, team) => [...EXEC, 'HR'].includes(u.role_code) || (u.role_code === 'PM' && (!team.manager_id || team.manager_id === u.id));
async function team(c, u, id) {
  const t = await c.one('SELECT id, name, manager_id FROM teams WHERE id = :id', { id });
  if (!t) throw notFound('Team not found.');
  if (!canManage(u, t)) throw forbidden('Only MD, AMD, HR or the team manager can change this roster.');
  return t;
}

async function onDuty(c, teams, shifts, entries) {
  const { date, minutes } = W.istNow();
  const t = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const out = [];
  for (const tm of teams) {
    for (const s of shifts.filter((x) => x.team_id === tm.id)) {
      const a = shiftActive(s, t);
      if (!a.active) continue;
      for (const r of rosterFor(entries, tm.id, s.id, W.addDays(date, a.offset))) out.push({ team_id: tm.id, team_name: tm.name, shift: s.name, start_time: s.start_time, end_time: s.end_time, ...r });
    }
  }
  return out;
}

router.get('/support', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const today = W.istToday();
    const days = Array.from({ length: 7 }, (_, i) => W.addDays(today, i));
    const teams = await c.query('SELECT t.id, t.name, t.manager_id, u.name AS manager_name FROM teams t LEFT JOIN users u ON u.id = t.manager_id WHERE t.is_active = 1 ORDER BY t.name');
    const shifts = await c.query('SELECT id, team_id, name, start_time, end_time, seq FROM support_shifts ORDER BY team_id, seq, start_time');
    const entries = await c.query(`${ROSTER_SELECT} WHERE r.date_to IS NULL OR r.date_to >= :d ORDER BY t.name, s.seq, r.date_from`, { d: W.addDays(today, -1) });
    const grid = [];
    for (const tm of teams) {
      const ts = shifts.filter((s) => s.team_id === tm.id);
      if (!ts.length) continue;
      grid.push({ team_id: tm.id, team_name: tm.name, shifts: ts.map((s) => ({ ...s, days: days.map((d) => rosterFor(entries, tm.id, s.id, d).map((r) => ({ id: r.id, user_name: r.user_name, backup_name: r.backup_name, client_name: r.client_name }))) })) });
    }
    const manageable = teams.filter((t) => canManage(me, t));
    const away = await L.fullLeaveDays(c, today, W.addDays(today, 6));
    return { today, days: days.map((d) => ({ date: d, label: W.label(d) })), on_duty: await onDuty(c, teams, shifts, entries), grid,
      entries: entries.filter((r) => !r.date_to || r.date_to >= today), teams, shifts, manage_team_ids: manageable.map((t) => t.id),
      away: Object.fromEntries([...away.entries()].map(([k, v]) => [k, [...v]])),
      people: manageable.length ? await c.query('SELECT id, name, designation, phone FROM users WHERE is_active = 1 ORDER BY name') : [],
      clients: manageable.length ? await c.query('SELECT id, name FROM clients WHERE is_active = 1 ORDER BY name') : [] };
  });
  res.json(out);
}));

router.post('/support/shifts', h(async (req, res) => {
  const b = req.body;
  await db.tx(async (c) => {
    const tm = await team(c, req.user, int(b.team_id));
    if (b.action === 'defaults') {
      if (await c.one('SELECT id FROM support_shifts WHERE team_id = :t FETCH FIRST 1 ROWS ONLY', { t: tm.id })) throw bad('This team already has shifts.');
      let i = 0;
      for (const [name, st, en] of DEFAULT_SHIFTS) { i += 1; await c.insert('support_shifts', { team_id: tm.id, name, start_time: st, end_time: en, seq: i }); }
    } else if (b.action === 'delete') {
      const s = await c.one('SELECT id, name FROM support_shifts WHERE id = :id AND team_id = :t', { id: int(b.shift_id), t: tm.id });
      if (!s) throw notFound();
      await c.exec('DELETE FROM support_shifts WHERE id = :id', { id: s.id });
    } else {
      const name = str(b.name, 40);
      if (!name || !HHMM.test(String(b.start_time)) || !HHMM.test(String(b.end_time)) || b.start_time === b.end_time) throw bad('Give the shift a name, a start and an end time (HH:MM).');
      const m = await c.one('SELECT MAX(seq) AS m FROM support_shifts WHERE team_id = :t', { t: tm.id });
      await c.insert('support_shifts', { team_id: tm.id, name, start_time: b.start_time, end_time: b.end_time, seq: Number((m && m.m) || 0) + 1 });
    }
    await U.log(c, req.user, 'team', tm.id, 'Support shifts updated', `${tm.name}: ${b.action || 'add'}${b.name ? ` ${b.name}` : ''}`);
  });
  res.json({ ok: true });
}));

router.post('/support/roster', h(async (req, res) => {
  const me = req.user; const b = req.body;
  const from = day(b.date_from) || W.istToday(); const to = day(b.date_to);
  if (to && to < from) throw bad("'To' date cannot be before 'From' date.");
  const out = await db.tx(async (c) => {
    const tm = await team(c, me, int(b.team_id));
    const sh = await c.one('SELECT id, name, start_time, end_time FROM support_shifts WHERE id = :id AND team_id = :t', { id: int(b.shift_id), t: tm.id });
    const uid = int(b.user_id);
    if (!sh || !uid) throw bad("Choose the team's shift and the support person.");
    const u = await c.one('SELECT id, name FROM users WHERE id = :id AND is_active = 1', { id: uid });
    if (!u) throw bad('Pick an active person.');
    const backup = int(b.backup_id) || null;
    if (backup === uid) throw bad('The backup must be a different person.');
    const why = await L.blockReason(c, uid, from);
    if (why) throw bad(why.replace(' - assign someone else or wait until they are back.', ' - choose someone else for this shift.'));
    const clientId = int(b.client_id) || null;
    const cl = clientId ? await c.one('SELECT name FROM clients WHERE id = :id', { id: clientId }) : null;
    const id = await c.insert('support_roster', { team_id: tm.id, shift_id: sh.id, client_id: clientId, user_id: uid, backup_id: backup,
      date_from: from, date_to: to, notes: str(b.notes, 500), created_by: me.id, created_at: now() });
    const span = `${from}${to ? ` → ${to}` : ' onwards'}`;
    await U.log(c, me, 'team', tm.id, 'Support person assigned', `${u.name} · ${sh.name} shift${cl ? ` · ${cl.name}` : ''} · ${span}`);
    const msg = `${tm.name} ${sh.name} support (${sh.start_time}-${sh.end_time})${cl ? ` for ${cl.name}` : ''}, ${span}`;
    if (uid !== me.id) await U.notify(c, me, [uid], `You are on ${msg}`, '/support');
    if (backup && backup !== me.id) await U.notify(c, me, [backup], `You are the backup for ${u.name} on ${msg}`, '/support');
    return { id };
  });
  res.json(out);
}));

router.post('/support/roster/:id/end', h(async (req, res) => {
  await db.tx(async (c) => {
    const r = await c.one(`${ROSTER_SELECT} WHERE r.id = :id`, { id: int(req.params.id) });
    if (!r) throw notFound();
    await team(c, req.user, r.team_id);
    const today = W.istToday();
    if (r.date_from >= today) await c.exec('DELETE FROM support_roster WHERE id = :id', { id: r.id });
    else await c.exec('UPDATE support_roster SET date_to = :d WHERE id = :id', { d: W.addDays(today, -1), id: r.id });
    await U.log(c, req.user, 'team', r.team_id, 'Support assignment ended', `${r.user_name} · ${r.shift_name}`);
    if (r.user_id !== req.user.id) await U.notify(c, req.user, [r.user_id], `Your ${r.team_name} ${r.shift_name} support assignment was ended by ${req.user.name}`, '/support');
  });
  res.json({ ok: true });
}));

async function dutyNow(c) {
  const teams = await c.query('SELECT id, name FROM teams WHERE is_active = 1 ORDER BY name');
  const shifts = await c.query('SELECT id, team_id, name, start_time, end_time, seq FROM support_shifts ORDER BY team_id, seq, start_time');
  const entries = await c.query(`${ROSTER_SELECT} WHERE r.date_to IS NULL OR r.date_to >= :d`, { d: W.addDays(W.istToday(), -1) });
  return onDuty(c, teams, shifts, entries);
}

module.exports = { router, shiftActive, rosterFor, dutyNow };
