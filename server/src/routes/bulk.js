/* Bulk user upload from Excel (MD / AMD / HR).
   GET  /users/bulk/template  -> sample .xlsx (Users sheet + Example + Instructions + existing people & teams)
   POST /users/bulk/preview   -> body = the .xlsx file; every row checked, nothing saved
   POST /users/bulk/import    -> body = the same file; checked again, valid rows created, others listed
   Same rules as adding one person (roles you may assign, reporting manager required except MD, unique email).
   Existing emails are skipped. Managers may be rows of the same file. Blank password = temporary password
   (returned once). Everyone gets must_change_pw = 1 (Zoho sign-in is not forced to change it). The file is never stored. */
const express = require('express');
const ExcelJS = require('exceljs');
const db = require('../db');
const A = require('../auth');
const U = require('../util');

const { h, bad, now, EXEC } = U;
const router = express.Router();
const ROLES = ['MD', 'AMD', 'HR', 'PM', 'EMP'];
const creatable = (u) => (EXEC.includes(u.role_code) ? ROLES : ['HR', 'PM', 'EMP']);
const MAX_ROWS = 1000;
const COLS = [
  { key: 'name', head: 'Name *', width: 26 },
  { key: 'email', head: 'Email *', width: 32 },
  { key: 'role', head: 'Role *', width: 10 },
  { key: 'password', head: 'Password', width: 16 },
  { key: 'manager', head: 'Reporting manager email *', width: 32 },
  { key: 'employee_code', head: 'Employee code', width: 15 },
  { key: 'department', head: 'Department', width: 18 },
  { key: 'designation', head: 'Designation', width: 22 },
  { key: 'phone', head: 'Phone', width: 15 },
  { key: 'doj', head: 'Date of joining', width: 15 },
  { key: 'teams', head: 'Teams (codes, comma separated)', width: 30 },
];
const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z]/g, '');
const HEAD_KEY = Object.fromEntries(COLS.map((c) => [norm(c.head), c.key]));
Object.assign(HEAD_KEY, { reportingmanager: 'manager', manageremail: 'manager', team: 'teams', dateofjoining: 'doj', empcode: 'employee_code' });

/* ------------------------------------------------------------ template */
router.get('/users/bulk/template', A.roles('MD', 'AMD', 'HR'), h(async (req, res) => {
  const [people, teams] = await db.read(async (c) => [
    await c.query('SELECT name, email, role_code FROM users WHERE is_active = 1 ORDER BY name'),
    await c.query('SELECT code, name FROM teams ORDER BY name'),
  ]);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'DeliverIQ';
  const navy = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17365D' } };
  const headStyle = (ws) => { const r = ws.getRow(1); r.font = { bold: true, color: { argb: 'FFFFFFFF' } }; r.fill = navy; r.height = 20; ws.views = [{ state: 'frozen', ySplit: 1 }]; };

  const ws = wb.addWorksheet('Users');
  ws.columns = COLS.map((c) => ({ header: c.head, key: c.key, width: c.width }));
  headStyle(ws);
  const roles = creatable(req.user);
  for (let r = 2; r <= MAX_ROWS + 1; r += 1) {
    ws.getCell(`C${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: [`"${roles.join(',')}"`],
      showErrorMessage: true, errorTitle: 'Role', error: `Choose one of: ${roles.join(', ')}` };
    ws.getCell(`J${r}`).numFmt = 'yyyy-mm-dd';
  }

  const ex = wb.addWorksheet('Example');
  ex.columns = COLS.map((c) => ({ header: c.head, key: c.key, width: c.width }));
  headStyle(ex);
  ex.addRow({ name: 'Priya Raman', email: 'priya.raman@prowessiq.com', role: 'PM', password: 'Welcome@2026', manager: people[0] ? people[0].email : 'md@prowessiq.com', employee_code: 'PIQ101', department: 'Delivery', designation: 'Project Manager', phone: '9876543210', doj: '2026-12-15', teams: teams[0] ? teams[0].code : '' });
  ex.addRow({ name: 'Karthik S', email: 'karthik.s@prowessiq.com', role: 'EMP', password: '', manager: 'priya.raman@prowessiq.com', employee_code: 'PIQ102', department: 'Delivery', designation: 'APEX Developer', phone: '', doj: '2026-12-15', teams: teams[0] ? teams[0].code : '' });

  const ins = wb.addWorksheet('Instructions');
  ins.getColumn(1).width = 110;
  [
    'How to fill the Users sheet', '',
    '1. One row per person on the "Users" sheet. Do not change the header row. See the "Example" sheet.',
    '2. Columns marked * are required. Reporting manager email is required for everyone except MD.',
    `3. Role: choose from the dropdown (${roles.join(', ')}). EMP = employee.`,
    '4. Reporting manager: email of an existing DeliverIQ user OR of another row in this same file.',
    '5. Password: optional. At least 8 characters with letters and numbers. Leave blank to get a temporary password',
    '   (shown once after the upload - download the result). Everyone is asked to change it at the first password login.',
    '   People can also sign in with Zoho (same email) without a password.',
    '6. Date of joining: YYYY-MM-DD, e.g. 2026-12-15.',
    '7. Teams: team codes from the "People & teams" sheet, separated by commas, e.g. APX, DBA.',
    '8. Emails that already exist in DeliverIQ are skipped (not changed).',
    '9. Upload the file in DeliverIQ: People > Bulk upload. You see a check of every row before anything is created.',
    '', 'Keep this file safe: it contains passwords. Delete it after the upload.',
  ].forEach((t, i) => { const c = ins.getCell(`A${i + 1}`); c.value = t; if (i === 0) c.font = { bold: true, size: 14, color: { argb: 'FF17365D' } }; });

  const ref = wb.addWorksheet('People & teams');
  ref.columns = [{ header: 'Existing person', width: 28 }, { header: 'Email', width: 34 }, { header: 'Role', width: 8 }, { header: '', width: 4 }, { header: 'Team code', width: 12 }, { header: 'Team name', width: 30 }];
  headStyle(ref);
  const n = Math.max(people.length, teams.length);
  for (let i = 0; i < n; i += 1) {
    const p = people[i] || {}; const t = teams[i] || {};
    ref.addRow([p.name || '', p.email || '', p.role_code || '', '', t.code || '', t.name || '']);
  }

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="DeliverIQ-bulk-users-template.xlsx"');
  await wb.xlsx.write(res);
  res.end();
}));

/* ------------------------------------------------------------ read + check */
function cellText(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if (v.text !== undefined) return cellText(v.text);                       // hyperlink (Excel turns emails into links)
    if (v.richText) return v.richText.map((t) => t.text).join('');
    if (v.result !== undefined) return cellText(v.result);                   // formula
    return '';
  }
  return String(v).trim();
}

async function readRows(buf) {
  if (!buf || !buf.length) throw bad('Please choose the Excel file to upload.');
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf); } catch (e) { throw bad('This is not a valid Excel (.xlsx) file. Use the sample template.'); }
  const ws = wb.getWorksheet('Users') || wb.worksheets[0];
  if (!ws) throw bad('The file has no sheets.');
  const map = {};
  ws.getRow(1).eachCell((cell, col) => { const k = HEAD_KEY[norm(cellText(cell.value))]; if (k) map[col] = k; });
  for (const need of ['name', 'email', 'role']) if (!Object.values(map).includes(need)) throw bad(`Column "${COLS.find((c) => c.key === need).head}" is missing. Use the sample template.`);
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row, rn) => {
    if (rn === 1) return;
    const r = { row: rn };
    for (const [col, key] of Object.entries(map)) r[key] = cellText(row.getCell(Number(col)).value);
    if (Object.keys(map).some((col) => r[map[col]])) rows.push(r);
  });
  if (!rows.length) throw bad('No people found on the Users sheet.');
  if (rows.length > MAX_ROWS) throw bad(`At most ${MAX_ROWS} people per upload.`);
  return rows;
}

async function check(c, me, rows) {
  const users = await c.query('SELECT id, email, is_active FROM users');
  const byEmail = new Map(users.map((u) => [String(u.email).toLowerCase(), u]));
  const teams = await c.query('SELECT id, code, name FROM teams');
  const team = new Map();
  for (const t of teams) { team.set(String(t.code).toLowerCase(), t.id); team.set(String(t.name).toLowerCase(), t.id); }
  const roles = creatable(me);
  const seen = new Map();
  for (const r of rows) {
    const e = [];
    r.email = r.email.toLowerCase(); r.manager = (r.manager || '').toLowerCase();
    r.role = (r.role || '').toUpperCase().replace('EMPLOYEE', 'EMP');
    if (!r.name) e.push('Name is missing');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.email)) e.push('Email is missing or not valid');
    if (!ROLES.includes(r.role)) e.push(`Role must be one of ${ROLES.join(', ')}`);
    else if (!roles.includes(r.role)) e.push(`You cannot create ${r.role} users`);
    if (r.password) { const p = A.passwordProblem(r.password); if (p) e.push(p); }
    if (r.doj && !/^\d{4}-\d{2}-\d{2}$/.test(r.doj)) e.push('Date of joining must be YYYY-MM-DD');
    r.team_ids = [];
    for (const t of (r.teams || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean)) {
      const id = team.get(t.toLowerCase()); if (id) r.team_ids.push(id); else e.push(`Unknown team "${t}"`);
    }
    if (r.email && seen.has(r.email)) e.push(`Same email as row ${seen.get(r.email)}`);
    if (r.email) seen.set(r.email, r.row);
    if (r.role !== 'MD' && !r.manager) e.push('Reporting manager email is missing');
    if (r.manager && r.manager === r.email) e.push('A person cannot report to themselves');
    r.errors = e;
    r.status = e.length ? 'error' : byEmail.has(r.email) ? 'exists' : 'ok';
  }
  // managers: an existing active user, or a valid new row in this file (repeat until stable)
  const fileRow = new Map();
  for (const r of rows) if (r.email && !fileRow.has(r.email)) fileRow.set(r.email, r);   // first row per email
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of rows) {
      if (r.status !== 'ok' || !r.manager) continue;
      const dbm = byEmail.get(r.manager);
      const fm = fileRow.get(r.manager);
      let msg = null;
      if (dbm) { if (!dbm.is_active) msg = 'Reporting manager is inactive'; }
      else if (!fm) msg = `Reporting manager ${r.manager} is not in DeliverIQ or in this file`;
      else if (fm.status === 'error') msg = `Reporting manager's row ${fm.row} has errors`;
      if (msg) { r.errors.push(msg); r.status = 'error'; changed = true; }
    }
  }
  // circular manager chains inside the file (find all first, then mark, so every person in a loop is flagged)
  const inLoop = [];
  for (const r of rows) {
    if (r.status !== 'ok') continue;
    const path = new Set([r.email]); let m = r.manager;
    while (m && !byEmail.has(m) && fileRow.has(m) && fileRow.get(m).status === 'ok') {
      if (path.has(m)) { inLoop.push(r); break; }
      path.add(m); m = fileRow.get(m).manager;
    }
  }
  for (const r of inLoop) { r.errors.push('Circular reporting managers in this file'); r.status = 'error'; }
  const summary = { total: rows.length, ok: 0, exists: 0, error: 0 };
  for (const r of rows) summary[r.status] += 1;
  return { rows: rows.map(({ password, team_ids, ...rest }) => ({ ...rest, has_password: Boolean(password) })), summary, full: rows, byEmail };
}

const raw = express.raw({ type: () => true, limit: '6mb' });

router.post('/users/bulk/preview', A.roles('MD', 'AMD', 'HR'), raw, h(async (req, res) => {
  const rows = await readRows(req.body);
  const out = await db.read((c) => check(c, req.user, rows));
  res.json({ rows: out.rows, summary: out.summary });
}));

router.post('/users/bulk/import', A.roles('MD', 'AMD', 'HR'), raw, h(async (req, res) => {
  const rows = await readRows(req.body);
  const me = req.user;
  const result = await db.tx(async (c) => {
    const chk = await check(c, me, rows);
    const todo = chk.full.filter((r) => r.status === 'ok');
    const idOf = new Map([...chk.byEmail].map(([e, u]) => [e, u.id]));
    const created = [];
    const t = now();
    let progress = true;
    while (todo.length && progress) {                    // managers first, then the people who report to them
      progress = false;
      for (let i = 0; i < todo.length; i += 1) {
        const r = todo[i];
        if (r.manager && !idOf.has(r.manager)) continue;
        const temp = r.password ? null : A.tempPassword();
        const id = await c.insert('users', {
          name: r.name.slice(0, 150), email: r.email, role_code: r.role, designation: (r.designation || '').slice(0, 150) || null,
          department: (r.department || '').slice(0, 150) || null, phone: (r.phone || '').slice(0, 40) || null,
          employee_code: (r.employee_code || '').slice(0, 30) || null, date_of_joining: r.doj || null,
          reporting_manager_id: r.manager ? idOf.get(r.manager) : null,
          password_hash: await A.hashPassword(r.password || temp), is_active: 1, must_change_pw: 1, created_by: me.id, created_at: t,
        });
        for (const tid of [...new Set(r.team_ids)]) await c.insert('team_members', { team_id: tid, user_id: id, added_at: t });
        await U.log(c, me, 'user', id, 'User created (bulk upload)', `${r.name} (${r.role})`);
        idOf.set(r.email, id);
        created.push({ row: r.row, name: r.name, email: r.email, role: r.role, temp_password: temp });
        todo.splice(i, 1); i -= 1; progress = true;
      }
    }
    if (created.length) await U.log(c, me, 'user', 0, `Bulk upload: ${created.length} users created`);
    return { created, rows: chk.rows, summary: { ...chk.summary, created: created.length } };
  });
  res.json(result);
}));

module.exports = router;
