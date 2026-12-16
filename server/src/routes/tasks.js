/* Tasks: modules, simple tasks and staged tasks (the old DeliverIQ flow), team queues, comments, documents,
   self-added tasks from the timesheet, All Tasks list.
   Simple task  : no stages; status NEW -> IN_PROGRESS -> COMPLETED (assignee or PM changes it).
   Staged task  : stages copied from the project workflow / a workflow / one single step. The PM routes the current stage
                  to a person or a team queue; a team member picks it up (or releases it); the assignee completes the stage
                  with a note + hours (hours also go into that day's timesheet); the PM routes the next stage or closes. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const config = require('../config');
const U = require('../util');
const W = require('../workdays');
const L = require('../leave');

const router = express.Router();
const { h, bad, forbidden, notFound, str, int, day, now, EXEC, PRIORITIES } = U;
const isExec = (u) => EXEC.includes(u.role_code);
const seesAll = (u) => isExec(u) || u.role_code === 'HR';
const SIMPLE_STATUSES = ['NEW', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED'];
const ASSIGNEE_STATUSES = ['NEW', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED'];
const OPEN = ['NEW', 'AWAITING_PICKUP', 'IN_PROGRESS', 'PENDING_PM', 'ON_HOLD'];
const { TASK_TYPES, MODULE_KINDS } = U;

const TASK_SELECT = `SELECT t.id, t.code, t.title, t.description, t.acceptance, t.priority, t.due_date, t.est_hours, t.status, t.assignee_id, t.project_id,
       t.module_id, t.team_id, t.flow, t.current_seq, t.task_type, t.self_added, t.created_at, t.completed_at,
       u.name AS assignee_name, tq.name AS team_name, md.code AS module_code, md.name AS module_name,
       p.code AS project_code, p.name AS project_name, p.pm_id, cl.name AS client_name, dv.name AS division_name,
       (SELECT s.name FROM task_stages s WHERE s.task_id = t.id AND s.seq = t.current_seq) AS stage_name,
       (SELECT COUNT(*) FROM task_stages s WHERE s.task_id = t.id) AS stage_count,
       (SELECT COALESCE(SUM(e.hours), 0) FROM timesheet_entries e WHERE e.task_id = t.id) AS hours_logged
  FROM tasks t JOIN projects p ON p.id = t.project_id JOIN clients cl ON cl.id = p.client_id
  LEFT JOIN client_divisions dv ON dv.id = p.division_id LEFT JOIN users u ON u.id = t.assignee_id
  LEFT JOIN teams tq ON tq.id = t.team_id LEFT JOIN modules md ON md.id = t.module_id`;

/* ------------------------------------------------------------ access */
async function project(c, id) {
  const p = await c.one('SELECT id, code, name, pm_id, client_id, team_id, status, workflow_id FROM projects WHERE id = :id', { id });
  if (!p) throw notFound('Project not found.');
  return p;
}
const canManage = (u, p) => isExec(u) || p.pm_id === u.id;
async function myTeamIds(c, uid) { return (await c.query('SELECT team_id FROM team_members WHERE user_id = :u', { u: uid })).map((r) => r.team_id); }
async function canViewProject(c, u, p) {
  if (seesAll(u) || p.pm_id === u.id) return true;
  if (p.team_id && (await myTeamIds(c, u.id)).includes(p.team_id)) return true;
  return !!(await c.one('SELECT id FROM tasks WHERE project_id = :p AND assignee_id = :u FETCH FIRST 1 ROWS ONLY', { p: p.id, u: u.id }));
}
async function getTask(c, id) {
  const t = await c.one(`${TASK_SELECT} WHERE t.id = :id`, { id });
  if (!t) throw notFound('Task not found.');
  t.stage_count = Number(t.stage_count); t.hours_logged = Number(t.hours_logged); t.self_added = Number(t.self_added) === 1;
  return t;
}
async function canViewTask(c, u, t) {
  if (seesAll(u) || t.pm_id === u.id || t.assignee_id === u.id) return true;
  if (t.team_id && (await myTeamIds(c, u.id)).includes(t.team_id)) return true;
  if (await c.one('SELECT id FROM task_stage_log WHERE task_id = :t AND assignee_id = :u FETCH FIRST 1 ROWS ONLY', { t: t.id, u: u.id })) return true;
  return canViewProject(c, u, await project(c, t.project_id));
}
/* Projects a person may add their own tasks to: active projects they manage, whose delivery team they are in, or where they have tasks. */
async function myProjects(c, u) {
  const teams = await myTeamIds(c, u.id);
  const tl = db.inList('tm', teams.length ? teams : [0]);
  return c.query(`SELECT p.id, p.code, p.name, cl.name AS client_name FROM projects p JOIN clients cl ON cl.id = p.client_id
     WHERE p.status IN ('ACTIVE','ON_HOLD') AND (p.pm_id = :me OR p.team_id IN (${tl.sql})
       OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.assignee_id = :me)) ORDER BY p.code`, { me: u.id, ...tl.binds });
}

/* ------------------------------------------------------------ helpers */
async function nextTaskCode(c, p) {
  let n = Number((await c.one('SELECT COUNT(*) AS n FROM tasks WHERE project_id = :p', { p: p.id })).n) + 1;
  for (;;) {
    const code = `${p.code}-T${String(n).padStart(3, '0')}`.slice(0, 60);
    if (!(await c.one('SELECT id FROM tasks WHERE code = :c', { c: code }))) return code;
    n += 1;
  }
}
async function activeUser(c, id) {
  if (!id) return null;
  const u = await c.one('SELECT id, name FROM users WHERE id = :id AND is_active = 1', { id });
  if (!u) throw bad('Pick an active person.');
  return u;
}
async function activeTeam(c, id) {
  const t = id ? await c.one('SELECT id, name FROM teams WHERE id = :id AND is_active = 1', { id }) : null;
  if (!t) throw bad('Pick a team.');
  return t;
}
async function checkModule(c, projectId, moduleId) {
  if (!moduleId) return null;
  const m = await c.one('SELECT id, project_id FROM modules WHERE id = :id', { id: moduleId });
  if (!m || m.project_id !== projectId) throw bad('That module belongs to another project.');
  return m.id;
}
async function teamMemberIds(c, teamId) {
  return (await c.query('SELECT m.user_id FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = :t AND u.is_active = 1', { t: teamId })).map((r) => r.user_id);
}
function fields(b) {
  const title = str(b.title, 200);
  if (!title) throw bad('Task title is required.');
  const est = b.est_hours === '' || b.est_hours === null || b.est_hours === undefined ? null : Number(b.est_hours);
  if (est !== null && !(est >= 0 && est <= 10000)) throw bad('Estimated hours must be a number.');
  return { title, description: str(b.description, 20000), acceptance: str(b.acceptance, 20000), priority: PRIORITIES.includes(b.priority) ? b.priority : 'Medium',
    task_type: TASK_TYPES.includes(b.task_type) ? b.task_type : 'Enhancement', due_date: day(b.due_date), est_hours: est };
}
/* Workflows a task in this project may use: company-wide, this client's, and this project's PM's (active only). */
async function workflowsFor(c, p) {
  const ws = await c.query(`SELECT w.id, w.name, w.scope, w.is_default FROM workflows w WHERE w.is_active = 1
      AND (w.scope = 'GLOBAL' OR (w.scope = 'CLIENT' AND w.client_id = :cl) OR (w.scope = 'PM' AND w.pm_id = :pm)) ORDER BY w.is_default DESC, w.name`,
    { cl: p.client_id || 0, pm: p.pm_id || 0 });
  if (!ws.length) return [];
  const il = db.inList('w', ws.map((w) => w.id));
  const st = await c.query(`SELECT s.workflow_id, s.seq, s.name, s.default_team_id, s.require_doc, t.name AS team_name FROM workflow_stages s
      LEFT JOIN teams t ON t.id = s.default_team_id WHERE s.workflow_id IN (${il.sql}) ORDER BY s.workflow_id, s.seq`, il.binds);
  return ws.map((w) => ({ ...w, is_default: Number(w.is_default) === 1, stages: st.filter((x) => x.workflow_id === w.id).map(({ workflow_id: x, ...r }) => ({ ...r, require_doc: Number(r.require_doc) === 1 })) }))
    .filter((w) => w.stages.length);
}
/* Stages for a new task - the workflow is chosen per task: simple (none) | single (one step) | wf:<id>.
   'project' (stages kept on older projects) still works for anything created before workflows moved to tasks. */
async function stagesFor(c, p, flow, b) {
  if (!flow || flow === 'simple') return { label: null, stages: [], wf: null };
  if (flow === 'single') return { label: 'Single step', wf: null, stages: [{ name: str(b.single_name, 120) || 'Complete the work', description: null, default_team_id: int(b.team_id) || null, require_doc: b.single_doc ? 1 : 0 }] };
  if (String(flow).startsWith('wf:')) {
    const wid = int(String(flow).slice(3));
    const w = (await workflowsFor(c, p)).find((x) => x.id === wid);
    if (!w) throw bad('That workflow is not available for this project (inactive, or made for another client / PM).');
    const st = await c.query('SELECT name, description, default_team_id, require_doc FROM workflow_stages WHERE workflow_id = :id ORDER BY seq', { id: wid });
    return { label: w.name, stages: st, wf: wid };
  }
  const st = await c.query('SELECT name, description, default_team_id, require_doc FROM project_stages WHERE project_id = :p ORDER BY seq', { p: p.id });
  if (!st.length) throw bad('Choose how the task is done: simple, one stage, or a workflow.');
  return { label: 'Project workflow', stages: st, wf: null };
}
/* Every new task is assigned when it is created - to a person or to a team queue. */
function needAssign(b) {
  const kind = b.assign_type || (int(b.assignee_id) ? 'user' : null);
  if (kind === 'user' && int(b.user_id || b.assignee_id)) return;
  if (kind === 'team' && int(b.team_id)) return;
  throw bad('Assign the task: choose a person or a team queue.');
}
/* Hours entered when completing a stage go into that person's timesheet for today (added to the same task's entry). */
async function addTimesheetHours(c, userId, task, hours, note) {
  const d = W.istToday();
  const e = await c.one('SELECT id, hours, note FROM timesheet_entries WHERE user_id = :u AND work_date = :d AND task_id = :t', { u: userId, d, t: task.id });
  if (e) await c.exec('UPDATE timesheet_entries SET hours = :hrs, note = :n, updated_at = :at WHERE id = :id',
    { hrs: Math.min(24, Number(e.hours) + hours), n: [e.note, note].filter(Boolean).join(' · ').slice(0, 1000), at: now(), id: e.id });
  else await c.insert('timesheet_entries', { user_id: userId, work_date: d, project_id: task.project_id, task_id: task.id, hours, note: (note || '').slice(0, 1000), created_at: now(), updated_at: now() });
}

/* Create one task (simple or staged) and optionally assign it. Returns { id, code }. */
async function createTask(c, me, p, b, opts = {}) {
  const f = fields(b);
  const moduleId = await checkModule(c, p.id, int(b.module_id));
  const flow = await stagesFor(c, p, b.flow, b);
  const code = await nextTaskCode(c, p);
  const id = await c.insert('tasks', { ...f, project_id: p.id, module_id: moduleId, code, flow: flow.label, workflow_id: flow.wf, status: 'NEW', current_seq: 1,
    self_added: opts.self ? 1 : 0, created_by: me.id, created_at: now(), updated_at: now() });
  let i = 0;
  for (const s of flow.stages) {
    i += 1;
    await c.insert('task_stages', { task_id: id, seq: i, name: String(s.name).slice(0, 120), description: s.description || null,
      default_team_id: s.default_team_id || null, require_doc: Number(s.require_doc) ? 1 : 0 });
  }
  await U.log(c, me, 'task', id, opts.self ? 'Task added by the employee' : 'Task created', `${code} · ${f.title}${flow.label ? ` · ${flow.label}` : ''}`);
  await U.log(c, me, 'project', p.id, 'Task added', `${code} · ${f.title}`);
  const kind = b.assign_type || (int(b.assignee_id) ? 'user' : null);
  if (kind === 'user' || kind === 'team') {
    await assign(c, me, await getTask(c, id), { assign_type: kind, user_id: int(b.user_id || b.assignee_id), team_id: int(b.team_id), seq: 1 }, true);
  }
  return { id, code };
}

/* Assign (route) a task. Simple task: set the assignee / team queue. Staged task: open a run of stage `seq`. */
async function assign(c, me, t, b, fromCreate) {
  if (['COMPLETED', 'CANCELLED'].includes(t.status)) throw bad('This task is closed.');
  const kind = b.assign_type;
  const user = kind === 'user' ? await activeUser(c, int(b.user_id)) : null;
  if (user) { const why = await L.blockReason(c, user.id); if (why) throw bad(why); }
  const team = kind === 'team' ? await activeTeam(c, int(b.team_id)) : null;
  if (!user && !team) throw bad('Choose a person or a team.');
  const note = str(b.note, 4000);
  const status = user ? 'IN_PROGRESS' : 'AWAITING_PICKUP';
  if (!t.stage_count) {
    await c.exec('UPDATE tasks SET assignee_id = :a, team_id = :tm, status = :st, updated_at = :at WHERE id = :id',
      { a: user ? user.id : null, tm: team ? team.id : null, st: user ? (t.status === 'NEW' || t.status === 'AWAITING_PICKUP' ? 'NEW' : t.status) : 'AWAITING_PICKUP', at: now(), id: t.id });
  } else {
    const seq = int(b.seq) || t.current_seq;
    const stage = await c.one('SELECT name FROM task_stages WHERE task_id = :t AND seq = :s', { t: t.id, s: seq });
    if (!stage) throw bad('Unknown stage.');
    const open = await c.one('SELECT id, seq, assignee_id FROM task_stage_log WHERE task_id = :t AND completed_at IS NULL ORDER BY id DESC FETCH FIRST 1 ROWS ONLY', { t: t.id });
    if (open) {
      const outcome = seq === open.seq ? 'REASSIGNED' : seq < open.seq ? 'SENT_BACK' : 'SKIPPED';
      await c.exec('UPDATE task_stage_log SET completed_at = :at, outcome = :o WHERE id = :id', { at: now(), o: outcome, id: open.id });
      if (open.assignee_id && (!user || open.assignee_id !== user.id)) await U.notify(c, me, [open.assignee_id], `${t.code} was reassigned by ${me.name}`, `/tasks/${t.id}`);
    }
    await c.exec('UPDATE tasks SET current_seq = :s, status = :st, assignee_id = :a, team_id = :tm, updated_at = :at WHERE id = :id',
      { s: seq, st: status, a: user ? user.id : null, tm: team ? team.id : null, at: now(), id: t.id });
    await c.insert('task_stage_log', { task_id: t.id, seq, stage_name: stage.name, assignee_id: user ? user.id : null, team_id: team ? team.id : null,
      assigned_by: me.id, assigned_at: now(), picked_at: user ? now() : null, note });
    t.stage_name = stage.name;
  }
  const who = user ? user.name : `team ${team.name}`;
  await U.log(c, me, 'task', t.id, fromCreate ? 'Assigned' : 'Routed', `${t.stage_name ? `${t.stage_name} → ` : ''}${who}${note ? ` - ${note}` : ''}`);
  const msg = `${t.code}${t.stage_name ? ` · ${t.stage_name}` : ''}: ${t.title}`;
  if (user && user.id !== me.id) await U.notify(c, me, [user.id], `${me.name} assigned you ${msg}`, `/tasks/${t.id}`);
  if (team) await U.notify(c, me, await teamMemberIds(c, team.id), `New item in your team queue - ${msg}`, '/my-work');
}

/* ============================================================ modules */
router.get('/projects/:id/modules', h(async (req, res) => {
  const out = await db.read(async (c) => {
    const p = await project(c, int(req.params.id));
    if (!(await canViewProject(c, req.user, p))) throw forbidden();
    const mods = await c.query(`SELECT m.*, (SELECT COUNT(*) FROM tasks t WHERE t.module_id = m.id AND t.status <> 'CANCELLED') AS tasks,
        (SELECT COUNT(*) FROM tasks t WHERE t.module_id = m.id AND t.status = 'COMPLETED') AS done,
        (SELECT COALESCE(SUM(e.hours), 0) FROM timesheet_entries e JOIN tasks t ON t.id = e.task_id WHERE t.module_id = m.id) AS hours
      FROM modules m WHERE m.project_id = :p ORDER BY m.code`, { p: p.id });
    return { modules: mods.map((m) => ({ ...m, tasks: Number(m.tasks), done: Number(m.done), hours: Number(m.hours) })), kinds: MODULE_KINDS, can_manage: canManage(req.user, p) };
  });
  res.json(out);
}));
async function saveModule(c, me, p, b, m) {
  const name = str(b.name, 150);
  if (!name) throw bad('Module name is required.');
  const vals = { name, kind: MODULE_KINDS.includes(b.kind) ? b.kind : 'Implementation', description: str(b.description, 2000), start_date: day(b.start_date), target_date: day(b.target_date) };
  if (m) {
    const st = ['ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED'].includes(b.status) ? b.status : m.status;
    await c.exec('UPDATE modules SET name = :name, kind = :kind, description = :description, start_date = :start_date, target_date = :target_date, status = :st WHERE id = :id', { ...vals, st, id: m.id });
    await U.log(c, me, 'project', p.id, 'Module updated', `${m.code} · ${name}`);
    return m.id;
  }
  let n = Number((await c.one('SELECT COUNT(*) AS n FROM modules WHERE project_id = :p', { p: p.id })).n) + 1;
  while (await c.one('SELECT id FROM modules WHERE project_id = :p AND code = :c', { p: p.id, c: `M${String(n).padStart(2, '0')}` })) n += 1;
  const code = `M${String(n).padStart(2, '0')}`;
  const id = await c.insert('modules', { ...vals, project_id: p.id, code, status: 'ACTIVE', created_by: me.id, created_at: now() });
  await U.log(c, me, 'project', p.id, 'Module added', `${code} · ${vals.kind} · ${name}`);
  return id;
}
router.post('/projects/:id/modules', h(async (req, res) => {
  const out = await db.tx(async (c) => {
    const p = await project(c, int(req.params.id));
    if (!canManage(req.user, p)) throw forbidden('Only the project manager (or MD / AMD) can add modules.');
    return { id: await saveModule(c, req.user, p, req.body) };
  });
  res.json(out);
}));
router.put('/modules/:id', h(async (req, res) => {
  await db.tx(async (c) => {
    const m = await c.one('SELECT * FROM modules WHERE id = :id', { id: int(req.params.id) });
    if (!m) throw notFound();
    const p = await project(c, m.project_id);
    if (!canManage(req.user, p)) throw forbidden('Only the project manager (or MD / AMD) can edit modules.');
    await saveModule(c, req.user, p, req.body, m);
  });
  res.json({ ok: true });
}));

/* ============================================================ tasks of a project */
router.get('/projects/:id/tasks', h(async (req, res) => {
  const out = await db.read(async (c) => {
    const p = await project(c, int(req.params.id));
    if (!(await canViewProject(c, req.user, p))) throw forbidden();
    const tasks = await c.query(`${TASK_SELECT} WHERE t.project_id = :p
      ORDER BY md.code, CASE t.status WHEN 'IN_PROGRESS' THEN 0 WHEN 'AWAITING_PICKUP' THEN 1 WHEN 'PENDING_PM' THEN 2 WHEN 'NEW' THEN 3 WHEN 'ON_HOLD' THEN 4 WHEN 'COMPLETED' THEN 5 ELSE 6 END, t.due_date, t.id`, { p: p.id });
    const modules = await c.query('SELECT id, code, name, status FROM modules WHERE project_id = :p ORDER BY code', { p: p.id });
    const workflows = await workflowsFor(c, p);
    return { tasks: tasks.map((t) => ({ ...t, stage_count: Number(t.stage_count), hours_logged: Number(t.hours_logged), self_added: Number(t.self_added) === 1 })),
      modules, workflows, task_types: TASK_TYPES, can_manage: canManage(req.user, p) };
  });
  res.json(out);
}));

router.post('/projects/:id/tasks', h(async (req, res) => {
  const me = req.user;
  const out = await db.tx(async (c) => {
    const p = await project(c, int(req.params.id));
    if (!canManage(me, p)) throw forbidden('Only the project manager (or MD / AMD) can add tasks.');
    if (['COMPLETED', 'CANCELLED'].includes(p.status)) throw bad('This project is closed.');
    needAssign(req.body);
    return createTask(c, me, p, req.body);
  });
  res.json(out);
}));

/* Quick add: one task per line (simple tasks), same module / assignee / due date for all. */
router.post('/projects/:id/tasks/quick', h(async (req, res) => {
  const me = req.user;
  const lines = String(req.body.lines || '').split('\n').map((l) => l.replace(/^[\s\-*•\d.)]+/, '').trim()).filter(Boolean).slice(0, 200);
  if (!lines.length) throw bad('Type one task per line.');
  const out = await db.tx(async (c) => {
    const p = await project(c, int(req.params.id));
    if (!canManage(me, p)) throw forbidden('Only the project manager (or MD / AMD) can add tasks.');
    if (['COMPLETED', 'CANCELLED'].includes(p.status)) throw bad('This project is closed.');
    needAssign(req.body);
    const ids = [];
    for (const title of lines) {
      ids.push((await createTask(c, me, p, { ...req.body, title, flow: req.body.flow === 'single' ? 'single' : 'simple', single_name: title.slice(0, 120) })).code);
    }
    return { created: ids.length, codes: ids };
  });
  res.json(out);
}));

router.put('/tasks/:id', h(async (req, res) => {
  const me = req.user;
  await db.tx(async (c) => {
    const t = await getTask(c, int(req.params.id));
    const p = await project(c, t.project_id);
    if (!canManage(me, p)) throw forbidden('Only the project manager (or MD / AMD) can edit tasks.');
    const f = fields(req.body);
    const moduleId = await checkModule(c, p.id, int(req.body.module_id));
    await c.exec(`UPDATE tasks SET title = :title, description = :description, acceptance = :acceptance, priority = :priority, task_type = :task_type,
                  due_date = :due_date, est_hours = :est_hours, module_id = :m, updated_at = :at WHERE id = :id`, { ...f, m: moduleId, at: now(), id: t.id });
    await U.log(c, me, 'task', t.id, 'Task details updated', f.title);
    // simple tasks: assignee / status can be changed from the same form
    if (!t.stage_count && req.body.assignee_id !== undefined) {
      const who = await activeUser(c, int(req.body.assignee_id));
      if (who && who.id !== t.assignee_id) { const why = await L.blockReason(c, who.id); if (why) throw bad(why); }
      const st = SIMPLE_STATUSES.includes(req.body.status) ? req.body.status : t.status === 'AWAITING_PICKUP' && who ? 'NEW' : t.status;
      await c.exec('UPDATE tasks SET assignee_id = :a, team_id = :tm, status = :st, completed_at = :done WHERE id = :id',
        { a: who ? who.id : null, tm: who ? null : t.team_id, st, done: st === 'COMPLETED' ? (t.completed_at || now()) : null, id: t.id });
      if (who && who.id !== t.assignee_id && who.id !== me.id) await U.notify(c, me, [who.id], `${me.name} assigned you a task: ${t.code} · ${f.title}`, `/tasks/${t.id}`);
    }
  });
  res.json({ ok: true });
}));

/* Simple tasks only: status by the assignee or the PM. */
router.post('/tasks/:id/status', h(async (req, res) => {
  const me = req.user; const st = req.body.status;
  await db.tx(async (c) => {
    const t = await getTask(c, int(req.params.id));
    if (t.stage_count) throw bad('This task follows stages - use the actions on the task page.');
    const p = await project(c, t.project_id);
    const mgr = canManage(me, p);
    if (!mgr && t.assignee_id !== me.id) throw forbidden('Only the assignee or the project manager can change this task.');
    if (!(mgr ? SIMPLE_STATUSES : ASSIGNEE_STATUSES).includes(st)) throw bad('That status is not allowed.');
    await c.exec('UPDATE tasks SET status = :st, completed_at = :done, updated_at = :at WHERE id = :id', { st, done: st === 'COMPLETED' ? now() : null, at: now(), id: t.id });
    await U.log(c, me, 'task', t.id, 'Status changed', `${t.status} → ${st}`);
    await U.log(c, me, 'project', p.id, 'Task status changed', `${t.code} · ${t.title}: ${t.status} → ${st}`);
    if (st === 'COMPLETED' && p.pm_id && p.pm_id !== me.id) await U.notify(c, me, [p.pm_id], `${me.name} completed ${t.code} · ${t.title}`, `/tasks/${t.id}`);
  });
  res.json({ ok: true });
}));

/* ============================================================ task page + staged actions */
router.get('/tasks/:id', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const t = await getTask(c, int(req.params.id));
    if (!(await canViewTask(c, me, t))) throw forbidden();
    const p = await project(c, t.project_id);
    const [stages, runs, comments, docs, activity, modules] = await Promise.all([
      c.query('SELECT s.seq, s.name, s.description, s.require_doc, tm.name AS team_name, s.default_team_id FROM task_stages s LEFT JOIN teams tm ON tm.id = s.default_team_id WHERE s.task_id = :t ORDER BY s.seq', { t: t.id }),
      c.query(`SELECT l.*, a.name AS assignee_name, tm.name AS team_name, b.name AS assigned_by_name FROM task_stage_log l LEFT JOIN users a ON a.id = l.assignee_id
                 LEFT JOIN teams tm ON tm.id = l.team_id LEFT JOIN users b ON b.id = l.assigned_by WHERE l.task_id = :t ORDER BY l.id`, { t: t.id }),
      c.query("SELECT cm.id, cm.body, cm.created_at, u.name AS user_name, u.id AS user_id FROM comments cm JOIN users u ON u.id = cm.user_id WHERE cm.entity_type = 'task' AND cm.entity_id = :t ORDER BY cm.id", { t: t.id }),
      c.query("SELECT d.id, d.filename, d.size_bytes, d.description, d.stage_seq, d.created_at, u.name AS uploader FROM documents d LEFT JOIN users u ON u.id = d.uploaded_by WHERE d.entity_type = 'task' AND d.entity_id = :t ORDER BY d.id DESC", { t: t.id }),
      c.query("SELECT a.id, a.action, a.details, a.created_at, u.name AS user_name FROM activity a LEFT JOIN users u ON u.id = a.user_id WHERE a.entity_type = 'task' AND a.entity_id = :t ORDER BY a.id DESC FETCH FIRST 100 ROWS ONLY", { t: t.id }),
      c.query('SELECT id, code, name FROM modules WHERE project_id = :p ORDER BY code', { p: t.project_id }),
    ]);
    const inTeam = !!(t.team_id && (await myTeamIds(c, me.id)).includes(t.team_id));
    const mgr = canManage(me, p);
    const closed = ['COMPLETED', 'CANCELLED'].includes(t.status);
    return { task: t, stages: stages.map((s) => ({ ...s, require_doc: Number(s.require_doc) === 1 })), runs, comments, documents: docs, activity, modules, task_types: TASK_TYPES,
      can: { manage: mgr, edit: mgr, route: mgr && !closed, pickup: inTeam && t.status === 'AWAITING_PICKUP' && !t.assignee_id,
        release: t.assignee_id === me.id && !!t.team_id && t.status === 'IN_PROGRESS' && t.stage_count > 0,
        complete: t.assignee_id === me.id && t.status === 'IN_PROGRESS' && t.stage_count > 0,
        close: mgr && t.status === 'PENDING_PM' && t.current_seq >= t.stage_count, hold: mgr && !closed && t.status !== 'ON_HOLD', resume: mgr && t.status === 'ON_HOLD',
        cancel: mgr && !closed, status: !t.stage_count && (mgr || t.assignee_id === me.id), comment: true, upload: !closed || mgr } };
  });
  res.json(out);
}));

router.post('/tasks/:id/route', h(async (req, res) => {
  await db.tx(async (c) => {
    const t = await getTask(c, int(req.params.id));
    if (!canManage(req.user, await project(c, t.project_id))) throw forbidden('Only the project manager (or MD / AMD) can assign this task.');
    await assign(c, req.user, t, req.body, false);
  });
  res.json({ ok: true });
}));

router.post('/tasks/:id/pickup', h(async (req, res) => {
  const me = req.user;
  await db.tx(async (c) => {
    const t = await getTask(c, int(req.params.id));
    if (!t.team_id || !(await myTeamIds(c, me.id)).includes(t.team_id)) throw forbidden('This item is not in your team queue.');
    const r = await c.exec("UPDATE tasks SET assignee_id = :me, status = :st, updated_at = :at WHERE id = :id AND status = 'AWAITING_PICKUP' AND assignee_id IS NULL",
      { me: me.id, st: t.stage_count ? 'IN_PROGRESS' : 'NEW', at: now(), id: t.id });
    if (!r.rowsAffected) throw bad('Someone else already picked up this item.');
    const open = await c.one('SELECT id FROM task_stage_log WHERE task_id = :t AND completed_at IS NULL ORDER BY id DESC FETCH FIRST 1 ROWS ONLY', { t: t.id });
    if (open) await c.exec('UPDATE task_stage_log SET assignee_id = :me, picked_at = :at WHERE id = :id', { me: me.id, at: now(), id: open.id });
    await U.log(c, me, 'task', t.id, 'Picked up from the team queue', `${t.stage_name || ''} (${t.team_name})`);
    if (t.pm_id && t.pm_id !== me.id) await U.notify(c, me, [t.pm_id], `${me.name} picked up ${t.code}${t.stage_name ? ` (${t.stage_name})` : ''}`, `/tasks/${t.id}`);
  });
  res.json({ ok: true });
}));

router.post('/tasks/:id/release', h(async (req, res) => {
  const me = req.user;
  await db.tx(async (c) => {
    const t = await getTask(c, int(req.params.id));
    if (t.assignee_id !== me.id || !t.team_id) throw forbidden('Only the person who picked it up can release it to the team queue.');
    await c.exec("UPDATE tasks SET assignee_id = NULL, status = 'AWAITING_PICKUP', updated_at = :at WHERE id = :id", { at: now(), id: t.id });
    const open = await c.one('SELECT id FROM task_stage_log WHERE task_id = :t AND completed_at IS NULL ORDER BY id DESC FETCH FIRST 1 ROWS ONLY', { t: t.id });
    if (open) await c.exec('UPDATE task_stage_log SET assignee_id = NULL, picked_at = NULL WHERE id = :id', { id: open.id });
    await U.log(c, me, 'task', t.id, 'Released back to the team queue', str(req.body.note, 1000));
    if (t.pm_id && t.pm_id !== me.id) await U.notify(c, me, [t.pm_id], `${me.name} released ${t.code} back to ${t.team_name}`, `/tasks/${t.id}`);
  });
  res.json({ ok: true });
}));

router.post('/tasks/:id/complete', h(async (req, res) => {
  const me = req.user;
  const note = str(req.body.note, 4000); const hours = Number(req.body.hours);
  if (!note) throw bad('Add a completion note describing what was done.');
  if (!(hours > 0 && hours <= 16) || Math.round(hours * 4) !== hours * 4) throw bad('Enter the hours you spent today (0.25 to 16, in steps of 0.25).');
  await db.tx(async (c) => {
    const t = await getTask(c, int(req.params.id));
    if (t.assignee_id !== me.id || t.status !== 'IN_PROGRESS' || !t.stage_count) throw forbidden('Only the assignee can complete the current stage.');
    const run = await c.one('SELECT id, assigned_at FROM task_stage_log WHERE task_id = :t AND completed_at IS NULL ORDER BY id DESC FETCH FIRST 1 ROWS ONLY', { t: t.id });
    const stage = await c.one('SELECT require_doc FROM task_stages WHERE task_id = :t AND seq = :s', { t: t.id, s: t.current_seq });
    if (stage && Number(stage.require_doc)) {
      const doc = await c.one("SELECT id FROM documents WHERE entity_type = 'task' AND entity_id = :t AND uploaded_by = :me AND stage_seq = :s AND created_at >= :since FETCH FIRST 1 ROWS ONLY",
        { t: t.id, me: me.id, s: t.current_seq, since: run ? run.assigned_at : new Date(0) });
      if (!doc) throw bad(`Stage "${t.stage_name}" needs a supporting document (e.g. test evidence or sign-off). Upload it first.`);
    }
    if (run) await c.exec("UPDATE task_stage_log SET completed_at = :at, outcome = 'COMPLETED', note = :n, hours_spent = :hrs WHERE id = :id", { at: now(), n: note, hrs: hours, id: run.id });
    await c.exec("UPDATE tasks SET status = 'PENDING_PM', assignee_id = NULL, team_id = NULL, updated_at = :at WHERE id = :id", { at: now(), id: t.id });
    await addTimesheetHours(c, me.id, t, hours, `${t.stage_name}: ${note}`);
    await U.log(c, me, 'task', t.id, `Stage completed · ${t.stage_name}`, `${hours} h · ${note}`);
    if (t.pm_id) await U.notify(c, me, [t.pm_id], `${me.name} completed ${t.stage_name} for ${t.code} - your action needed`, `/tasks/${t.id}`);
  });
  res.json({ ok: true });
}));

router.post('/tasks/:id/close', h(async (req, res) => {
  const me = req.user;
  await db.tx(async (c) => {
    const t = await getTask(c, int(req.params.id));
    if (!canManage(me, await project(c, t.project_id))) throw forbidden();
    if (t.status !== 'PENDING_PM' || t.current_seq < t.stage_count) throw bad('Close the task after its last stage is complete.');
    await c.exec("UPDATE tasks SET status = 'COMPLETED', completed_at = :at, updated_at = :at WHERE id = :id", { at: now(), id: t.id });
    await U.log(c, me, 'task', t.id, 'Task closed - all stages complete', str(req.body.note, 1000));
    const involved = (await c.query('SELECT DISTINCT assignee_id FROM task_stage_log WHERE task_id = :t AND assignee_id IS NOT NULL', { t: t.id })).map((r) => r.assignee_id);
    await U.notify(c, me, involved, `${t.code} has been closed as completed`, `/tasks/${t.id}`);
  });
  res.json({ ok: true });
}));

router.post('/tasks/:id/hold', h(async (req, res) => {
  const me = req.user; const action = req.body.action; const note = str(req.body.note, 1000);
  await db.tx(async (c) => {
    const t = await getTask(c, int(req.params.id));
    if (!canManage(me, await project(c, t.project_id))) throw forbidden();
    if (action === 'hold' && OPEN.includes(t.status) && t.status !== 'ON_HOLD') {
      await c.exec("UPDATE tasks SET status = 'ON_HOLD', updated_at = :at WHERE id = :id", { at: now(), id: t.id });
      await U.log(c, me, 'task', t.id, 'Put on hold', note);
    } else if (action === 'resume' && t.status === 'ON_HOLD') {
      let st = 'NEW';
      if (t.stage_count) {
        if (t.assignee_id) st = 'IN_PROGRESS'; else if (t.team_id) st = 'AWAITING_PICKUP';
        else st = (await c.one('SELECT id FROM task_stage_log WHERE task_id = :t FETCH FIRST 1 ROWS ONLY', { t: t.id })) ? 'PENDING_PM' : 'NEW';
      } else if (t.team_id && !t.assignee_id) st = 'AWAITING_PICKUP';
      await c.exec('UPDATE tasks SET status = :st, updated_at = :at WHERE id = :id', { st, at: now(), id: t.id });
      await U.log(c, me, 'task', t.id, 'Resumed', note);
    } else if (action === 'cancel' && OPEN.includes(t.status)) {
      await c.exec("UPDATE tasks SET status = 'CANCELLED', updated_at = :at WHERE id = :id", { at: now(), id: t.id });
      await c.exec("UPDATE task_stage_log SET completed_at = :at, outcome = 'CANCELLED' WHERE task_id = :t AND completed_at IS NULL", { at: now(), t: t.id });
      await U.log(c, me, 'task', t.id, 'Task cancelled', note);
    } else throw bad('That action is not possible now.');
    if (t.assignee_id && t.assignee_id !== me.id) await U.notify(c, me, [t.assignee_id], `${t.code} was ${action === 'hold' ? 'put on hold' : action === 'resume' ? 'resumed' : 'cancelled'}`, `/tasks/${t.id}`);
  });
  res.json({ ok: true });
}));

/* ------------------------------------------------------------ comments + documents */
router.post('/tasks/:id/comments', h(async (req, res) => {
  const me = req.user; const body = String(req.body.body || '').trim().slice(0, 8000);
  if (!body) throw bad('Write a comment.');
  await db.tx(async (c) => {
    const t = await getTask(c, int(req.params.id));
    if (!(await canViewTask(c, me, t))) throw forbidden();
    await c.insert('comments', { entity_type: 'task', entity_id: t.id, user_id: me.id, body, created_at: now() });
    const to = [t.pm_id, t.assignee_id].filter((x) => x && x !== me.id);
    if (to.length) await U.notify(c, me, to, `${me.name} commented on ${t.code}: ${body.slice(0, 80)}`, `/tasks/${t.id}`);
  });
  res.json({ ok: true });
}));

const MAX_UPLOAD = 25 * 1024 * 1024;
const BLOCKED = /\.(exe|bat|cmd|com|msi|sh|ps1|vbs|js|jar|scr|dll)$/i;
router.post('/tasks/:id/documents', express.raw({ type: () => true, limit: MAX_UPLOAD }), h(async (req, res) => {
  const me = req.user;
  const filename = path.basename(decodeURIComponent(String(req.get('X-Filename') || ''))).replace(/[^\w.\- ()]/g, '_').slice(0, 200);
  if (!filename || !req.body || !req.body.length) throw bad('Choose a file to upload.');
  if (BLOCKED.test(filename)) throw bad('Program files cannot be uploaded.');
  const out = await db.tx(async (c) => {
    const t = await getTask(c, int(req.params.id));
    if (!(await canViewTask(c, me, t))) throw forbidden();
    const stored = `${crypto.randomBytes(16).toString('hex')}${path.extname(filename).toLowerCase().slice(0, 10)}`;
    const dir = path.join(config.uploadDir, 'tasks');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, stored), req.body);
    const id = await c.insert('documents', { entity_type: 'task', entity_id: t.id, stage_seq: t.stage_count ? t.current_seq : null, filename, stored_name: stored,
      size_bytes: req.body.length, description: str(decodeURIComponent(String(req.get('X-Description') || '')), 500), uploaded_by: me.id, created_at: now() });
    await U.log(c, me, 'task', t.id, 'Document uploaded', filename);
    return { id };
  });
  res.json(out);
}));
router.get('/documents/:id', h(async (req, res) => {
  const d = await db.read(async (c) => {
    const doc = await c.one('SELECT * FROM documents WHERE id = :id', { id: int(req.params.id) });
    if (!doc) throw notFound();
    if (doc.entity_type === 'task' && !(await canViewTask(c, req.user, await getTask(c, doc.entity_id)))) throw forbidden();
    return doc;
  });
  const file = path.join(config.uploadDir, 'tasks', path.basename(d.stored_name));
  if (!fs.existsSync(file)) throw notFound('The file is missing on the server.');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(d.filename)}"; filename*=UTF-8''${encodeURIComponent(d.filename)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type('application/octet-stream').sendFile(file);
}));

/* ============================================================ lists */
router.get('/tasks', h(async (req, res) => {
  const me = req.user; const q = req.query;
  const out = await db.read(async (c) => {
    const where = []; const binds = {};
    if (!seesAll(me)) {
      const teams = await myTeamIds(c, me.id);
      const tl = db.inList('tm', teams.length ? teams : [0]);
      where.push(`(p.pm_id = :me OR t.assignee_id = :me OR t.team_id IN (${tl.sql}) OR p.team_id IN (${tl.sql}))`);
      Object.assign(binds, { me: me.id }, tl.binds);
    }
    if (q.status === 'open') where.push("t.status IN ('NEW','AWAITING_PICKUP','IN_PROGRESS','PENDING_PM','ON_HOLD')");
    else if (OPEN.concat(['COMPLETED', 'CANCELLED']).includes(q.status)) { where.push('t.status = :st'); binds.st = q.status; }
    if (q.due === 'overdue') { where.push("t.due_date < :today AND t.status NOT IN ('COMPLETED','CANCELLED')"); binds.today = W.istToday(); }
    if (q.due === 'week') { where.push('t.due_date >= :today AND t.due_date <= :wk'); binds.today = W.istToday(); binds.wk = W.addDays(W.istToday(), 7); }
    for (const [k, col] of [['project_id', 't.project_id'], ['module_id', 't.module_id'], ['assignee_id', 't.assignee_id'], ['team_id', 't.team_id'], ['client_id', 'p.client_id']]) {
      if (int(q[k])) { where.push(`${col} = :${k}`); binds[k] = int(q[k]); }
    }
    if (q.self === '1') where.push('t.self_added = 1');
    if (q.q) { where.push('(LOWER(t.title) LIKE :qq OR LOWER(t.code) LIKE :qq)'); binds.qq = `%${String(q.q).toLowerCase().replace(/[%_]/g, '')}%`; }
    const rows = await c.query(`${TASK_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY CASE WHEN t.status IN ('COMPLETED','CANCELLED') THEN 1 ELSE 0 END, t.due_date, t.id DESC FETCH FIRST 500 ROWS ONLY`, binds);
    return rows.map((t) => ({ ...t, stage_count: Number(t.stage_count), hours_logged: Number(t.hours_logged), self_added: Number(t.self_added) === 1 }));
  });
  res.json(out);
}));

router.get('/my/tasks', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const since = new Date(`${W.addDays(W.istToday(), -14)}T00:00:00Z`);
    const mine = await c.query(`${TASK_SELECT} WHERE t.assignee_id = :me AND (t.status IN ('NEW','IN_PROGRESS','ON_HOLD','AWAITING_PICKUP','PENDING_PM')
        OR (t.status = 'COMPLETED' AND t.completed_at >= :since))
        ORDER BY CASE WHEN t.status = 'COMPLETED' THEN 1 ELSE 0 END, t.due_date, t.id`, { me: me.id, since });
    const teams = await myTeamIds(c, me.id);
    const tl = db.inList('tm', teams.length ? teams : [0]);
    const queue = await c.query(`${TASK_SELECT} WHERE t.status = 'AWAITING_PICKUP' AND t.assignee_id IS NULL AND t.team_id IN (${tl.sql}) ORDER BY t.due_date, t.id`, tl.binds);
    const fix = (t) => ({ ...t, stage_count: Number(t.stage_count), hours_logged: Number(t.hours_logged), self_added: Number(t.self_added) === 1 });
    return { mine: mine.map(fix), queue: queue.map(fix) };
  });
  res.json(out);
}));

/* ============================================================ self-added tasks (from the timesheet) */
router.get('/my/projects', h(async (req, res) => {
  const out = await db.read(async (c) => {
    const ps = await myProjects(c, req.user);
    const ids = ps.map((p) => p.id);
    const l = db.inList('pp', ids.length ? ids : [0]);
    const mods = await c.query(`SELECT id, project_id, code, name FROM modules WHERE status = 'ACTIVE' AND project_id IN (${l.sql}) ORDER BY code`, l.binds);
    const out2 = [];
    for (const p of ps) {
      const full = await c.one('SELECT id, client_id, pm_id FROM projects WHERE id = :id', { id: p.id });
      out2.push({ ...p, modules: mods.filter((m) => m.project_id === p.id), workflows: await workflowsFor(c, full) });
    }
    return out2;
  });
  res.json(out);
}));
router.post('/my/tasks', h(async (req, res) => {
  const me = req.user;
  const out = await db.tx(async (c) => {
    const pid = int(req.body.project_id);
    if (!(await myProjects(c, me)).some((p) => p.id === pid)) throw forbidden('You can add your own tasks only to active projects you work on.');
    const p = await project(c, pid);
    const flow = String(req.body.flow || '').startsWith('wf:') ? req.body.flow : 'simple';
    const r = await createTask(c, me, p, { title: req.body.title, description: req.body.description, module_id: req.body.module_id, flow, priority: 'Medium',
      assign_type: 'user', user_id: me.id }, { self: true });                         // assigned to the person who adds it (stage 1 for a workflow)
    await c.exec("UPDATE tasks SET status = 'IN_PROGRESS' WHERE id = :id", { id: r.id });
    if (p.pm_id && p.pm_id !== me.id) await U.notify(c, me, [p.pm_id], `${me.name} added their own task to ${p.code}: ${r.code} · ${str(req.body.title, 200)}`, `/tasks/${r.id}`);
    return r;
  });
  res.json(out);
}));

module.exports = { router, TASK_SELECT, myProjects, canViewProject, createTask, workflowsFor };
