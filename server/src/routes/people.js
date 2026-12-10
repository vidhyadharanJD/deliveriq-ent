/* People (users), clients, teams */
const router = require('express').Router();
const db = require('../db');
const A = require('../auth');
const U = require('../util');

const { h, bad, forbidden, notFound, str, int, day, bool, now, EXEC } = U;
const isExec = (u) => EXEC.includes(u.role_code);
const creatableRoles = (u) => (isExec(u) ? ['MD', 'AMD', 'HR', 'PM', 'EMP'] : ['HR', 'PM', 'EMP']);

/* ------------------------------------------------------------------ users */
router.get('/users', A.roles('MD', 'AMD', 'HR'), h(async (req, res) => {
  const rows = await db.read((c) => c.query(`
    SELECT u.id, u.name, u.email, u.role_code, u.designation, u.department, u.phone, u.employee_code, u.is_active,
           u.last_login, u.reporting_manager_id, rm.name AS rm_name,
           (SELECT COUNT(*) FROM tasks t WHERE t.assignee_id = u.id AND t.status = 'IN_PROGRESS') AS active_tasks
      FROM users u LEFT JOIN users rm ON rm.id = u.reporting_manager_id
     ORDER BY u.is_active DESC, u.name`));
  const tm = await db.read((c) => c.query(`SELECT m.user_id, t.name FROM team_members m JOIN teams t ON t.id = m.team_id ORDER BY t.name`));
  const teams = {};
  for (const r of tm) (teams[r.user_id] = teams[r.user_id] || []).push(r.name);
  res.json(rows.map((r) => ({ ...r, teams: teams[r.id] || [] })));
}));

/* lightweight list for pickers (any signed-in user) */
router.get('/people', h(async (req, res) => {
  res.json(await db.read((c) => c.query(`SELECT id, name, role_code, designation, phone FROM users WHERE is_active = 1 ORDER BY name`)));
}));

router.get('/users/:id', A.roles('MD', 'AMD', 'HR'), h(async (req, res) => {
  const u = await db.read((c) => c.one(`SELECT id, name, email, role_code, designation, department, phone, employee_code, date_of_joining,
                                         reporting_manager_id, is_active FROM users WHERE id = :id`, { id: int(req.params.id) }));
  if (!u) throw notFound();
  u.team_ids = (await db.read((c) => c.query('SELECT team_id FROM team_members WHERE user_id = :u', { u: u.id }))).map((r) => r.team_id);
  res.json(u);
}));

async function saveUser(req, res) {
  const me = req.user;
  const id = int(req.params.id);
  const b = req.body;
  const role = b.role_code;
  const email = String(b.email || '').trim().toLowerCase();
  const name = str(b.name, 150);
  const rm = int(b.reporting_manager_id);
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Name and a valid email are required.');
  if (!creatableRoles(me).includes(role)) throw forbidden('You cannot assign that role.');
  if (role !== 'MD' && !rm) throw bad('Reporting manager is required — leave requests go to them for approval.');
  if (id && rm === id) throw bad('A person cannot report to themselves.');
  const result = await db.tx(async (c) => {
    if (await c.one('SELECT id FROM users WHERE email = :e AND id <> :id', { e: email, id: id || 0 })) throw bad('A user with this email already exists.');
    const vals = {
      name, email, role_code: role, designation: str(b.designation, 150), department: str(b.department, 150),
      phone: str(b.phone, 40), employee_code: str(b.employee_code, 30), date_of_joining: day(b.date_of_joining), reporting_manager_id: rm,
    };
    let uid = id;
    let temp = null;
    if (id) {
      const old = await c.one('SELECT role_code FROM users WHERE id = :id', { id });
      if (!old) throw notFound();
      if (!creatableRoles(me).includes(old.role_code)) throw forbidden();
      const active = b.is_active === undefined ? 1 : bool(b.is_active);
      if (id === me.id && (!active || role !== me.role_code)) throw bad('You cannot deactivate yourself or change your own role.');
      await c.exec(`UPDATE users SET name = :name, email = :email, role_code = :role_code, designation = :designation, department = :department,
                    phone = :phone, employee_code = :employee_code, date_of_joining = :date_of_joining,
                    reporting_manager_id = :reporting_manager_id, is_active = :active WHERE id = :id`, { ...vals, active, id });
      await U.log(c, me, 'user', id, 'User updated', `${name} (${role})`);
    } else {
      let pw = b.password;
      if (!pw || pw.length < 8) { temp = A.tempPassword(); pw = temp; }
      uid = await c.insert('users', { ...vals, password_hash: await A.hashPassword(pw), is_active: 1, must_change_pw: 1, created_by: me.id, created_at: now() });
      await U.log(c, me, 'user', uid, 'User created', `${name} (${role})`);
    }
    if (Array.isArray(b.team_ids)) {
      await c.exec('DELETE FROM team_members WHERE user_id = :u', { u: uid });
      for (const t of b.team_ids.map(int).filter(Boolean)) await c.insert('team_members', { team_id: t, user_id: uid, added_at: now() });
    }
    return { id: uid, temp_password: temp };
  });
  res.json(result);
}
router.post('/users', A.roles('MD', 'AMD', 'HR'), h(saveUser));
router.put('/users/:id', A.roles('MD', 'AMD', 'HR'), h(saveUser));

router.post('/users/:id/reset', A.roles('MD', 'AMD', 'HR'), h(async (req, res) => {
  const id = int(req.params.id);
  const temp = A.tempPassword();
  await db.tx(async (c) => {
    const u = await c.one('SELECT name, role_code FROM users WHERE id = :id', { id });
    if (!u) throw notFound();
    if (!creatableRoles(req.user).includes(u.role_code)) throw forbidden();
    await c.exec('UPDATE users SET password_hash = :h, must_change_pw = 1 WHERE id = :id', { h: await A.hashPassword(temp), id });
    await U.log(c, req.user, 'user', id, 'Password reset');
  });
  res.json({ temp_password: temp });
}));

/* ---------------------------------------------------------------- clients */
router.get('/clients', h(async (req, res) => {
  res.json(await db.read((c) => c.query(`
    SELECT c.*, (SELECT COUNT(*) FROM projects p WHERE p.client_id = c.id) AS projects,
           (SELECT COUNT(*) FROM projects p WHERE p.client_id = c.id AND p.status = 'ACTIVE') AS active_projects
      FROM clients c ORDER BY c.is_active DESC, c.name`)));
}));

router.get('/clients/:id', h(async (req, res) => {
  const id = int(req.params.id);
  const out = await db.read(async (c) => {
    const cl = await c.one('SELECT * FROM clients WHERE id = :id', { id });
    if (!cl) throw notFound();
    cl.projects = await c.query(`SELECT p.id, p.code, p.name, p.status, p.priority, p.target_date, u.name AS pm_name
                                   FROM projects p LEFT JOIN users u ON u.id = p.pm_id WHERE p.client_id = :id ORDER BY p.created_at DESC`, { id });
    return cl;
  });
  res.json(out);
}));

async function saveClient(req, res) {
  const id = int(req.params.id);
  const b = req.body;
  const code = String(b.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  const name = str(b.name, 200);
  if (!code || !name) throw bad('Client code and name are required.');
  const out = await db.tx(async (c) => {
    if (await c.one('SELECT id FROM clients WHERE code = :code AND id <> :id', { code, id: id || 0 })) throw bad('That client code is already used.');
    const v = {
      code, name, industry: str(b.industry, 100), contact_name: str(b.contact_name, 150), contact_email: str(b.contact_email, 200),
      contact_phone: str(b.contact_phone, 40), address: str(b.address, 1000), description: str(b.description, 20000),
    };
    if (id) {
      await c.exec(`UPDATE clients SET code = :code, name = :name, industry = :industry, contact_name = :contact_name, contact_email = :contact_email,
                    contact_phone = :contact_phone, address = :address, description = :description, is_active = :act WHERE id = :id`,
      { ...v, act: b.is_active === undefined ? 1 : bool(b.is_active), id });
      await U.log(c, req.user, 'client', id, 'Client updated', name);
      return { id };
    }
    const nid = await c.insert('clients', { ...v, is_active: 1, created_by: req.user.id, created_at: now() });
    await U.log(c, req.user, 'client', nid, 'Client created', name);
    return { id: nid };
  });
  res.json(out);
}
router.post('/clients', A.roles('MD', 'AMD'), h(saveClient));
router.put('/clients/:id', A.roles('MD', 'AMD'), h(saveClient));

/* ------------------------------------------------------------------ teams */
router.get('/teams', h(async (req, res) => {
  const out = await db.read(async (c) => {
    const teams = await c.query(`SELECT t.*, u.name AS manager_name FROM teams t LEFT JOIN users u ON u.id = t.manager_id
                                  WHERE t.is_active = 1 ORDER BY t.name`);
    const mem = await c.query(`SELECT m.team_id, u.id, u.name, u.designation FROM team_members m JOIN users u ON u.id = m.user_id
                                WHERE u.is_active = 1 ORDER BY u.name`);
    const load = await c.query(`SELECT team_id, SUM(CASE WHEN status = 'AWAITING_PICKUP' THEN 1 ELSE 0 END) AS queue,
                                       SUM(CASE WHEN status = 'IN_PROGRESS' THEN 1 ELSE 0 END) AS wip
                                  FROM tasks WHERE team_id IS NOT NULL GROUP BY team_id`);
    const lm = Object.fromEntries(load.map((r) => [r.team_id, r]));
    return teams.map((t) => ({ ...t, members: mem.filter((m) => m.team_id === t.id).map(({ team_id, ...m }) => m),
      queue: Number((lm[t.id] || {}).queue || 0), wip: Number((lm[t.id] || {}).wip || 0) }));
  });
  res.json(out);
}));

const canEditTeam = (u, t) => ['MD', 'AMD', 'HR'].includes(u.role_code) || (u.role_code === 'PM' && (!t || t.manager_id === u.id));

async function saveTeam(req, res) {
  const id = int(req.params.id);
  const b = req.body;
  const me = req.user;
  const name = str(b.name, 150);
  if (!name) throw bad('Team name is required.');
  const code = (String(b.code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 3)) || U.abbr3(name);
  const out = await db.tx(async (c) => {
    const t = id ? await c.one('SELECT * FROM teams WHERE id = :id', { id }) : null;
    if (id && !t) throw notFound();
    if (!canEditTeam(me, t)) throw forbidden();
    if (await c.one('SELECT id FROM teams WHERE name = :n AND id <> :id', { n: name, id: id || 0 })) throw bad('A team with this name already exists.');
    if (await c.one('SELECT id FROM teams WHERE UPPER(code) = :c AND id <> :id', { c: code, id: id || 0 })) throw bad(`Team code ${code} is already used by another team.`);
    const v = { name, code, team_type: U.TEAM_TYPES.includes(b.team_type) ? b.team_type : 'Development', description: str(b.description, 2000),
      manager_id: me.role_code === 'PM' ? me.id : int(b.manager_id) };
    let tid = id;
    if (id) {
      await c.exec(`UPDATE teams SET name = :name, code = :code, team_type = :team_type, description = :description, manager_id = :manager_id
                    WHERE id = :id`, { ...v, id });
      await U.log(c, me, 'team', id, 'Team updated', name);
    } else {
      tid = await c.insert('teams', { ...v, is_active: 1, created_by: me.id, created_at: now() });
      await U.log(c, me, 'team', tid, 'Team created', name);
    }
    if (Array.isArray(b.member_ids)) {
      const old = new Set(await U.teamMemberIds(c, tid));
      await c.exec('DELETE FROM team_members WHERE team_id = :t', { t: tid });
      const ids = [...new Set(b.member_ids.map(int).filter(Boolean))];
      for (const m of ids) await c.insert('team_members', { team_id: tid, user_id: m, added_at: now() });
      await U.notify(c, me, ids.filter((m) => !old.has(m)), `You were added to team ${name}`, '/teams');
    }
    return { id: tid };
  });
  res.json(out);
}
router.post('/teams', A.roles('MD', 'AMD', 'HR', 'PM'), h(saveTeam));
router.put('/teams/:id', A.roles('MD', 'AMD', 'HR', 'PM'), h(saveTeam));

module.exports = router;
