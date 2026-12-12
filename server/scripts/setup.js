#!/usr/bin/env node
/* DeliverIQ setup: check DB, seed reference data, create first MD.
 *   node scripts/setup.js check                    test the Oracle connection and list tables
 *   node scripts/setup.js seed                     default workflows, leave types, holidays (only if empty)
 *   node scripts/setup.js create-md "Name" email   create the first Managing Director (asks for password)
 *   node scripts/setup.js reset-password email     print a temporary password
 *   node scripts/setup.js create-user              (ATP) create the DELIVERIQ user, connecting once as ADMIN
 *   node scripts/setup.js ddl                      create / add missing tables from db/02_tables.sql
 */
const readline = require('readline');
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const db = require('../src/db');
const A = require('../src/auth');
const { TABLES } = require('../src/schema');

const DEFAULT_STAGES = [
  ['Development', 'Build the enhancement / fix as per the requirement and unit test it.', 0],
  ['Code Review', 'Peer review of the code: standards, performance, security.', 0],
  ['Dev Testing', 'Functional testing in DEV. PM approves for UAT migration.', 1],
  ['UAT Migration', 'Cloud team migrates the approved build to UAT.', 0],
  ['UAT Testing', 'Testing team and client validate in UAT. Attach test evidence.', 1],
  ['Client Sign-off', 'Collect written client sign-off for production. Attach sign-off mail/document.', 1],
  ['Production Migration', 'Cloud team migrates to PROD after sign-off and confirms deployment.', 0],
];

function ask(q, hidden) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); };
    }
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(a); });
  });
}

async function check() {
  if (config.db.driver === 'sqlite') { console.log('SQLite (test database): OK'); return; }
  const rows = await db.read((c) => c.query("SELECT LOWER(table_name) AS t FROM user_tables"));
  const have = new Set(rows.map((r) => r.t));
  const missing = Object.keys(TABLES).filter((t) => !have.has(t));
  const ver = await db.read((c) => c.one('SELECT banner_full AS v FROM v$version FETCH FIRST 1 ROWS ONLY').catch(() => ({ v: '?' })));
  console.log('Connected:', (ver && ver.v ? ver.v.split('\n')[0] : 'ok'));
  console.log(`Tables: ${Object.keys(TABLES).length - missing.length}/${Object.keys(TABLES).length} present`);
  if (missing.length) { console.log('Missing:', missing.join(', ')); process.exitCode = 2; }
}

async function seed() {
  await db.tx(async (c) => {
    const now = new Date();
    if (!(await c.one('SELECT id FROM workflows FETCH FIRST 1 ROWS ONLY'))) {
      const w = await c.insert('workflows', { name: 'Standard Delivery Lifecycle', scope: 'GLOBAL', is_default: 1, is_active: 1, created_at: now,
        description: 'ProwessIQ default flow: Development → Code Review → Dev Testing → UAT → Client Sign-off → Production' });
      let s = 0;
      for (const [name, description, req] of DEFAULT_STAGES) { s += 1; await c.insert('workflow_stages', { workflow_id: w, seq: s, name, description, require_doc: req }); }
      const q = await c.insert('workflows', { name: 'Quick Fix / Support', scope: 'GLOBAL', is_default: 0, is_active: 1, created_at: now, description: 'Short flow for small fixes and support tickets' });
      s = 0;
      for (const name of ['Development', 'Code Review', 'Production Migration']) { s += 1; await c.insert('workflow_stages', { workflow_id: q, seq: s, name, require_doc: 0 }); }
      console.log('Seeded default workflows.');
    }
    if (!(await c.one('SELECT id FROM leave_types FETCH FIRST 1 ROWS ONLY'))) {
      const types = [['CL', 'Casual Leave', 'LEAVE', 12, 1, 'blue'], ['SL', 'Sick Leave', 'LEAVE', 12, 1, 'purple'],
        ['PL', 'Privilege / Earned Leave', 'LEAVE', 15, 1, 'green'], ['LOP', 'Loss of Pay', 'LEAVE', null, 0, 'red'], ['WFH', 'Work From Home', 'WFH', 24, 1, 'amber']];
      let i = 0;
      for (const [code, name, kind, quota, paid, color] of types) {
        i += 1; await c.insert('leave_types', { code, name, kind, annual_quota: quota, paid, allow_half: 1, color, is_active: 1, sort_order: i });
      }
      const y = now.getFullYear();
      for (const yy of [y, y + 1]) {
        for (const [md, nm] of [['01-26', 'Republic Day'], ['08-15', 'Independence Day'], ['10-02', 'Gandhi Jayanti'], ['12-25', 'Christmas']]) {
          if (!(await c.one('SELECT id FROM holidays WHERE hdate = :d', { d: `${yy}-${md}` }))) await c.insert('holidays', { hdate: `${yy}-${md}`, name: nm, optional: 0 });
        }
      }
      for (const [k, v] of [['leave_year_start', '1'], ['weekly_off', '5,6']]) {
        if (!(await c.one('SELECT setting_key FROM app_settings WHERE setting_key = :k', { k }))) {
          await c.exec('INSERT INTO app_settings (setting_key, setting_value) VALUES (:k, :v)', { k, v });
        }
      }
      console.log('Seeded leave types, holidays and settings.');
    }
  });
}

async function createMd(name, email) {
  if (!name || !email) throw new Error('usage: create-md "Full Name" email@company.com');
  const pw = await ask('Password (min 8, letters+numbers): ', true);
  const p = A.passwordProblem(pw); if (p) throw new Error(p);
  if (pw !== await ask('Confirm password: ', true)) throw new Error('Passwords do not match');
  await db.tx(async (c) => {
    if (await c.one('SELECT id FROM users WHERE email = :e', { e: email.toLowerCase() })) throw new Error('User already exists');
    await c.insert('users', { name, email: email.toLowerCase(), password_hash: await A.hashPassword(pw), role_code: 'MD', designation: 'Managing Director',
      is_active: 1, must_change_pw: 0, created_at: new Date() });
  });
  console.log(`Created MD ${email}`);
}

/* Splits db/02_tables.sql into statements (skips SQL*Plus commands). */
function ddlStatements() {
  const f = path.join(__dirname, '..', '..', 'db', '02_tables.sql');
  const body = fs.readFileSync(f, 'utf8').split('\n')
    .filter((l) => !/^\s*(--|SET |WHENEVER |PROMPT|EXIT)/i.test(l)).join('\n');
  return body.split(/;\s*\n/).map((x) => x.trim()).filter((x) => /^CREATE /i.test(x));
}

async function ddl() {
  if (config.db.driver === 'sqlite') { console.log('SQLite: tables are created automatically - nothing to do.'); return; }
  const stmts = ddlStatements();
  // order matters on an existing database: 1) tables, 2) new columns on old tables, 3) indexes (may use those new columns)
  const isTable = (st) => /^\s*CREATE\s+TABLE/i.test(st);
  let n = 0;
  const run = (list) => db.read(async (c) => {
    for (const st of list) {
      try { await c.exec(st); n += 1; } catch (e) {
        if (e.errorNum === 955 || e.errorNum === 1408) continue;   // already exists
        throw new Error(`${e.message}\n  while running: ${st.slice(0, 120)}…`);
      }
    }
  });
  await run(stmts.filter(isTable));
  await addMissingColumns();
  await run(stmts.filter((st) => !isTable(st)));
  console.log(`Schema objects checked/created: ${n}/${stmts.length}`);
  await createViews();
}

/* Views from src/views.js (CREATE OR REPLACE = re-runnable). */
async function createViews() {
  const views = require('../src/views');
  for (const v of views) {
    try { await db.read((c) => c.exec(v.sql)); } catch (e) { throw new Error(`${e.message}\n  while creating view ${v.name}`); }
  }
  console.log(`Views created/replaced: ${views.map((v) => v.name.toUpperCase()).join(', ')}`);
}

/* Columns added to schema.js after a table already exists: CREATE TABLE IF NOT EXISTS won't add them, so
   compare with user_tab_columns and ALTER TABLE ... ADD what is missing. Re-runnable; never drops anything. */
async function addMissingColumns() {
  const { parseCol } = require('../src/schema');
  const { oraColType } = require('./gen-ddl');
  const have = new Set((await db.read((c) => c.query('SELECT LOWER(table_name) AS t, LOWER(column_name) AS c FROM user_tab_columns')))
    .map((r) => `${r.t}.${r.c}`));
  let added = 0;
  for (const [t, cols] of Object.entries(TABLES)) {
    if (![...have].some((k) => k.startsWith(`${t}.`))) continue;          // table itself was just created
    for (const [col, spec] of Object.entries(cols)) {
      if (col.startsWith('_') || have.has(`${t}.${col}`)) continue;
      const o = parseCol(spec);
      if (o.type === 'id') continue;
      if (o.nn && o.def === undefined) { console.log(`  SKIPPED ${t}.${col}: NOT NULL without a default cannot be added to existing rows.`); continue; }
      let sql = `ALTER TABLE ${t} ADD (${col} ${oraColType(o)}`;
      if (o.type === 'bool') sql += ` CHECK (${col} IN (0,1))`;
      if (o.ck) sql += ` CHECK (${o.ck})`;
      if (o.type.startsWith('fk:')) sql += ` REFERENCES ${o.type.slice(3)}(id)${o.del === 'cascade' ? ' ON DELETE CASCADE' : o.del === 'null' ? ' ON DELETE SET NULL' : ''}`;
      sql += ')';
      await db.read((c) => c.exec(sql));
      console.log(`  Added column ${t}.${col}`);
      added += 1;
    }
  }
  console.log(added ? `New columns added: ${added}` : 'All columns present.');
}

/* ATP: create the application user once, using the ADMIN account (password is not stored). */
async function createAppUser() {
  const oracledb = require('oracledb');
  const pw = config.db.password;
  if (!pw || /["']/.test(pw) || pw.length < 12 || !/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/\d/.test(pw)) {
    throw new Error('DB_PASSWORD for DELIVERIQ must be 12-30 chars with upper, lower case and a number, and no quotes (Autonomous Database rule).');
  }
  const adminPw = process.env.ADMIN_PASSWORD || await ask('ADMIN password of the Autonomous Database (used once, not saved): ', true);
  const c = await oracledb.getConnection({ user: 'ADMIN', password: adminPw, connectString: config.db.connectString, ...db.walletOpts() });
  try {
    const u = config.db.user.toUpperCase();
    const exists = (await c.execute('SELECT COUNT(*) AS N FROM dba_users WHERE username = :u', { u }, { outFormat: oracledb.OUT_FORMAT_OBJECT })).rows[0].N;
    if (!exists) await c.execute(`CREATE USER ${u} IDENTIFIED BY "${pw}" QUOTA UNLIMITED ON DATA`);
    else await c.execute(`ALTER USER ${u} IDENTIFIED BY "${pw}" ACCOUNT UNLOCK`);
    await c.execute(`GRANT CREATE SESSION, CREATE TABLE, CREATE VIEW, CREATE SEQUENCE, CREATE PROCEDURE, CREATE TRIGGER, CREATE TYPE TO ${u}`);
    console.log(exists ? `User ${u} already existed - password refreshed, grants checked.` : `User ${u} created.`);
  } finally { await c.close(); }
}

async function resetPassword(email) {
  const t = A.tempPassword();
  const n = await db.tx(async (c) => (await c.exec('UPDATE users SET password_hash = :h, must_change_pw = 1, is_active = 1 WHERE email = :e',
    { h: await A.hashPassword(t), e: String(email).toLowerCase() })).rowsAffected);
  console.log(n ? `Temporary password for ${email}: ${t}` : 'No such user');
}

(async () => {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'create-user') {
    try { await createAppUser(); } catch (e) { console.error('ERROR:', e.message); process.exitCode = 1; }
    return;
  }
  await db.init();
  try {
    if (cmd === 'check') await check();
    else if (cmd === 'seed') await seed();
    else if (cmd === 'create-md') await createMd(a, b);
    else if (cmd === 'users') console.log((await db.read((c) => c.one('SELECT COUNT(*) AS n FROM users'))).n);
    else if (cmd === 'reset-password') await resetPassword(a);
    else if (cmd === 'ddl') await ddl();
    else console.log('commands: check | seed | create-md "Name" email | reset-password email | users');
  } catch (e) { console.error('ERROR:', e.message); process.exitCode = 1; }
  await db.close();
})();
