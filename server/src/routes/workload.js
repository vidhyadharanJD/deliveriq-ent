/* Workload: who is free / busy / overloaded right now, plus what they delivered in the last N days.
   Load = open assigned tasks (+ 5 open follow-up rows count as one task) and open estimated hours.
   Thresholds: LOAD_BUSY (3), LOAD_OVER (5) tasks, HOURS_OVER (40) open estimated hours (env can change them).
   MD / AMD / HR see everyone; a PM sees themselves, their reportees, their teams and people working on their projects. */
const express = require('express');
const db = require('../db');
const A = require('../auth');
const U = require('../util');
const W = require('../workdays');
const L = require('../leave');
const { isDone } = require('./sheets');

const router = express.Router();
const { h, int } = U;
const BUSY = Number(process.env.LOAD_BUSY || 3); const OVER = Number(process.env.LOAD_OVER || 5); const HOURS = Number(process.env.HOURS_OVER || 40);
const LEVELS = { LEAVE: ['On leave', 'gray'], FREE: ['Free', 'green'], AVAILABLE: ['Available', 'green'], BUSY: ['Busy', 'amber'], OVER: ['Overloaded', 'red'] };

async function people(c, me) {
  if (['MD', 'AMD', 'HR'].includes(me.role_code)) {
    return c.query("SELECT id, name, designation, role_code, reporting_manager_id FROM users WHERE is_active = 1 AND role_code IN ('EMP','PM') ORDER BY name");
  }
  return c.query(`SELECT u.id, u.name, u.designation, u.role_code, u.reporting_manager_id FROM users u WHERE u.is_active = 1 AND (u.id = :me OR u.reporting_manager_id = :me
      OR u.id IN (SELECT m.user_id FROM team_members m JOIN teams t ON t.id = m.team_id WHERE t.manager_id = :me)
      OR u.id IN (SELECT t.assignee_id FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.pm_id = :me AND t.assignee_id IS NOT NULL)
      OR u.id IN (SELECT l.assignee_id FROM task_stage_log l JOIN tasks t ON t.id = l.task_id JOIN projects p ON p.id = t.project_id WHERE p.pm_id = :me))
      ORDER BY u.name`, { me: me.id });
}

async function loadMap(c) {
  const today = W.istToday();
  const act = Object.fromEntries((await c.query(`SELECT assignee_id, COUNT(*) AS n, SUM(COALESCE(est_hours, 0)) AS est,
      SUM(CASE WHEN due_date < :d THEN 1 ELSE 0 END) AS overdue, SUM(CASE WHEN priority IN ('Critical','High') THEN 1 ELSE 0 END) AS high
      FROM tasks WHERE status IN ('IN_PROGRESS','NEW') AND assignee_id IS NOT NULL GROUP BY assignee_id`, { d: today })).map((r) => [r.assignee_id, r]));
  const hold = Object.fromEntries((await c.query("SELECT assignee_id, COUNT(*) AS n FROM tasks WHERE status = 'ON_HOLD' AND assignee_id IS NOT NULL GROUP BY assignee_id")).map((r) => [r.assignee_id, Number(r.n)]));
  const fu = {};
  for (const r of await c.query('SELECT assignee_id, status FROM sheet_rows WHERE assignee_id IS NOT NULL')) if (!isDone(r.status)) fu[r.assignee_id] = (fu[r.assignee_id] || 0) + 1;
  const leave = {};
  for (const r of await L.approvedBetween(c, today, today)) leave[r.user_id] = { type: r.type_name, to: r.date_to, half: !!r.half_day };
  return { get(uid) {
    const a = act[uid] || {}; const n = Number(a.n || 0); const est = Number(a.est || 0); const f = fu[uid] || 0; const eff = n + f / 5;
    const lv = leave[uid];
    const level = lv && !lv.half ? 'LEAVE' : eff >= OVER || est >= HOURS ? 'OVER' : eff >= BUSY || est >= HOURS / 2 ? 'BUSY' : n === 0 && f === 0 ? 'FREE' : 'AVAILABLE';
    return { active: n, est_hours: Math.round(est * 10) / 10, overdue: Number(a.overdue || 0), high: Number(a.high || 0), hold: hold[uid] || 0, followups: f,
      level, label: LEVELS[level][0], color: LEVELS[level][1], leave: lv || null };
  } };
}

router.get('/workload', A.roles('MD', 'AMD', 'HR', 'PM'), h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const days = Math.min(365, Math.max(1, int(req.query.days) || 30));
    const since = new Date(Date.now() - days * 864e5);
    const from = W.addDays(W.istToday(), -days);
    let ps = await people(c, me);
    const team = int(req.query.team);
    if (team) { const ids = new Set(await U.teamMemberIds(c, team)); ps = ps.filter((p) => ids.has(p.id)); }
    const lm = await loadMap(c);
    const stages = Object.fromEntries((await c.query(`SELECT assignee_id, COUNT(*) AS n, SUM(COALESCE(hours_spent, 0)) AS hrs FROM task_stage_log
        WHERE outcome = 'COMPLETED' AND completed_at >= :s AND assignee_id IS NOT NULL GROUP BY assignee_id`, { s: since })).map((r) => [r.assignee_id, r]));
    const done = Object.fromEntries((await c.query(`SELECT assignee_id, COUNT(*) AS n FROM tasks WHERE status = 'COMPLETED' AND completed_at >= :s
        AND assignee_id IS NOT NULL GROUP BY assignee_id`, { s: since })).map((r) => [r.assignee_id, Number(r.n)]));
    const hrs = Object.fromEntries((await c.query('SELECT user_id, SUM(hours) AS h FROM timesheet_entries WHERE work_date >= :f GROUP BY user_id', { f: from })).map((r) => [r.user_id, Number(r.h)]));
    const teamsOf = {};
    for (const r of await c.query('SELECT m.user_id, t.name FROM team_members m JOIN teams t ON t.id = m.team_id WHERE t.is_active = 1')) (teamsOf[r.user_id] = teamsOf[r.user_id] || []).push(r.name);
    const rows = ps.map((p) => ({ ...p, teams: teamsOf[p.id] || [], ...lm.get(p.id),
      stages_done: Number((stages[p.id] || {}).n || 0), tasks_done: done[p.id] || 0, hours_logged: Math.round((hrs[p.id] || 0) * 10) / 10 }));
    const order = { OVER: 0, BUSY: 1, AVAILABLE: 2, FREE: 3, LEAVE: 4 };
    rows.sort((a, b) => order[a.level] - order[b.level] || b.active - a.active || a.name.localeCompare(b.name));
    const counts = Object.fromEntries(Object.keys(LEVELS).map((k) => [k, rows.filter((r) => r.level === k).length]));
    return { days, rows, counts, levels: LEVELS, thresholds: { busy: BUSY, over: OVER, hours: HOURS },
      teams: await c.query('SELECT id, name FROM teams WHERE is_active = 1 ORDER BY name') };
  });
  res.json(out);
}));

/* Open work of one person (drill-down). */
router.get('/workload/:person', A.roles('MD', 'AMD', 'HR', 'PM'), h(async (req, res) => {
  const out = await db.read(async (c) => {
    const uid = int(req.params.person);
    if (!(await people(c, req.user)).some((p) => p.id === uid)) throw U.forbidden();
    const { TASK_SELECT } = require('./tasks');
    const { myFollowups } = require('./sheets');
    return { tasks: (await c.query(`${TASK_SELECT} WHERE t.assignee_id = :u AND t.status IN ('NEW','IN_PROGRESS','ON_HOLD') ORDER BY t.due_date, t.id`, { u: uid }))
      .map((t) => ({ ...t, stage_count: Number(t.stage_count), hours_logged: Number(t.hours_logged) })), followups: await myFollowups(c, uid) };
  });
  res.json(out);
}));

module.exports = { router, loadMap };
