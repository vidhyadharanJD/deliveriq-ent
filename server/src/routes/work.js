/* Divisions, basic tasks, daily timesheet, hours + compliance reports (with Excel). */
const router = require('express').Router();
const ExcelJS = require('exceljs');
const db = require('../db');
const A = require('../auth');
const U = require('../util');
const W = require('../workdays');

const { h, bad, forbidden, notFound, str, int, day, now, EXEC, PRIORITIES } = U;
const isExec = (u) => EXEC.includes(u.role_code);
const seesAll = (u) => isExec(u) || u.role_code === 'HR';
const OPEN = ['NEW', 'IN_PROGRESS', 'ON_HOLD'];
const STATUSES = ['NEW', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED'];
const ASSIGNEE_STATUSES = ['NEW', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED'];

async function project(c, id) {
  const p = await c.one('SELECT id, code, name, pm_id, client_id, status FROM projects WHERE id = :id', { id });
  if (!p) throw notFound('Project not found.');
  return p;
}
const canManage = (u, p) => isExec(u) || p.pm_id === u.id;
async function canViewProject(c, u, p) {
  if (seesAll(u) || p.pm_id === u.id) return true;
  return !!(await c.one('SELECT id FROM tasks WHERE project_id = :p AND assignee_id = :u FETCH FIRST 1 ROWS ONLY', { p: p.id, u: u.id }));
}

/* ============================================================ divisions */
router.get('/clients/:id/divisions', h(async (req, res) => {
  res.json(await db.read((c) => c.query(`SELECT d.*, (SELECT COUNT(*) FROM projects p WHERE p.division_id = d.id) AS projects
                                            FROM client_divisions d WHERE d.client_id = :id ORDER BY d.is_active DESC, d.name`, { id: int(req.params.id) })));
}));
router.post('/clients/:id/divisions', A.roles('MD', 'AMD'), h(async (req, res) => {
  const cid = int(req.params.id); const name = str(req.body.name, 120);
  if (!name) throw bad('Division name is required.');
  const out = await db.tx(async (c) => {
    const cl = await c.one('SELECT id, name FROM clients WHERE id = :id', { id: cid });
    if (!cl) throw notFound('Client not found.');
    if (await c.one('SELECT id FROM client_divisions WHERE client_id = :c AND LOWER(name) = :n', { c: cid, n: name.toLowerCase() })) throw bad('This client already has a division with that name.');
    const id = await c.insert('client_divisions', { client_id: cid, name, code: str(req.body.code, 12), is_active: 1, created_at: now() });
    await U.log(c, req.user, 'client', cid, 'Division added', name);
    return { id };
  });
  res.json(out);
}));
router.put('/divisions/:id', A.roles('MD', 'AMD'), h(async (req, res) => {
  const id = int(req.params.id); const name = str(req.body.name, 120);
  if (!name) throw bad('Division name is required.');
  await db.tx(async (c) => {
    const d = await c.one('SELECT * FROM client_divisions WHERE id = :id', { id });
    if (!d) throw notFound();
    if (await c.one('SELECT id FROM client_divisions WHERE client_id = :c AND LOWER(name) = :n AND id <> :id', { c: d.client_id, n: name.toLowerCase(), id })) throw bad('This client already has a division with that name.');
    const act = req.body.is_active === undefined ? Number(d.is_active) : (req.body.is_active ? 1 : 0);
    await c.exec('UPDATE client_divisions SET name = :n, code = :k, is_active = :a WHERE id = :id', { n: name, k: str(req.body.code, 12), a: act, id });
    await U.log(c, req.user, 'client', d.client_id, 'Division updated', `${name}${act ? '' : ' (inactive)'}`);
  });
  res.json({ ok: true });
}));

/* ============================================================ tasks */
const TASK_SELECT = `SELECT t.id, t.code, t.title, t.description, t.priority, t.due_date, t.est_hours, t.status, t.assignee_id, t.project_id,
       t.created_at, t.completed_at, u.name AS assignee_name, p.code AS project_code, p.name AS project_name, p.pm_id, cl.name AS client_name,
       dv.name AS division_name,
       (SELECT COALESCE(SUM(e.hours), 0) FROM timesheet_entries e WHERE e.task_id = t.id) AS hours_logged
  FROM tasks t JOIN projects p ON p.id = t.project_id JOIN clients cl ON cl.id = p.client_id
  LEFT JOIN client_divisions dv ON dv.id = p.division_id LEFT JOIN users u ON u.id = t.assignee_id`;

router.get('/projects/:id/tasks', h(async (req, res) => {
  const out = await db.read(async (c) => {
    const p = await project(c, int(req.params.id));
    if (!(await canViewProject(c, req.user, p))) throw forbidden();
    const tasks = await c.query(`${TASK_SELECT} WHERE t.project_id = :p
      ORDER BY CASE t.status WHEN 'IN_PROGRESS' THEN 0 WHEN 'NEW' THEN 1 WHEN 'ON_HOLD' THEN 2 WHEN 'COMPLETED' THEN 3 ELSE 4 END, t.due_date, t.id`, { p: p.id });
    return { tasks, can_manage: canManage(req.user, p) };
  });
  res.json(out);
}));

async function nextTaskCode(c, p) {
  let n = Number((await c.one('SELECT COUNT(*) AS n FROM tasks WHERE project_id = :p', { p: p.id })).n) + 1;
  for (;;) {
    const code = `${p.code}-T${String(n).padStart(3, '0')}`.slice(0, 60);
    if (!(await c.one('SELECT id FROM tasks WHERE code = :c', { c: code }))) return code;
    n += 1;
  }
}
async function checkAssignee(c, id) {
  if (!id) return null;
  const u = await c.one('SELECT id, name FROM users WHERE id = :id AND is_active = 1', { id });
  if (!u) throw bad('Pick an active person to assign the task to.');
  return u;
}
function taskFields(b) {
  const title = str(b.title, 200);
  if (!title) throw bad('Task title is required.');
  const est = b.est_hours === '' || b.est_hours === null || b.est_hours === undefined ? null : Number(b.est_hours);
  if (est !== null && !(est >= 0 && est <= 10000)) throw bad('Estimated hours must be a number.');
  return { title, description: str(b.description, 20000), priority: PRIORITIES.includes(b.priority) ? b.priority : 'Medium', due_date: day(b.due_date), est_hours: est };
}

router.post('/projects/:id/tasks', h(async (req, res) => {
  const me = req.user;
  const out = await db.tx(async (c) => {
    const p = await project(c, int(req.params.id));
    if (!canManage(me, p)) throw forbidden('Only the project manager (or MD / AMD) can add tasks.');
    if (['COMPLETED', 'CANCELLED'].includes(p.status)) throw bad('This project is closed.');
    const f = taskFields(req.body);
    const who = await checkAssignee(c, int(req.body.assignee_id));
    const code = await nextTaskCode(c, p);
    const id = await c.insert('tasks', { ...f, project_id: p.id, code, task_type: 'Task', status: 'NEW', current_seq: 1,
      assignee_id: who ? who.id : null, created_by: me.id, created_at: now(), updated_at: now() });
    await U.log(c, me, 'project', p.id, 'Task added', `${code} · ${f.title}${who ? ` → ${who.name}` : ''}`);
    if (who) await U.notify(c, me, [who.id], `${me.name} assigned you a task: ${code} · ${f.title}`, '/my-work');
    return { id, code };
  });
  res.json(out);
}));

router.put('/tasks/:id', h(async (req, res) => {
  const me = req.user;
  await db.tx(async (c) => {
    const t = await c.one('SELECT * FROM tasks WHERE id = :id', { id: int(req.params.id) });
    if (!t) throw notFound('Task not found.');
    const p = await project(c, t.project_id);
    if (!canManage(me, p)) throw forbidden('Only the project manager (or MD / AMD) can edit tasks.');
    const f = taskFields(req.body);
    const who = await checkAssignee(c, int(req.body.assignee_id));
    const st = STATUSES.includes(req.body.status) ? req.body.status : t.status;
    await c.exec(`UPDATE tasks SET title = :title, description = :description, priority = :priority, due_date = :due_date, est_hours = :est_hours,
                  assignee_id = :a, status = :st, completed_at = :done, updated_at = :at WHERE id = :id`,
    { ...f, a: who ? who.id : null, st, done: st === 'COMPLETED' ? (t.completed_at || now()) : null, at: now(), id: t.id });
    await U.log(c, me, 'project', p.id, 'Task updated', `${t.code} · ${f.title}`);
    if (who && who.id !== t.assignee_id) await U.notify(c, me, [who.id], `${me.name} assigned you a task: ${t.code} · ${f.title}`, '/my-work');
  });
  res.json({ ok: true });
}));

router.post('/tasks/:id/status', h(async (req, res) => {
  const me = req.user; const st = req.body.status;
  await db.tx(async (c) => {
    const t = await c.one('SELECT * FROM tasks WHERE id = :id', { id: int(req.params.id) });
    if (!t) throw notFound('Task not found.');
    const p = await project(c, t.project_id);
    const mgr = canManage(me, p);
    if (!mgr && t.assignee_id !== me.id) throw forbidden('Only the assignee or the project manager can change this task.');
    if (!(mgr ? STATUSES : ASSIGNEE_STATUSES).includes(st)) throw bad('That status is not allowed.');
    await c.exec('UPDATE tasks SET status = :st, completed_at = :done, updated_at = :at WHERE id = :id',
      { st, done: st === 'COMPLETED' ? now() : null, at: now(), id: t.id });
    await U.log(c, me, 'project', p.id, 'Task status changed', `${t.code} · ${t.title}: ${t.status} → ${st}`);
    if (st === 'COMPLETED' && p.pm_id && p.pm_id !== me.id) await U.notify(c, me, [p.pm_id], `${me.name} completed ${t.code} · ${t.title}`, `/projects/${p.id}`);
  });
  res.json({ ok: true });
}));

router.get('/my/tasks', h(async (req, res) => {
  const since = W.addDays(W.istToday(), -14);
  res.json(await db.read((c) => c.query(`${TASK_SELECT} WHERE t.assignee_id = :me AND (t.status IN ('NEW','IN_PROGRESS','ON_HOLD','AWAITING_PICKUP','PENDING_PM')
      OR (t.status = 'COMPLETED' AND t.completed_at >= :since))
      ORDER BY CASE WHEN t.status = 'COMPLETED' THEN 1 ELSE 0 END, t.due_date, t.id`, { me: req.user.id, since: new Date(`${since}T00:00:00Z`) })));
}));

/* ============================================================ timesheet */
async function tsRoles(c) {
  const r = await c.one("SELECT setting_value AS v FROM app_settings WHERE setting_key = 'timesheet_roles'");
  return String((r && r.v) || 'PM,EMP').split(',').map((s) => s.trim()).filter(Boolean);
}

router.get('/timesheet', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const hol = await W.holidaySet(c);
    const today = W.istToday();
    const date = day(req.query.date) || today;
    if (date > today) throw bad('You cannot fill a future day.');
    const editable = W.editableDates(today, hol);
    const entries = await c.query(`SELECT e.id, e.task_id, e.project_id, e.hours, e.note FROM timesheet_entries e WHERE e.user_id = :me AND e.work_date = :d`, { me: me.id, d: date });
    const ids = entries.map((e) => e.task_id).filter(Boolean);
    const inl = db.inList('k', ids.length ? ids : [0]);
    const tasks = await c.query(`${TASK_SELECT} WHERE (t.assignee_id = :me AND t.status IN ('NEW','IN_PROGRESS','ON_HOLD','AWAITING_PICKUP','PENDING_PM'))
        OR (t.assignee_id = :me AND t.status = 'COMPLETED' AND t.completed_at >= :since) OR t.id IN (${inl.sql})
        ORDER BY p.code, t.id`, { me: me.id, since: new Date(`${W.addDays(date, -1)}T00:00:00Z`), ...inl.binds });
    const from = W.addDays(today, -13);
    const sums = await c.query(`SELECT work_date, SUM(hours) AS hours FROM timesheet_entries WHERE user_id = :me AND work_date >= :f GROUP BY work_date`, { me: me.id, f: from });
    const byDay = Object.fromEntries(sums.map((s) => [s.work_date, Number(s.hours)]));
    const days = [];
    const joined = [me.date_of_joining, me.created_at ? new Date(me.created_at).toISOString().slice(0, 10) : null].filter(Boolean).sort().pop() || from;
    for (let d = today; d >= from; d = W.addDays(d, -1)) days.push({ date: d, label: W.label(d), hours: byDay[d] || 0, working: W.isWorkingDay(d, hol) && d >= joined, editable: editable.includes(d) });
    const required = (await tsRoles(c)).includes(me.role_code);
    return { date, label: W.label(date), editable: editable.includes(date), editable_dates: editable, working: W.isWorkingDay(date, hol), required,
      tasks, entries, total: entries.reduce((a, e) => a + Number(e.hours), 0), days };
  });
  res.json(out);
}));

router.put('/timesheet', h(async (req, res) => {
  const me = req.user;
  const date = day(req.body.date);
  const list = Array.isArray(req.body.entries) ? req.body.entries : [];
  const out = await db.tx(async (c) => {
    const hol = await W.holidaySet(c);
    if (!date || !W.editableDates(W.istToday(), hol).includes(date)) throw bad('Only today, yesterday and the last working day can be filled.');
    const old = await c.query('SELECT task_id FROM timesheet_entries WHERE user_id = :me AND work_date = :d', { me: me.id, d: date });
    const had = new Set(old.map((o) => o.task_id));
    const rows = []; let total = 0; const seen = new Set();
    for (const e of list) {
      const tid = int(e.task_id); const hrs = Number(e.hours);
      if (!tid || !hrs) continue;
      if (seen.has(tid)) throw bad('Each task can appear only once per day.');
      seen.add(tid);
      if (!(hrs > 0 && hrs <= 16) || Math.round(hrs * 4) !== hrs * 4) throw bad('Hours must be between 0.25 and 16, in steps of 0.25 (15 minutes).');
      const t = await c.one('SELECT id, project_id, assignee_id, code FROM tasks WHERE id = :id', { id: tid });
      if (!t) throw bad('A task in the list no longer exists.');
      if (t.assignee_id !== me.id && !had.has(tid)) throw forbidden(`Task ${t.code} is not assigned to you.`);
      total += hrs;
      rows.push({ task_id: tid, project_id: t.project_id, hours: hrs, note: str(e.note, 1000) });
    }
    if (total > 24) throw bad('A day cannot have more than 24 hours.');
    await c.exec('DELETE FROM timesheet_entries WHERE user_id = :me AND work_date = :d', { me: me.id, d: date });
    for (const r of rows) await c.insert('timesheet_entries', { ...r, user_id: me.id, work_date: date, created_at: now(), updated_at: now() });
    await U.log(c, me, 'timesheet', me.id, 'Timesheet saved', `${date}: ${total} h on ${rows.length} task(s)`);
    return { ok: true, total, count: rows.length };
  });
  res.json(out);
}));

/* ============================================================ reports */
async function scope(c, me) {
  if (seesAll(me)) return { sql: '1 = 1', binds: {} };
  if (me.role_code === 'PM') return { sql: '(p.pm_id = :me OR e.user_id = :me)', binds: { me: me.id } };
  return { sql: 'e.user_id = :me', binds: { me: me.id } };
}
function range(q) {
  const today = W.istToday();
  const to = day(q.to) || today;
  const from = day(q.from) || `${to.slice(0, 7)}-01`;
  if (from > to) throw bad('"From" must be before "To".');
  if (W.addDays(from, 370) < to) throw bad('Please choose at most one year.');
  return { from, to };
}
async function hoursRows(c, me, q) {
  const { from, to } = range(q);
  const s = await scope(c, me);
  const where = ['e.work_date >= :f', 'e.work_date <= :t', s.sql]; const binds = { f: from, t: to, ...s.binds };
  for (const [k, col] of [['client_id', 'p.client_id'], ['division_id', 'p.division_id'], ['project_id', 'e.project_id'], ['user_id', 'e.user_id']]) {
    if (int(q[k])) { where.push(`${col} = :${k}`); binds[k] = int(q[k]); }
  }
  const rows = await c.query(`SELECT e.work_date, e.hours, e.note, e.user_id, u.name AS person, u.employee_code, u.role_code, e.project_id, p.code AS project_code,
       p.name AS project_name, cl.id AS client_id, cl.name AS client_name, dv.name AS division_name, e.task_id, t.code AS task_code, t.title AS task_title,
       t.status AS task_status, pm.name AS pm_name
     FROM timesheet_entries e JOIN users u ON u.id = e.user_id JOIN projects p ON p.id = e.project_id JOIN clients cl ON cl.id = p.client_id
     LEFT JOIN client_divisions dv ON dv.id = p.division_id LEFT JOIN tasks t ON t.id = e.task_id LEFT JOIN users pm ON pm.id = p.pm_id
     WHERE ${where.join(' AND ')} ORDER BY e.work_date DESC, u.name, p.code`, binds);
  return { from, to, rows: rows.map((r) => ({ ...r, hours: Number(r.hours) })) };
}
function summarise(rows) {
  const group = (keyFn, init) => {
    const m = new Map();
    for (const r of rows) {
      const k = keyFn(r); let g = m.get(k);
      if (!g) { g = { ...init(r), hours: 0, _days: new Set(), _people: new Set(), _projects: new Set() }; m.set(k, g); }
      g.hours += r.hours; g._days.add(r.work_date); g._people.add(r.user_id); g._projects.add(r.project_id);
    }
    return [...m.values()].map(({ _days, _people, _projects, ...g }) => ({ ...g, hours: Math.round(g.hours * 100) / 100, days: _days.size, people: _people.size, projects: _projects.size }))
      .sort((a, b) => b.hours - a.hours);
  };
  return {
    total: Math.round(rows.reduce((a, r) => a + r.hours, 0) * 100) / 100,
    by_person: group((r) => r.user_id, (r) => ({ user_id: r.user_id, person: r.person, employee_code: r.employee_code, role_code: r.role_code })),
    by_project: group((r) => r.project_id, (r) => ({ project_id: r.project_id, project_code: r.project_code, project_name: r.project_name, client_name: r.client_name, division_name: r.division_name, pm_name: r.pm_name })),
    by_client: group((r) => `${r.client_id}|${r.division_name || ''}`, (r) => ({ client_name: r.client_name, division_name: r.division_name || '(no division)' })),
    by_task: group((r) => `${r.task_id}|${r.user_id}`, (r) => ({ task_code: r.task_code, task_title: r.task_title, task_status: r.task_status, project_code: r.project_code, person: r.person })),
  };
}

router.get('/reports/hours', h(async (req, res) => {
  const out = await db.read(async (c) => {
    const { from, to, rows } = await hoursRows(c, req.user, req.query);
    return { from, to, ...summarise(rows), detail: rows.slice(0, 2000), detail_total: rows.length, scope: seesAll(req.user) ? 'all' : req.user.role_code === 'PM' ? 'my projects' : 'me' };
  });
  res.json(out);
}));

async function compliance(c, me, q) {
  const { from, to } = range(q);
  const hol = await W.holidaySet(c);
  const roles = await tsRoles(c);
  const lastDay = [to, W.addDays(W.istToday(), -1)].sort()[0];               // today is not over yet
  let users = await c.query(`SELECT u.id, u.name, u.role_code, u.employee_code, u.date_of_joining, u.created_at, u.reporting_manager_id, rm.name AS manager
                               FROM users u LEFT JOIN users rm ON rm.id = u.reporting_manager_id WHERE u.is_active = 1 ORDER BY u.name`);
  users = users.filter((u) => roles.includes(u.role_code));
  if (!seesAll(me)) users = users.filter((u) => u.reporting_manager_id === me.id || u.id === me.id);
  const filled = await c.query('SELECT user_id, work_date, SUM(hours) AS hours FROM timesheet_entries WHERE work_date >= :f AND work_date <= :t GROUP BY user_id, work_date', { f: from, t: to });
  const map = new Map();
  for (const r of filled) { if (!map.has(r.user_id)) map.set(r.user_id, new Map()); map.get(r.user_id).set(r.work_date, Number(r.hours)); }
  return { from, to, rows: users.map((u) => {
    const joined = [u.date_of_joining, u.created_at ? new Date(u.created_at).toISOString().slice(0, 10) : null].filter(Boolean).sort().pop() || from;   // not before they joined / were added
    const start = [from, joined].sort().pop();
    const need = start <= lastDay ? W.workingDaysBetween(start, lastDay, hol) : [];
    const mine = map.get(u.id) || new Map();
    const missed = need.filter((d) => !(mine.get(d) > 0));
    const hours = [...mine.values()].reduce((a, b) => a + b, 0);
    return { user_id: u.id, person: u.name, employee_code: u.employee_code, role_code: u.role_code, manager: u.manager, working_days: need.length,
      filled_days: need.length - missed.length, missed_days: missed.length, missed, hours: Math.round(hours * 100) / 100 };
  }).sort((a, b) => b.missed_days - a.missed_days || a.person.localeCompare(b.person)) };
}
router.get('/reports/compliance', A.roles('MD', 'AMD', 'HR', 'PM'), h(async (req, res) => res.json(await db.read((c) => compliance(c, req.user, req.query)))));

router.get('/reports/hours.xlsx', h(async (req, res) => {
  const { from, to, rows } = await db.read((c) => hoursRows(c, req.user, req.query));
  const comp = ['MD', 'AMD', 'HR', 'PM'].includes(req.user.role_code) ? await db.read((c) => compliance(c, req.user, req.query)) : null;
  const s = summarise(rows);
  const wb = new ExcelJS.Workbook(); wb.creator = 'DeliverIQ';
  const navy = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17365D' } };
  const sheet = (name, cols, data) => {
    const ws = wb.addWorksheet(name);
    ws.columns = cols.map(([header, key, width]) => ({ header, key, width }));
    const hr = ws.getRow(1); hr.font = { bold: true, color: { argb: 'FFFFFFFF' } }; hr.fill = navy; ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const d of data) ws.addRow(d);
    return ws;
  };
  sheet('By person', [['Person', 'person', 28], ['Emp code', 'employee_code', 12], ['Role', 'role_code', 8], ['Hours', 'hours', 10], ['Days', 'days', 8], ['Projects', 'projects', 10]], s.by_person);
  sheet('By project', [['Project code', 'project_code', 30], ['Project', 'project_name', 34], ['Client', 'client_name', 22], ['Division', 'division_name', 18], ['PM', 'pm_name', 20], ['Hours', 'hours', 10], ['People', 'people', 8]], s.by_project);
  sheet('By client & division', [['Client', 'client_name', 26], ['Division', 'division_name', 22], ['Hours', 'hours', 10], ['Projects', 'projects', 10], ['People', 'people', 8]], s.by_client);
  sheet('By task', [['Task', 'task_code', 34], ['Title', 'task_title', 40], ['Status', 'task_status', 12], ['Person', 'person', 24], ['Hours', 'hours', 10], ['Days', 'days', 8]], s.by_task);
  sheet('Detail', [['Date', 'work_date', 12], ['Person', 'person', 24], ['Client', 'client_name', 20], ['Division', 'division_name', 16], ['Project', 'project_code', 28], ['Task', 'task_code', 30], ['Task title', 'task_title', 36], ['Hours', 'hours', 8], ['Note', 'note', 50]], rows);
  if (comp) sheet('Timesheet compliance', [['Person', 'person', 26], ['Manager', 'manager', 22], ['Working days', 'working_days', 13], ['Filled', 'filled_days', 9], ['Missed', 'missed_days', 9], ['Missed dates', 'missed_s', 60], ['Hours', 'hours', 9]],
    comp.rows.map((r) => ({ ...r, missed_s: r.missed.join(', ') })));
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="DeliverIQ-hours-${from}-to-${to}.xlsx"`);
  await wb.xlsx.write(res); res.end();
}));

module.exports = { router, compliance, tsRoles };
