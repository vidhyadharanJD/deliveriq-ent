/* Recurring checklists (daily / weekly / monthly) with per-period runs, team "take" (one person), compliance, timing.
   Managed by MD / AMD / HR, and PMs for their own. Performed by the assignee, or anyone in the team when no assignee. */
const express = require('express');
const db = require('../db');
const U = require('../util');
const W = require('../workdays');

const router = express.Router();
const { h, bad, forbidden, notFound, str, int, now, EXEC } = U;
const FREQS = ['DAILY', 'WEEKLY', 'MONTHLY'];
const HISTORY = { DAILY: 60, WEEKLY: 26, MONTHLY: 12 };
const pyDay = (d) => (W.weekday(d) + 6) % 7;                    // 0 = Monday

/* ---- periods ('YYYY-MM-DD' strings, India time) */
function isoWeek(d) {
  const [y, m, dd] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, dd));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const ys = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t - ys) / 864e5 + 1) / 7)).padStart(2, '0')}`;
}
function periodOf(freq, d) {
  if (freq === 'DAILY') return { key: d, start: d };
  if (freq === 'WEEKLY') { const s = W.addDays(d, -pyDay(d)); return { key: isoWeek(s), start: s }; }
  return { key: d.slice(0, 7), start: `${d.slice(0, 7)}-01` };
}
function prevStart(freq, s) {
  if (freq === 'DAILY') return W.addDays(s, -1);
  if (freq === 'WEEKLY') return W.addDays(s, -7);
  return `${W.addDays(s, -1).slice(0, 7)}-01`;
}
function dueAt(cl, start) {                                      // 'YYYY-MM-DD HH:MM' India time
  let d = start;
  if (cl.frequency === 'WEEKLY') d = W.addDays(start, Number(cl.weekday) || 0);
  if (cl.frequency === 'MONTHLY') d = `${start.slice(0, 8)}${String(Math.min(Number(cl.month_day) || 1, 28)).padStart(2, '0')}`;
  return `${d} ${cl.due_time || '10:00'}`;
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function periodLabel(freq, s) {
  if (freq === 'DAILY') return W.label(s);
  if (freq === 'WEEKLY') return `Week of ${Number(s.slice(8))} ${MON[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}`;
  return `${MON[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}`;
}
function istStamp(v) {                                           // Date -> 'YYYY-MM-DD HH:MM' India time
  if (!v) return null;
  const { date, minutes } = W.istNow(v instanceof Date ? v : new Date(v));
  return `${date} ${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
const nowStamp = () => istStamp(new Date());
function runState(cl, run, start, current) {
  const due = dueAt(cl, start);
  if (run && run.status === 'DONE') return istStamp(run.completed_at) > due ? 'LATE' : 'DONE';
  if (run && run.status === 'IN_PROGRESS' && current) return 'IN_PROGRESS';
  if (nowStamp() > due) return current ? 'OVERDUE' : 'MISSED';
  return 'PENDING';
}

const CL_SELECT = `SELECT c.*, t.name AS team_name, cl.name AS client_name, p.code AS project_code, p.name AS project_name,
       o.name AS owner_name, a.name AS assignee_name
  FROM checklists c LEFT JOIN teams t ON t.id = c.team_id LEFT JOIN clients cl ON cl.id = c.client_id
  LEFT JOIN projects p ON p.id = c.project_id LEFT JOIN users o ON o.id = c.owner_id LEFT JOIN users a ON a.id = c.assignee_id`;

async function history(c, cl, n) {
  const created = periodOf(cl.frequency, istStamp(cl.created_at).slice(0, 10)).start;
  const runs = Object.fromEntries((await c.query(`SELECT r.*, u.name AS done_by_name FROM checklist_runs r LEFT JOIN users u ON u.id = r.done_by
      WHERE r.checklist_id = :c`, { c: cl.id })).map((r) => [r.period_key, r]));
  let { start } = periodOf(cl.frequency, W.istToday());
  const out = [];
  for (let i = 0; i < n && start >= created; i += 1) {
    const { key } = periodOf(cl.frequency, start);
    const run = runs[key] || null;
    out.push({ key, start, label: periodLabel(cl.frequency, start), due: dueAt(cl, start), current: i === 0, state: runState(cl, run, start, i === 0),
      run: run && { id: run.id, status: run.status, done_by: run.done_by, done_by_name: run.done_by_name, minutes: run.minutes, completed_at: run.completed_at, started_at: run.started_at, note: run.note } });
    start = prevStart(cl.frequency, start);
  }
  return out;
}
function compliancePct(hist) {
  const counted = hist.filter((x) => !(x.current && ['PENDING', 'IN_PROGRESS'].includes(x.state)));
  return counted.length ? Math.round((100 * counted.filter((x) => ['DONE', 'LATE'].includes(x.state)).length) / counted.length) : null;
}

const isAdmin = (u) => [...EXEC, 'HR'].includes(u.role_code);
const canManage = (u, cl) => isAdmin(u) || (u.role_code === 'PM' && (!cl || cl.owner_id === u.id || cl.created_by === u.id));
const isTeamCl = (cl) => !!(cl.team_id && !cl.assignee_id);
async function canPerform(c, u, cl) {
  if (cl.assignee_id === u.id || cl.owner_id === u.id || EXEC.includes(u.role_code)) return true;
  return isTeamCl(cl) && (await U.myTeamIds(c, u.id)).includes(cl.team_id);
}
async function visible(c, u) {
  const rows = await c.query(`${CL_SELECT} WHERE c.is_active = 1 ORDER BY CASE c.frequency WHEN 'DAILY' THEN 0 WHEN 'WEEKLY' THEN 1 ELSE 2 END, c.name`);
  if (isAdmin(u)) return rows;
  const teams = await U.myTeamIds(c, u.id);
  return rows.filter((x) => x.owner_id === u.id || x.created_by === u.id || x.assignee_id === u.id || (x.team_id && teams.includes(x.team_id)));
}
async function getCl(c, id) {
  const cl = await c.one(`${CL_SELECT} WHERE c.id = :id`, { id });
  if (!cl) throw notFound('Checklist not found.');
  return cl;
}
/* Open checklists this person should do now (own, or their team's and not taken by a teammate). */
async function myDue(c, u) {
  const teams = await U.myTeamIds(c, u.id);
  const out = [];
  for (const cl of await visible(c, u)) {
    if (cl.assignee_id ? cl.assignee_id !== u.id : !(cl.team_id && teams.includes(cl.team_id))) continue;
    const [cur] = await history(c, cl, 1);
    if (!cur || ['DONE', 'LATE'].includes(cur.state)) continue;
    if (cur.run && cur.run.done_by && cur.run.done_by !== u.id) continue;
    out.push({ id: cl.id, name: cl.name, frequency: cl.frequency, team_name: cl.team_name, team: isTeamCl(cl), period: cur.key, label: cur.label, due: cur.due, state: cur.state });
  }
  return out;
}

/* ------------------------------------------------------------ list / my due */
router.get('/checklists', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const rows = [];
    for (const cl of await visible(c, me)) {
      if (FREQS.includes(req.query.freq) && cl.frequency !== req.query.freq) continue;
      const hist = await history(c, cl, HISTORY[cl.frequency]);
      rows.push({ ...cl, current: hist[0] || null, compliance: compliancePct(hist), can_manage: canManage(me, cl) });
    }
    return { rows, mine: await myDue(c, me), can_create: canManage(me) };
  });
  res.json(out);
}));
router.get('/my/checklists', h(async (req, res) => res.json(await db.read((c) => myDue(c, req.user)))));

/* ------------------------------------------------------------ create / edit */
async function save(c, me, b, cl) {
  const name = str(b.name, 200);
  if (!name) throw bad('Checklist name is required.');
  const frequency = FREQS.includes(b.frequency) ? b.frequency : 'DAILY';
  const dueTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.due_time || '')) ? b.due_time : '10:00';
  const items = (Array.isArray(b.items) ? b.items : []).map((x) => ({ id: int(x.id), item_text: str(x.item_text, 300), required: x.required === false || x.required === 0 ? 0 : 1 })).filter((x) => x.item_text);
  if (!items.length) throw bad('Add at least one item to tick.');
  if (items.length > 100) throw bad('Up to 100 items.');
  const teamId = int(b.team_id) || null; const assigneeId = int(b.assignee_id) || null;
  if (!teamId && !assigneeId) throw bad('Assign it to a person, or to a team (anyone in the team can take it).');
  if (assigneeId && !(await c.one('SELECT id FROM users WHERE id = :id AND is_active = 1', { id: assigneeId }))) throw bad('Pick an active person.');
  const vals = { name, description: str(b.description, 2000), frequency, team_id: teamId, client_id: int(b.client_id) || null, project_id: int(b.project_id) || null,
    owner_id: int(b.owner_id) || (cl ? cl.owner_id : me.id), assignee_id: assigneeId, due_time: dueTime,
    weekday: Math.min(6, Math.max(0, int(b.weekday) || 0)), month_day: Math.min(28, Math.max(1, int(b.month_day) || 1)),
    expected_minutes: int(b.expected_minutes) || null, is_active: b.is_active === false || b.is_active === 0 ? 0 : 1 };
  let id = cl && cl.id;
  if (cl) {
    await c.exec(`UPDATE checklists SET name = :name, description = :description, frequency = :frequency, team_id = :team_id, client_id = :client_id,
        project_id = :project_id, owner_id = :owner_id, assignee_id = :assignee_id, due_time = :due_time, weekday = :weekday, month_day = :month_day,
        expected_minutes = :expected_minutes, is_active = :is_active WHERE id = :id`, { ...vals, id });
  } else id = await c.insert('checklists', { ...vals, created_by: me.id, created_at: now() });
  const existing = await c.query('SELECT id FROM checklist_items WHERE checklist_id = :c', { c: id });
  const keep = new Set();
  let seq = 0;
  for (const it of items) {
    seq += 1;
    if (it.id && existing.some((e) => e.id === it.id)) {
      await c.exec('UPDATE checklist_items SET seq = :s, item_text = :t, required = :r, is_active = 1 WHERE id = :id', { s: seq, t: it.item_text, r: it.required, id: it.id });
      keep.add(it.id);
    } else keep.add(await c.insert('checklist_items', { checklist_id: id, seq, item_text: it.item_text, required: it.required, is_active: 1 }));
  }
  for (const e of existing) if (!keep.has(e.id)) await c.exec('UPDATE checklist_items SET is_active = 0 WHERE id = :id', { id: e.id });   // keeps history
  await U.log(c, me, 'checklist', id, cl ? 'Checklist updated' : 'Checklist created', `${name} · ${frequency} · ${items.length} items`);
  if (assigneeId && assigneeId !== me.id && (!cl || cl.assignee_id !== assigneeId)) await U.notify(c, me, [assigneeId], `You have a ${frequency.toLowerCase()} checklist: ${name}`, `/checklists/${id}`);
  if (!assigneeId && teamId && (!cl || cl.team_id !== teamId)) await U.notify(c, me, (await U.teamMemberIds(c, teamId)).filter((x) => x !== me.id), `New ${frequency.toLowerCase()} team checklist: ${name} - anyone in the team can take it`, `/checklists/${id}`);
  return id;
}
router.post('/checklists', h(async (req, res) => {
  if (!canManage(req.user)) throw forbidden('Only MD, AMD, HR and project managers create checklists.');
  res.json({ id: await db.tx((c) => save(c, req.user, req.body)) });
}));
router.put('/checklists/:id', h(async (req, res) => {
  await db.tx(async (c) => {
    const cl = await getCl(c, int(req.params.id));
    if (!canManage(req.user, cl)) throw forbidden();
    await save(c, req.user, req.body, cl);
  });
  res.json({ ok: true });
}));

/* ------------------------------------------------------------ detail + history */
router.get('/checklists/:id', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const cl = await getCl(c, int(req.params.id));
    const perform = await canPerform(c, me, cl);
    if (!(canManage(me, cl) || perform || (await visible(c, me)).some((x) => x.id === cl.id))) throw forbidden();
    const hist = await history(c, cl, HISTORY[cl.frequency]);
    const done = hist.filter((x) => x.run && x.run.minutes !== null && x.run.minutes !== undefined && ['DONE', 'LATE'].includes(x.state));
    const items = await c.query('SELECT id, seq, item_text, required FROM checklist_items WHERE checklist_id = :c AND is_active = 1 ORDER BY seq', { c: cl.id });
    return { checklist: cl, items: items.map((i) => ({ ...i, required: Number(i.required) === 1 })), history: hist, compliance: compliancePct(hist),
      avg_minutes: done.length ? Math.round(done.reduce((a, x) => a + Number(x.run.minutes), 0) / done.length) : null,
      can_manage: canManage(me, cl), can_perform: perform, team_mode: isTeamCl(cl) };
  });
  res.json(out);
}));

/* ------------------------------------------------------------ a run (one period) */
async function runFor(c, cl, period) {
  const hist = await history(c, cl, HISTORY[cl.frequency]);
  const hx = hist.find((x) => x.key === period) || hist[0];
  if (!hx) throw notFound('This checklist has no periods yet.');
  let run = await c.one('SELECT * FROM checklist_runs WHERE checklist_id = :c AND period_key = :k', { c: cl.id, k: hx.key });
  return { hx, run };
}
async function ensureRun(c, cl, hx) {
  let run = await c.one('SELECT * FROM checklist_runs WHERE checklist_id = :c AND period_key = :k', { c: cl.id, k: hx.key });
  if (!run) {
    try { await c.insert('checklist_runs', { checklist_id: cl.id, period_key: hx.key, period_start: hx.start, status: 'PENDING' }); } catch (e) { /* created by someone else just now */ }
    run = await c.one('SELECT * FROM checklist_runs WHERE checklist_id = :c AND period_key = :k', { c: cl.id, k: hx.key });
  }
  return run;
}
async function runItems(c, cl, runId) {
  return (await c.query(`SELECT i.id, i.seq, i.item_text, i.required, i.is_active, ri.checked, ri.note, ri.checked_at, u.name AS checked_by_name
      FROM checklist_items i LEFT JOIN checklist_run_items ri ON ri.item_id = i.id AND ri.run_id = :r LEFT JOIN users u ON u.id = ri.checked_by
      WHERE i.checklist_id = :c AND (i.is_active = 1 OR ri.run_id IS NOT NULL) ORDER BY i.seq`, { r: runId || 0, c: cl.id }))
    .map((i) => ({ ...i, required: Number(i.required) === 1, checked: Number(i.checked) === 1 }));
}

router.get('/checklists/:id/run', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const cl = await getCl(c, int(req.params.id));
    const perform = await canPerform(c, me, cl);
    if (!(perform || canManage(me, cl))) throw forbidden();
    const { hx, run } = await runFor(c, cl, String(req.query.period || ''));
    const by = run && run.done_by ? await c.one('SELECT name FROM users WHERE id = :id', { id: run.done_by }) : null;
    const takenOther = isTeamCl(cl) && run && run.done_by && run.done_by !== me.id && run.status !== 'DONE';
    return { checklist: cl, period: hx, run: run && { ...run, done_by_name: by ? by.name : null }, items: await runItems(c, cl, run && run.id),
      state: runState(cl, run, hx.start, hx.current), team_mode: isTeamCl(cl), taken_by_other: !!takenOther,
      can_edit: perform && (!run || run.status !== 'DONE') && !takenOther, can_manage: canManage(me, cl),
      can_release: !!(run && run.status !== 'DONE' && run.done_by && (run.done_by === me.id || canManage(me, cl))) };
  });
  res.json(out);
}));

router.post('/checklists/:id/run', h(async (req, res) => {
  const me = req.user; const b = req.body; const action = b.action;
  if (!['start', 'save', 'complete', 'release', 'reopen'].includes(action)) throw bad('Unknown action.');
  const out = await db.tx(async (c) => {
    const cl = await getCl(c, int(req.params.id));
    const perform = await canPerform(c, me, cl); const mgr = canManage(me, cl);
    if (!(perform || (['release', 'reopen'].includes(action) && mgr))) throw forbidden();
    const { hx } = await runFor(c, cl, String(b.period || ''));
    let run = await ensureRun(c, cl, hx);
    if (action === 'release') {
      if (run.status === 'DONE' || !run.done_by || !(run.done_by === me.id || mgr)) throw bad('Nothing to release.');
      await c.exec("UPDATE checklist_runs SET started_at = NULL, done_by = NULL, status = 'PENDING' WHERE id = :id", { id: run.id });
      await U.log(c, me, 'checklist', cl.id, 'Released back to the team', hx.label);
      if (cl.team_id) await U.notify(c, me, (await U.teamMemberIds(c, cl.team_id)).filter((x) => x !== me.id), `"${cl.name}" (${hx.label}) is free again - anyone in the team can take it`, `/checklists/${cl.id}/run?period=${hx.key}`);
      return { ok: true };
    }
    if (action === 'reopen') {
      if (!mgr) throw forbidden('Only the checklist manager can reopen a run.');
      if (run.status !== 'DONE') throw bad('Only a completed run can be reopened.');
      await c.exec("UPDATE checklist_runs SET status = 'IN_PROGRESS', completed_at = NULL WHERE id = :id", { id: run.id });
      await U.log(c, me, 'checklist', cl.id, 'Run reopened', hx.label);
      return { ok: true };
    }
    if (isTeamCl(cl) && run.done_by && run.done_by !== me.id && run.status !== 'DONE') {
      const by = await c.one('SELECT name FROM users WHERE id = :id', { id: run.done_by });
      throw bad(`${by ? by.name : 'A teammate'} has already taken this checklist.`);
    }
    if (run.status === 'DONE') throw bad('This checklist is already completed for this period.');
    if (!run.started_at) {
      const r = await c.exec("UPDATE checklist_runs SET started_at = :at, status = 'IN_PROGRESS', done_by = :me WHERE id = :id AND started_at IS NULL", { at: now(), me: me.id, id: run.id });
      if (!r.rowsAffected) throw bad('A teammate took this checklist a moment ago.');
      await U.log(c, me, 'checklist', cl.id, isTeamCl(cl) ? 'Taken & started' : 'Checklist started', hx.label);
      run = await c.one('SELECT * FROM checklist_runs WHERE id = :id', { id: run.id });
    }
    if (action === 'start') return { ok: true };
    const given = new Map((Array.isArray(b.items) ? b.items : []).map((x) => [int(x.item_id), x]));
    const items = await runItems(c, cl, run.id);
    const missing = [];
    for (const it of items) {
      const g = given.get(it.id) || {};
      const chk = g.checked ? 1 : 0; const note = str(g.note, 1000);
      const prev = await c.one('SELECT checked FROM checklist_run_items WHERE run_id = :r AND item_id = :i', { r: run.id, i: it.id });
      if (prev) {
        const changed = Number(prev.checked) !== chk;
        await c.exec(`UPDATE checklist_run_items SET checked = :chk, note = :n${changed ? ', checked_by = :me, checked_at = :at' : ''} WHERE run_id = :r AND item_id = :i`,
          { chk, n: note, r: run.id, i: it.id, ...(changed ? { me: me.id, at: now() } : {}) });
      } else await c.insert('checklist_run_items', { run_id: run.id, item_id: it.id, checked: chk, note, checked_by: chk ? me.id : null, checked_at: chk ? now() : null });
      if (it.required && Number(it.is_active) === 1 && !chk) missing.push(it.item_text);
    }
    await c.exec('UPDATE checklist_runs SET note = :n WHERE id = :id', { n: str(b.note, 4000), id: run.id });
    if (action === 'save') return { ok: true };
    if (missing.length) throw bad(`${missing.length} required item${missing.length === 1 ? ' is' : 's are'} not ticked: ${missing.slice(0, 3).join('; ')}${missing.length > 3 ? '…' : ''}`);
    let mins = int(b.minutes);
    if (!(mins > 0)) mins = Math.max(1, Math.round((Date.now() - new Date(run.started_at).getTime()) / 60000));
    await c.exec("UPDATE checklist_runs SET status = 'DONE', completed_at = :at, minutes = :m, done_by = :me WHERE id = :id", { at: now(), m: Math.min(mins, 1440), me: me.id, id: run.id });
    const late = nowStamp() > hx.due;
    await U.log(c, me, 'checklist', cl.id, `Checklist completed${late ? ' (late)' : ''}`, `${hx.label} · ${mins} min`);
    if (cl.owner_id && cl.owner_id !== me.id) await U.notify(c, me, [cl.owner_id], `${me.name} completed ${cl.name} (${hx.label}) in ${mins} min${late ? ' - late' : ''}`, `/checklists/${cl.id}`);
    return { ok: true, minutes: mins, late };
  });
  res.json(out);
}));

module.exports = { router, myDue, periodOf, isoWeek };
