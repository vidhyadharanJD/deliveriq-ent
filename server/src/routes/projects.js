/* Workflows, projects (+ pool, PM assignment, status, stages), dashboard, notifications, lookups */
const router = require('express').Router();
const db = require('../db');
const A = require('../auth');
const U = require('../util');

const { h, bad, forbidden, notFound, str, int, day, bool, now, today, EXEC, PRIORITIES } = U;
const isExec = (u) => EXEC.includes(u.role_code);
const OPEN_TASK = "('NEW','AWAITING_PICKUP','IN_PROGRESS','PENDING_PM','ON_HOLD')";

/* ------------------------------------------------------------- lookups */
router.get('/lookups', (req, res) => {
  res.json({ priorities: PRIORITIES, team_types: U.TEAM_TYPES, task_types: U.TASK_TYPES, module_kinds: U.MODULE_KINDS,
    roles: [['MD', 'Managing Director'], ['AMD', 'AMD'], ['HR', 'Human Resources'], ['PM', 'Project Manager'], ['EMP', 'Employee']] });
});

/* ----------------------------------------------------------- workflows */
router.get('/workflows', h(async (req, res) => {
  const out = await db.read(async (c) => {
    const wf = await c.query(`SELECT w.*, c.name AS client_name, u.name AS pm_name, cb.name AS created_by_name,
                                     (SELECT COUNT(*) FROM projects p WHERE p.workflow_id = w.id) AS used
                                FROM workflows w LEFT JOIN clients c ON c.id = w.client_id LEFT JOIN users u ON u.id = w.pm_id
                                LEFT JOIN users cb ON cb.id = w.created_by ORDER BY w.is_active DESC, w.is_default DESC, w.name`);
    const st = await c.query(`SELECT s.*, t.name AS team_name FROM workflow_stages s LEFT JOIN teams t ON t.id = s.default_team_id
                               ORDER BY s.workflow_id, s.seq`);
    return wf.map((w) => ({ ...w, stages: st.filter((s) => s.workflow_id === w.id) }));
  });
  res.json(out);
}));

const canEditWorkflow = (u, w) => ['MD', 'AMD', 'HR'].includes(u.role_code)
  || (u.role_code === 'PM' && (!w || (w.scope === 'PM' && w.pm_id === u.id)));

function cleanStages(list) {
  return (Array.isArray(list) ? list : []).map((s) => ({
    name: str(s.name, 120), description: str(s.description, 1000), default_team_id: int(s.default_team_id), require_doc: bool(s.require_doc),
  })).filter((s) => s.name);
}

async function saveWorkflow(req, res) {
  const id = int(req.params.id);
  const b = req.body;
  const me = req.user;
  const name = str(b.name, 150);
  let scope = ['GLOBAL', 'CLIENT', 'PM'].includes(b.scope) ? b.scope : 'GLOBAL';
  let clientId = scope === 'CLIENT' ? int(b.client_id) : null;
  let pmId = scope === 'PM' ? int(b.pm_id) : null;
  if (me.role_code === 'PM') { scope = 'PM'; clientId = null; pmId = me.id; }
  const stages = cleanStages(b.stages);
  if (!name) throw bad('Workflow name is required.');
  if (!stages.length) throw bad('Add at least one stage.');
  if (scope === 'CLIENT' && !clientId) throw bad('Select the client for a client-specific workflow.');
  if (scope === 'PM' && !pmId) throw bad('Select the project manager for a PM-specific workflow.');
  const isDefault = scope === 'GLOBAL' && bool(b.is_default) ? 1 : 0;
  const out = await db.tx(async (c) => {
    const w = id ? await c.one('SELECT * FROM workflows WHERE id = :id', { id }) : null;
    if (id && !w) throw notFound();
    if (!canEditWorkflow(me, w)) throw forbidden();
    if (isDefault) await c.exec('UPDATE workflows SET is_default = 0 WHERE is_default = 1');
    const v = { name, description: str(b.description, 1000), scope, client_id: clientId, pm_id: pmId, is_default: isDefault,
      is_active: b.is_active === undefined ? 1 : bool(b.is_active) };
    let wid = id;
    if (id) {
      await c.exec(`UPDATE workflows SET name = :name, description = :description, scope = :scope, client_id = :client_id, pm_id = :pm_id,
                    is_default = :is_default, is_active = :is_active WHERE id = :id`, { ...v, id });
      await c.exec('DELETE FROM workflow_stages WHERE workflow_id = :w', { w: id });
    } else {
      wid = await c.insert('workflows', { ...v, created_by: me.id, created_at: now() });
    }
    let seq = 0;
    for (const s of stages) { seq += 1; await c.insert('workflow_stages', { workflow_id: wid, seq, ...s }); }
    await U.log(c, me, 'workflow', wid, id ? 'Workflow updated' : 'Workflow created', name);
    return { id: wid };
  });
  res.json(out);
}
router.post('/workflows', A.roles('MD', 'AMD', 'HR', 'PM'), h(saveWorkflow));
router.put('/workflows/:id', A.roles('MD', 'AMD', 'HR', 'PM'), h(saveWorkflow));

/* ------------------------------------------------------------ projects */
const PROJECT_SELECT = `SELECT p.*, c.name AS client_name, c.code AS client_code, u.name AS pm_name, w.name AS workflow_name,
       cb.name AS created_by_name, tm.name AS team_name, tm.code AS team_code, dv.name AS division_name
  FROM projects p JOIN clients c ON c.id = p.client_id LEFT JOIN client_divisions dv ON dv.id = p.division_id LEFT JOIN users u ON u.id = p.pm_id
  LEFT JOIN workflows w ON w.id = p.workflow_id LEFT JOIN users cb ON cb.id = p.created_by LEFT JOIN teams tm ON tm.id = p.team_id`;

async function getProject(c, id) {
  const p = await c.one(`${PROJECT_SELECT} WHERE p.id = :id`, { id });
  if (!p) throw notFound('Project not found.');
  return p;
}
const canManage = (u, p) => isExec(u) || p.pm_id === u.id;

async function canView(c, u, p) {
  if (isExec(u) || u.role_code === 'HR' || p.pm_id === u.id) return true;
  if (p.status === 'OPEN' && u.role_code === 'PM') return true;
  const t = db.inList('t', u.teamIds);
  const r = await c.one(`SELECT 1 AS x FROM tasks k WHERE k.project_id = :p AND (k.assignee_id = :u OR k.team_id IN (${t.sql})
                         OR EXISTS (SELECT 1 FROM task_stage_log l WHERE l.task_id = k.id AND l.assignee_id = :u)) FETCH FIRST 1 ROWS ONLY`,
  { p: p.id, u: u.id, ...t.binds });
  return !!r;
}

/* A division must belong to the project's client (and be active when newly chosen). */
async function checkDivision(c, clientId, divisionId, current) {
  if (!divisionId) return null;
  const d = await c.one('SELECT id, client_id, is_active FROM client_divisions WHERE id = :id', { id: divisionId });
  if (!d || d.client_id !== clientId) throw bad('That division does not belong to the selected client.');
  if (!Number(d.is_active) && d.id !== current) throw bad('That division is inactive.');
  return d.id;
}

async function progress(c, ids) {
  if (!ids.length) return {};
  const l = db.inList('p', ids);
  const rows = await c.query(`SELECT project_id, COUNT(*) AS total, SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS done
                                FROM tasks WHERE status <> 'CANCELLED' AND project_id IN (${l.sql}) GROUP BY project_id`, l.binds);
  const out = {};
  for (const id of ids) out[id] = { total: 0, done: 0, pct: 0 };
  for (const r of rows) {
    const total = Number(r.total); const done = Number(r.done || 0);
    out[r.project_id] = { total, done, pct: total ? Math.round((done * 100) / total) : 0 };
  }
  return out;
}

router.get('/projects', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const where = ['1 = 1']; let binds = {};
    if (me.role_code === 'PM') { where.push("(p.pm_id = :me OR p.status = 'OPEN')"); binds.me = me.id; }
    else if (me.role_code === 'EMP') {
      const t = db.inList('t', me.teamIds);
      where.push(`p.id IN (SELECT k.project_id FROM tasks k WHERE k.assignee_id = :me OR k.team_id IN (${t.sql})
                  OR k.id IN (SELECT task_id FROM task_stage_log WHERE assignee_id = :me))`);
      binds = { ...binds, me: me.id, ...t.binds };
    }
    if (req.query.status) { where.push('p.status = :st'); binds.st = req.query.status; }
    if (int(req.query.client)) { where.push('p.client_id = :cl'); binds.cl = int(req.query.client); }
    if (int(req.query.division)) { where.push('p.division_id = :dvn'); binds.dvn = int(req.query.division); }
    if (req.query.q) { where.push('(LOWER(p.name) LIKE :q OR LOWER(p.code) LIKE :q OR LOWER(c.name) LIKE :q)'); binds.q = `%${String(req.query.q).toLowerCase()}%`; }
    if (req.query.pool) where.push("p.status = 'OPEN' AND p.pm_id IS NULL");
    const rows = await c.query(`${PROJECT_SELECT} WHERE ${where.join(' AND ')}
      ORDER BY CASE p.status WHEN 'OPEN' THEN 0 WHEN 'ACTIVE' THEN 1 WHEN 'ON_HOLD' THEN 2 ELSE 3 END, p.created_at DESC`, binds);
    const pr = await progress(c, rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, progress: pr[r.id] }));
  });
  res.json(out);
}));

router.get('/projects/code-preview', A.roles('MD', 'AMD', 'PM'), h(async (req, res) => {
  const cid = int(req.query.client);
  if (!cid) return res.json({ code: '' });
  const code = await db.read((c) => U.nextProjectCode(c, cid, int(req.query.team), req.query.name || '', req.query.start));
  return res.json({ code });
}));

router.get('/projects/:id', h(async (req, res) => {
  const out = await db.read(async (c) => {
    const p = await getProject(c, int(req.params.id));
    if (!(await canView(c, req.user, p))) throw forbidden();
    p.stages = await c.query(`SELECT s.*, t.name AS team_name FROM project_stages s LEFT JOIN teams t ON t.id = s.default_team_id
                                WHERE s.project_id = :id ORDER BY s.seq`, { id: p.id });
    p.modules = await c.query('SELECT * FROM modules WHERE project_id = :id ORDER BY code', { id: p.id });
    p.progress = (await progress(c, [p.id]))[p.id];
    p.task_counts = await c.one(`SELECT COUNT(*) AS total,
         SUM(CASE WHEN status IN ${OPEN_TASK} THEN 1 ELSE 0 END) AS open_n,
         SUM(CASE WHEN status = 'PENDING_PM' THEN 1 ELSE 0 END) AS pending_pm,
         SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS done
       FROM tasks WHERE project_id = :id`, { id: p.id });
    p.activity = await c.query(`SELECT a.*, u.name AS user_name FROM activity a LEFT JOIN users u ON u.id = a.user_id
                                  WHERE a.entity_type = 'project' AND a.entity_id = :id ORDER BY a.id DESC FETCH FIRST 100 ROWS ONLY`, { id: p.id });
    p.can_manage = canManage(req.user, p);
    return p;
  });
  res.json(out);
}));

async function copyStages(c, projectId, stages) {
  await c.exec('DELETE FROM project_stages WHERE project_id = :p', { p: projectId });
  let seq = 0;
  for (const s of stages) {
    seq += 1;
    await c.insert('project_stages', { project_id: projectId, seq, name: s.name, description: s.description || null,
      default_team_id: s.default_team_id || null, require_doc: s.require_doc ? 1 : 0 });
  }
}

/* Create: MD/AMD (choose PM or post to pool) or PM (becomes the PM automatically). */
router.post('/projects', A.roles('MD', 'AMD', 'PM'), h(async (req, res) => {
  const me = req.user;
  const b = req.body;
  const name = str(b.name, 200);
  const clientId = int(b.client_id);
  const wfId = int(b.workflow_id);
  const teamId = int(b.team_id);
  const pmId = me.role_code === 'PM' ? me.id : int(b.pm_id);
  const startDate = day(b.start_date); const targetDate = day(b.target_date);
  if (!name || !clientId) throw bad('Project name and client are required.');
  if (!wfId) throw bad('Select the delivery workflow for this project.');
  if (startDate && targetDate && targetDate < startDate) throw bad('Target date cannot be before start date.');
  const out = await db.tx(async (c) => {
    if (pmId && !(await c.one("SELECT id FROM users WHERE id = :id AND role_code IN ('PM','MD','AMD') AND is_active = 1", { id: pmId }))) throw bad('Invalid project manager.');
    const divisionId = await checkDivision(c, clientId, int(b.division_id));
    const code = await U.nextProjectCode(c, clientId, teamId, name, startDate);
    const pid = await c.insert('projects', {
      code, name, client_id: clientId, team_id: teamId, division_id: divisionId, description: str(b.description, 50000), objectives: str(b.objectives, 50000),
      scope_notes: str(b.scope_notes, 50000), priority: PRIORITIES.includes(b.priority) ? b.priority : 'Medium', start_date: startDate,
      target_date: targetDate, status: pmId ? 'ACTIVE' : 'OPEN', pm_id: pmId, workflow_id: wfId, created_by: me.id, created_at: now(), updated_at: now(),
    });
    await copyStages(c, pid, await c.query('SELECT * FROM workflow_stages WHERE workflow_id = :w ORDER BY seq', { w: wfId }));
    await U.log(c, me, 'project', pid, 'Project created', `${code} · ${name}`);
    const link = `/projects/${pid}`;
    if (me.role_code === 'PM') {
      await U.log(c, me, 'project', pid, 'Project manager assigned', `${me.name} (created the project)`);
      await U.notify(c, me, await U.userIdsByRole(c, EXEC), `${me.name} created project ${code} · ${name} and is managing it`, link);
    } else if (pmId) {
      const pm = await c.one('SELECT name FROM users WHERE id = :id', { id: pmId });
      await U.log(c, me, 'project', pid, 'Project manager assigned', pm.name);
      await U.notify(c, me, [pmId], `${me.name} assigned you project ${code} · ${name}`, link);
    } else {
      await U.notify(c, me, await U.userIdsByRole(c, ['PM']), `New project posted to the PM pool: ${code} · ${name}`, '/projects/pool');
    }
    return { id: pid, code };
  });
  res.json(out);
}));

router.put('/projects/:id', A.roles('MD', 'AMD', 'PM'), h(async (req, res) => {
  const b = req.body;
  await db.tx(async (c) => {
    const p = await getProject(c, int(req.params.id));
    if (!canManage(req.user, p)) throw forbidden('You can edit only projects you manage.');
    const name = str(b.name, 200);
    if (!name || !int(b.client_id)) throw bad('Project name and client are required.');
    const sd = day(b.start_date); const td = day(b.target_date);
    if (sd && td && td < sd) throw bad('Target date cannot be before start date.');
    const code = String(b.code || p.code).toUpperCase().replace(/\s/g, '').slice(0, 40);
    if (await c.one('SELECT id FROM projects WHERE code = :c AND id <> :id', { c: code, id: p.id })) throw bad('Project code already used.');
    const dvId = await checkDivision(c, int(b.client_id), int(b.division_id), p.division_id);
    await c.exec(`UPDATE projects SET name = :name, client_id = :cl, team_id = :tm, division_id = :dvn, description = :d, objectives = :o, scope_notes = :s,
                  priority = :pr, start_date = :sd, target_date = :td, code = :code, updated_at = :at WHERE id = :id`,
    { name, cl: int(b.client_id), tm: int(b.team_id), dvn: dvId, d: str(b.description, 50000), o: str(b.objectives, 50000), s: str(b.scope_notes, 50000),
      pr: PRIORITIES.includes(b.priority) ? b.priority : p.priority, sd, td, code, at: now(), id: p.id });
    await U.log(c, req.user, 'project', p.id, 'Project details updated');
  });
  res.json({ ok: true });
}));

router.post('/projects/:id/accept', A.roles('PM'), h(async (req, res) => {
  const me = req.user;
  const out = await db.tx(async (c) => {
    const id = int(req.params.id);
    const r = await c.exec(`UPDATE projects SET pm_id = :me, status = 'ACTIVE', updated_at = :at
                            WHERE id = :id AND pm_id IS NULL AND status = 'OPEN'`, { me: me.id, at: now(), id });
    if (!r.rowsAffected) throw bad('This project has already been taken by another project manager.');
    const p = await getProject(c, id);
    await U.log(c, me, 'project', id, 'Project accepted from pool', me.name);
    await U.notify(c, me, [p.created_by, ...(await U.userIdsByRole(c, EXEC))], `${me.name} accepted project ${p.code} · ${p.name}`, `/projects/${id}`);
    return { ok: true };
  });
  res.json(out);
}));

router.post('/projects/:id/assign-pm', A.roles('MD', 'AMD'), h(async (req, res) => {
  const me = req.user;
  await db.tx(async (c) => {
    const p = await getProject(c, int(req.params.id));
    const pmId = int(req.body.pm_id);
    if (pmId) {
      const pm = await c.one("SELECT * FROM users WHERE id = :id AND role_code = 'PM' AND is_active = 1", { id: pmId });
      if (!pm) throw bad('Choose an active project manager.');
      await c.exec('UPDATE projects SET pm_id = :pm, status = :st, updated_at = :at WHERE id = :id',
        { pm: pmId, st: p.status === 'OPEN' ? 'ACTIVE' : p.status, at: now(), id: p.id });
      await U.log(c, me, 'project', p.id, 'Project manager assigned', `${p.pm_name || 'None'} → ${pm.name}`);
      await U.notify(c, me, [pmId], `You are now the project manager for ${p.code} · ${p.name}`, `/projects/${p.id}`);
      await U.notify(c, me, [p.pm_id].filter((x) => x && x !== pmId), `Project ${p.code} was reassigned to ${pm.name}`, `/projects/${p.id}`);
    } else {
      await c.exec("UPDATE projects SET pm_id = NULL, status = 'OPEN', updated_at = :at WHERE id = :id", { at: now(), id: p.id });
      await U.log(c, me, 'project', p.id, 'Project returned to PM pool');
      await U.notify(c, me, await U.userIdsByRole(c, ['PM']), `Project posted to the PM pool: ${p.code} · ${p.name}`, '/projects/pool');
    }
  });
  res.json({ ok: true });
}));

const PSTATUS = { ACTIVE: 'Active', ON_HOLD: 'On hold', COMPLETED: 'Completed', CANCELLED: 'Cancelled' };
router.post('/projects/:id/status', h(async (req, res) => {
  await db.tx(async (c) => {
    const p = await getProject(c, int(req.params.id));
    if (!canManage(req.user, p)) throw forbidden();
    const st = req.body.status;
    if (!PSTATUS[st] || (st === 'ACTIVE' && !p.pm_id)) throw bad('Invalid status.');
    if (st === 'COMPLETED') {
      const o = await c.one(`SELECT COUNT(*) AS n FROM tasks WHERE project_id = :id AND status IN ${OPEN_TASK}`, { id: p.id });
      if (Number(o.n)) throw bad(`${o.n} task(s) are still open. Complete or cancel them first.`);
    }
    await c.exec('UPDATE projects SET status = :st, updated_at = :at WHERE id = :id', { st, at: now(), id: p.id });
    await U.log(c, req.user, 'project', p.id, `Status changed to ${PSTATUS[st]}`, str(req.body.note, 1000));
    await U.notify(c, req.user, [p.created_by, p.pm_id], `Project ${p.code} is now ${PSTATUS[st]}`, `/projects/${p.id}`);
  });
  res.json({ ok: true });
}));

router.put('/projects/:id/stages', h(async (req, res) => {
  await db.tx(async (c) => {
    const p = await getProject(c, int(req.params.id));
    if (!(canManage(req.user, p) || req.user.role_code === 'HR')) throw forbidden();
    let stages;
    if (int(req.body.from_workflow)) {
      stages = await c.query('SELECT * FROM workflow_stages WHERE workflow_id = :w ORDER BY seq', { w: int(req.body.from_workflow) });
      await c.exec('UPDATE projects SET workflow_id = :w, updated_at = :at WHERE id = :id', { w: int(req.body.from_workflow), at: now(), id: p.id });
    } else stages = cleanStages(req.body.stages);
    if (!stages.length) throw bad('At least one stage is required.');
    await copyStages(c, p.id, stages);
    await U.log(c, req.user, 'project', p.id, 'Delivery stages updated', stages.map((s) => s.name).join(' → '));
  });
  res.json({ ok: true });
}));

/* ----------------------------------------------------------- dashboard */
router.get('/dashboard', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const d = { role: me.role_code };
    const t = db.inList('t', me.teamIds);
    d.my_tasks = await c.query(`SELECT k.id, k.code, k.title, k.priority, k.due_date, k.status, p.name AS project_name
        FROM tasks k JOIN projects p ON p.id = k.project_id WHERE k.assignee_id = :me AND k.status = 'IN_PROGRESS'
        ORDER BY CASE k.priority WHEN 'Critical' THEN 0 WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END, k.due_date`, { me: me.id });
    d.queue = await c.query(`SELECT k.id, k.code, k.title, k.priority, k.due_date, p.name AS project_name, tm.name AS team_name
        FROM tasks k JOIN projects p ON p.id = k.project_id JOIN teams tm ON tm.id = k.team_id
        WHERE k.team_id IN (${t.sql}) AND k.status = 'AWAITING_PICKUP' ORDER BY k.updated_at`, t.binds);
    if (['PM', 'MD', 'AMD'].includes(me.role_code)) {
      d.pm_projects = await c.query(`${PROJECT_SELECT} WHERE p.pm_id = :me AND p.status IN ('ACTIVE','ON_HOLD') ORDER BY p.target_date`, { me: me.id });
      d.pool = await c.query(`${PROJECT_SELECT} WHERE p.status = 'OPEN' AND p.pm_id IS NULL ORDER BY p.created_at DESC`);
      d.pm_inbox = await c.query(`SELECT k.id, k.code, k.title, k.status, p.name AS project_name FROM tasks k JOIN projects p ON p.id = k.project_id
          WHERE p.pm_id = :me AND k.status IN ('PENDING_PM','NEW') ORDER BY k.updated_at`, { me: me.id });
    }
    if ([...EXEC, 'HR'].includes(me.role_code)) {
      const st = await c.query('SELECT status, COUNT(*) AS n FROM projects GROUP BY status');
      d.proj_stats = Object.fromEntries(st.map((r) => [r.status, Number(r.n)]));
      const tk = await c.one(`SELECT SUM(CASE WHEN status IN ${OPEN_TASK} THEN 1 ELSE 0 END) AS open_n,
            SUM(CASE WHEN status IN ${OPEN_TASK} AND due_date < :td THEN 1 ELSE 0 END) AS overdue,
            SUM(CASE WHEN status = 'COMPLETED' AND completed_at >= :since THEN 1 ELSE 0 END) AS done30 FROM tasks`,
      { td: today(), since: new Date(Date.now() - 30 * 86400000) });
      d.task_stats = { open: Number(tk.open_n || 0), overdue: Number(tk.overdue || 0), done30: Number(tk.done30 || 0) };
      d.portfolio = await c.query(`${PROJECT_SELECT} WHERE p.status IN ('OPEN','ACTIVE','ON_HOLD')
          ORDER BY CASE p.priority WHEN 'Critical' THEN 0 WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END, p.target_date FETCH FIRST 12 ROWS ONLY`);
      d.pm_load = await c.query(`SELECT u.id, u.name, (SELECT COUNT(*) FROM projects p WHERE p.pm_id = u.id AND p.status IN ('ACTIVE','ON_HOLD')) AS projects
          FROM users u WHERE u.role_code = 'PM' AND u.is_active = 1 ORDER BY u.name`);
      d.people = await c.query('SELECT role_code, COUNT(*) AS n FROM users WHERE is_active = 1 GROUP BY role_code');
    }
    const ids = [...(d.pm_projects || []), ...(d.portfolio || [])].map((p) => p.id);
    d.progress = await progress(c, [...new Set(ids)]);
    d.activity = await c.query(`SELECT a.*, u.name AS user_name FROM activity a LEFT JOIN users u ON u.id = a.user_id
        ${[...EXEC, 'HR'].includes(me.role_code) ? '' : 'WHERE a.user_id = :me'} ORDER BY a.id DESC FETCH FIRST 10 ROWS ONLY`, { me: me.id });
    return d;
  });
  res.json(out);
}));

/* ------------------------------------------------------- notifications */
router.get('/notifications', h(async (req, res) => {
  const out = await db.read(async (c) => ({
    unread: Number((await c.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = :u AND is_read = 0', { u: req.user.id })).n),
    items: await c.query(`SELECT * FROM notifications WHERE user_id = :u ORDER BY id DESC FETCH FIRST ${req.query.all ? 200 : 8} ROWS ONLY`, { u: req.user.id }),
  }));
  res.json(out);
}));
router.post('/notifications/:id/read', h(async (req, res) => {
  await db.tx((c) => c.exec('UPDATE notifications SET is_read = 1 WHERE id = :id AND user_id = :u', { id: int(req.params.id), u: req.user.id }));
  res.json({ ok: true });
}));
router.post('/notifications/read-all', h(async (req, res) => {
  await db.tx((c) => c.exec('UPDATE notifications SET is_read = 1 WHERE user_id = :u', { u: req.user.id }));
  res.json({ ok: true });
}));

module.exports = router;
