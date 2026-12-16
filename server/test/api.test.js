/* API tests against the in-memory SQLite copy of the schema.  Run: npm test */
process.env.DB_DRIVER = 'sqlite';
process.env.CLIENT_DIST = '/nonexistent';
const test = require('node:test');
const assert = require('node:assert');
const db = require('../src/db');
const A = require('../src/auth');
const { createApp } = require('../src');

let base; let server;
const jars = {};

async function call(who, method, path, body) {
  const headers = { 'Content-Type': 'application/json', 'X-DIQ': '1' };
  if (jars[who]) headers.Cookie = jars[who];
  const r = await fetch(base + '/api' + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  if (sc) jars[who] = sc.split(';')[0];
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}
const login = (who, email, password = 'Welcome@123') => call(who, 'POST', '/auth/login', { email, password });

test.before(async () => {
  await db.init();
  await db.tx(async (c) => {
    const h = await A.hashPassword('Welcome@123');
    const mk = (name, email, role, rm) => c.insert('users', { name, email, password_hash: h, role_code: role, is_active: 1, must_change_pw: 0, reporting_manager_id: rm || null, created_at: new Date() });
    const md = await mk('Bala', 'md@x.com', 'MD');
    await mk('Hema', 'hr@x.com', 'HR', md);
    const pm1 = await mk('Priya', 'pm1@x.com', 'PM', md);
    await mk('Karthik', 'pm2@x.com', 'PM', md);
    await mk('Arun', 'dev1@x.com', 'EMP', pm1);
  });
  // reference data via setup seed logic
  const wf = await db.tx(async (c) => {
    const w = await c.insert('workflows', { name: 'Standard', scope: 'GLOBAL', is_default: 1, is_active: 1, created_at: new Date() });
    let s = 0;
    for (const n of ['Development', 'Code Review', 'Production Migration']) { s += 1; await c.insert('workflow_stages', { workflow_id: w, seq: s, name: n, require_doc: 0 }); }
    return w;
  });
  assert.ok(wf);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { server.close(); });

test('auth: login, me, csrf, bad password', async () => {
  assert.equal((await login('md', 'md@x.com', 'wrong')).status, 401);
  const r = await login('md', 'MD@x.com');
  assert.equal(r.status, 200); assert.equal(r.data.user.role, 'MD');
  assert.equal((await call('md', 'GET', '/auth/me')).data.user.email, 'md@x.com');
  const noHdr = await fetch(base + '/api/clients', { method: 'POST', headers: { Cookie: jars.md, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(noHdr.status, 403);
  assert.equal((await call('anon', 'GET', '/projects')).status, 401);
});

test('people, clients, teams', async () => {
  await login('hr', 'hr@x.com');
  const noRm = await call('hr', 'POST', '/users', { name: 'New', email: 'n@x.com', role_code: 'EMP' });
  assert.equal(noRm.status, 400); assert.match(noRm.data.error, /Reporting manager/);
  const mdRole = await call('hr', 'POST', '/users', { name: 'Boss', email: 'b@x.com', role_code: 'MD' });
  assert.equal(mdRole.status, 403);
  const nu = await call('hr', 'POST', '/users', { name: 'Divya', email: 'dev2@x.com', role_code: 'EMP', reporting_manager_id: 3 });
  assert.equal(nu.status, 200); assert.ok(nu.data.temp_password);
  const fresh = await login('dev2', 'dev2@x.com', nu.data.temp_password);
  assert.equal(fresh.data.user.must_change_pw, true);
  assert.equal((await call('dev2', 'GET', '/projects')).status, 428);
  assert.equal((await call('dev2', 'POST', '/auth/password', { current: nu.data.temp_password, new: 'Newpass123', confirm: 'Newpass123' })).status, 200);
  assert.equal((await call('dev2', 'GET', '/projects')).status, 200);

  assert.equal((await call('hr', 'POST', '/clients', { code: 'TJD', name: 'Titan' })).status, 403);
  const cl = await call('md', 'POST', '/clients', { code: 'tjd', name: 'Titan Jewellery' });
  assert.equal(cl.status, 200);
  assert.equal((await call('md', 'POST', '/clients', { code: 'TJD', name: 'Dup' })).status, 400);
  const tm = await call('md', 'POST', '/teams', { name: 'APEX Development', code: 'apx', member_ids: [5, 6] });
  assert.equal(tm.status, 200);
  const teams = await call('md', 'GET', '/teams');
  assert.equal(teams.data[0].code, 'APX'); assert.equal(teams.data[0].members.length, 2);
  assert.equal((await call('md', 'POST', '/teams', { name: 'Other', code: 'APX' })).status, 400);
  const users = await call('md', 'GET', '/users');
  assert.ok(users.data.find((u) => u.name === 'Arun').teams.includes('APEX Development'));
});

test('projects: MD to pool, PM accepts; PM creates own; codes; permissions', async () => {
  await login('pm1', 'pm1@x.com'); await login('pm2', 'pm2@x.com'); await login('dev1', 'dev1@x.com');
  const prev = await call('pm1', 'GET', '/projects/code-preview?client=1&team=1&name=SG POS&start=2026-12-09');
  assert.equal(prev.data.code, 'TJD-APX-SGP-2627-001');
  const pool = await call('md', 'POST', '/projects', { name: 'Asset Portal', client_id: 1, team_id: 1, workflow_id: 1, start_date: '2026-12-01' });
  assert.equal(pool.status, 200); assert.equal(pool.data.code, 'TJD-APX-ASS-2627-001');
  const pid = pool.data.id;
  assert.equal((await call('pm2', 'POST', `/projects/${pid}/accept`)).status, 200);
  assert.equal((await call('pm1', 'POST', `/projects/${pid}/accept`)).status, 400);
  const own = await call('pm1', 'POST', '/projects', { name: 'SG POS', client_id: 1, team_id: 1, workflow_id: 1, pm_id: 4, start_date: '2026-12-09' });
  assert.equal(own.status, 200); assert.equal(own.data.code, 'TJD-APX-SGP-2627-002');
  const p = await call('pm1', 'GET', `/projects/${own.data.id}`);
  assert.equal(p.data.pm_id, 3); assert.equal(p.data.status, 'ACTIVE'); assert.equal(p.data.stages.length, 0); assert.equal(p.data.can_manage, true);   // workflows are chosen per task now
  assert.equal((await call('pm2', 'PUT', `/projects/${own.data.id}`, { name: 'x', client_id: 1 })).status, 403);
  assert.equal((await call('dev1', 'POST', '/projects', { name: 'x', client_id: 1, workflow_id: 1 })).status, 403);
  assert.equal((await call('dev1', 'GET', `/projects/${own.data.id}`)).status, 403);
  const n = await call('md', 'GET', '/notifications');
  assert.ok(n.data.items.some((i) => /Priya created project/.test(i.message)));
  assert.equal((await call('pm1', 'PUT', `/projects/${own.data.id}/stages`, { stages: [{ name: 'Build' }, { name: 'Deploy', require_doc: true }] })).status, 200);
  assert.equal((await call('pm1', 'GET', `/projects/${own.data.id}`)).data.stages[1].require_doc, 1);
  assert.equal((await call('pm1', 'POST', `/projects/${own.data.id}/status`, { status: 'ON_HOLD', note: 'client freeze' })).status, 200);
  const list = await call('pm1', 'GET', '/projects');
  assert.ok(list.data.length >= 1 && list.data.every((x) => x.pm_id === 3 || x.status === 'OPEN'));
  assert.equal((await call('md', 'POST', `/projects/${pid}/assign-pm`, { pm_id: 3 })).status, 200);
});

test('workflows, dashboard, lookups', async () => {
  const w = await call('pm1', 'POST', '/workflows', { name: 'My quick flow', scope: 'GLOBAL', stages: [{ name: 'Do' }, { name: 'Check' }] });
  assert.equal(w.status, 200);
  const all = await call('pm1', 'GET', '/workflows');
  const mine = all.data.find((x) => x.id === w.data.id);
  assert.equal(mine.scope, 'PM'); assert.equal(mine.pm_id, 3); assert.equal(mine.stages.length, 2);
  for (const who of ['md', 'hr', 'pm1', 'dev1']) {
    const d = await call(who, 'GET', '/dashboard');
    assert.equal(d.status, 200, who);
  }
  assert.ok((await call('md', 'GET', '/dashboard')).data.proj_stats);
  assert.equal((await call('md', 'GET', '/lookups')).data.priorities.length, 4);
});

test('colour themes: personal choice, company default, permissions', async () => {
  assert.equal((await call('anon', 'GET', '/auth/theme')).data.company_theme, 'prowess');
  await login('dev', 'dev1@x.com');
  let me = (await call('dev', 'GET', '/auth/me')).data.user;
  assert.equal(me.theme, null); assert.equal(me.company_theme, 'prowess');
  assert.equal((await call('dev', 'POST', '/auth/theme', { theme: 'dark' })).status, 200);
  assert.equal((await call('dev', 'GET', '/auth/me')).data.user.theme, 'dark');
  assert.equal((await call('dev', 'POST', '/auth/theme', { theme: 'neon' })).status, 400);
  assert.equal((await call('anon', 'POST', '/auth/theme', { theme: 'dark' })).status, 401);
  // company default: EMP and PM refused, HR allowed (and audited)
  assert.equal((await call('dev', 'POST', '/auth/company-theme', { theme: 'ocean' })).status, 403);
  await login('pm1', 'pm1@x.com');
  assert.equal((await call('pm1', 'POST', '/auth/company-theme', { theme: 'ocean' })).status, 403);
  await login('hr', 'hr@x.com');
  assert.equal((await call('hr', 'POST', '/auth/company-theme', { theme: 'bad' })).status, 400);
  assert.equal((await call('hr', 'POST', '/auth/company-theme', { theme: 'ocean' })).status, 200);
  assert.equal((await call('hr', 'POST', '/auth/company-theme', { theme: 'forest' })).status, 200);   // update path
  assert.equal((await call('anon', 'GET', '/auth/theme')).data.company_theme, 'forest');
  me = (await call('dev', 'GET', '/auth/me')).data.user;
  assert.equal(me.theme, 'dark'); assert.equal(me.company_theme, 'forest');                          // own choice wins
  assert.equal((await call('dev', 'POST', '/auth/theme', { theme: null })).status, 200);              // back to default
  assert.equal((await call('dev', 'GET', '/auth/me')).data.user.theme, null);
  const act = await db.read((c) => c.query("SELECT action FROM activity WHERE entity_type = 'settings'"));
  assert.ok(act.some((a) => a.action === 'Company theme set to forest'));
});

test('AttendIQ single sign-on: token format, roles, not configured, anonymous', async () => {
  const crypto = require('crypto');
  const secret = crypto.randomBytes(32).toString('hex');
  delete process.env.ATTENDIQ_URL; delete process.env.ATTENDIQ_SSO_SECRET;
  await login('dev', 'dev1@x.com');
  assert.equal((await call('dev', 'GET', '/auth/me')).data.user.attendiq, false);            // menu hidden
  assert.equal((await call('dev', 'POST', '/sso/attendiq')).status, 404);                     // not configured
  process.env.ATTENDIQ_URL = 'https://140.245.203.251:8087/';
  process.env.ATTENDIQ_SSO_SECRET = 'not-hex';
  assert.equal((await call('dev', 'POST', '/sso/attendiq')).status, 404);                     // bad secret = off
  process.env.ATTENDIQ_SSO_SECRET = secret;
  assert.equal((await call('dev', 'GET', '/auth/me')).data.user.attendiq, true);
  assert.equal((await call('anon', 'POST', '/sso/attendiq')).status, 401);                    // not signed in
  const r = await call('dev', 'POST', '/sso/attendiq');
  assert.equal(r.status, 200);
  assert.ok(r.data.url.startsWith('https://140.245.203.251:8087/sso#t=aiq1.'));
  const token = r.data.url.split('#t=')[1];
  const [pfx, b64, sig] = token.split('.');
  assert.equal(pfx, 'aiq1');
  const want = crypto.createHmac('sha256', Buffer.from(secret, 'hex')).update(`aiq1.${b64}`).digest('base64url');
  assert.equal(sig, want);                                                                     // signature verifies
  const p = JSON.parse(Buffer.from(b64, 'base64url').toString());
  const me = (await call('dev', 'GET', '/auth/me')).data.user;
  assert.equal(p.sub, me.id); assert.equal(p.email, 'dev1@x.com'); assert.equal(p.role, 'EMPLOYEE');
  assert.equal(p.exp - p.iat, 60); assert.equal(p.nonce.length, 24);
  await login('md', 'md@x.com');
  const pm = JSON.parse(Buffer.from((await call('md', 'POST', '/sso/attendiq')).data.url.split('#t=')[1].split('.')[1], 'base64url'));
  assert.equal(pm.role, 'MD');
  assert.equal((await call('dev', 'POST', '/sso/attendiq')).status, 200);
  const r2 = await call('dev', 'POST', '/sso/attendiq');
  assert.notEqual(r2.data.url, r.data.url);                                                    // new nonce each time
  delete process.env.ATTENDIQ_URL; delete process.env.ATTENDIQ_SSO_SECRET;
});

test('Sign in with Zoho: full OIDC flow and every refusal', async () => {
  const crypto = require('crypto');
  const jwt = require('jsonwebtoken');
  const express = require('express');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
  let next = {}; let signWith = privateKey; let lastVerifier = '';
  const fz = express(); fz.use(express.urlencoded({ extended: false }));
  fz.get('/oauth/v2/keys', (req, res) => res.json({ keys: [jwk] }));
  fz.post('/oauth/v2/token', (req, res) => {
    lastVerifier = req.body.code_verifier;
    if (req.body.client_id !== 'cid' || req.body.client_secret !== 'csecret') return res.status(400).json({ error: 'invalid_client' });
    const claims = { iss: zs, aud: 'cid', sub: '9001', email: 'dev1@x.com', email_verified: true, nonce: next.nonce, ...next.claims };
    res.json({ id_token: jwt.sign(claims, signWith, { algorithm: 'RS256', keyid: 'k1', expiresIn: 300 }) });
  });
  const fsrv = await new Promise((r) => { const s = fz.listen(0, '127.0.0.1', () => r(s)); });
  const zs = `http://127.0.0.1:${fsrv.address().port}`;

  assert.equal((await call('anon', 'GET', '/auth/options')).data.zoho, false);
  Object.assign(process.env, { NODE_ENV: 'test', ZOHO_CLIENT_ID: 'cid', ZOHO_CLIENT_SECRET: 'csecret', ZOHO_ACCOUNTS_URL: zs,
    ZOHO_TEST_SERVER: zs, ZOHO_REDIRECT_URI: 'http://app/api/auth/zoho/callback', ZOHO_ALLOWED_DOMAINS: 'x.com' });
  assert.equal((await call('anon', 'GET', '/auth/options')).data.zoho, true);

  // one browser round trip: start -> (Zoho) -> callback; returns where DeliverIQ sends the browser + its cookies
  async function flow({ claims = {}, state, server = zs, nonce } = {}) {
    const s = await fetch(`${base}/api/auth/zoho/start`, { redirect: 'manual' });
    assert.equal(s.status, 302);
    const loc = new URL(s.headers.get('location'));
    assert.equal(loc.origin + loc.pathname, `${zs}/oauth/v2/auth`);
    assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(loc.searchParams.get('scope'), 'openid email profile');
    const flowCookie = s.headers.getSetCookie().find((c) => c.startsWith('diq_zoho=')).split(';')[0];
    next = { nonce: nonce || loc.searchParams.get('nonce'), claims };
    const q = new URLSearchParams({ code: 'c1', state: state || loc.searchParams.get('state'), location: 'in', 'accounts-server': server });
    const cb = await fetch(`${base}/api/auth/zoho/callback?${q}`, { redirect: 'manual', headers: { Cookie: flowCookie } });
    const sess = (cb.headers.getSetCookie().find((c) => c.startsWith('diq_session=')) || '').split(';')[0];
    if (sess) assert.equal(crypto.createHash('sha256').update(lastVerifier).digest('base64url'), loc.searchParams.get('code_challenge'));
    return { to: cb.headers.get('location'), sess };
  }

  // happy path: verified company email of an active user -> signed in, Zoho id linked, audit written
  let r = await flow();
  assert.equal(r.to, '/'); assert.ok(r.sess);
  jars.zdev = r.sess;
  let me = (await call('zdev', 'GET', '/auth/me')).data.user;
  assert.equal(me.email, 'dev1@x.com'); assert.equal(me.signed_in_with, 'zoho'); assert.equal(me.zoho_linked, true);
  assert.equal((await call('zdev', 'GET', '/projects')).status, 200);
  const act = await db.read((c) => c.query("SELECT action FROM activity WHERE action = 'Signed in with Zoho'"));
  assert.ok(act.length >= 1);

  // refusals
  assert.equal((await flow({ claims: { email: 'nobody@x.com' } })).to, '/?zerr=notuser');
  assert.equal((await flow({ claims: { email: 'dev1@gmail.com' } })).to, '/?zerr=domain');
  assert.equal((await flow({ claims: { email_verified: false } })).to, '/?zerr=unverified');
  assert.equal((await flow({ claims: { sub: '7777' } })).to, '/?zerr=mismatch');               // linked to another Zoho id
  assert.equal((await flow({ state: 'forged-state-value-000' })).to, '/?zerr=expired');
  assert.equal((await flow({ server: 'https://evil.example.com' })).to, '/?zerr=zoho');        // untrusted accounts server
  assert.equal((await flow({ nonce: 'wrong' })).to, '/?zerr=zoho');
  assert.equal((await flow({ claims: { aud: 'someone-else' } })).to, '/?zerr=zoho');
  signWith = other;
  assert.equal((await flow()).to, '/?zerr=zoho');                                               // bad signature
  signWith = privateKey;
  const cbNoCookie = await fetch(`${base}/api/auth/zoho/callback?code=c&state=s`, { redirect: 'manual' });
  assert.equal(cbNoCookie.headers.get('location'), '/?zerr=expired');

  // inactive user refused; a user who must change password is not forced to when signed in with Zoho
  await db.tx((c) => c.exec("UPDATE users SET is_active = 0 WHERE email = 'dev2@x.com'"));
  assert.equal((await flow({ claims: { email: 'dev2@x.com', sub: '9002' } })).to, '/?zerr=inactive');
  await db.tx((c) => c.exec("UPDATE users SET is_active = 1, must_change_pw = 1 WHERE email = 'dev2@x.com'"));
  r = await flow({ claims: { email: 'dev2@x.com', sub: '9002' } });
  jars.zdev2 = r.sess;
  assert.equal((await call('zdev2', 'GET', '/auth/me')).data.user.must_change_pw, false);
  assert.equal((await call('zdev2', 'GET', '/projects')).status, 200);

  for (const k of ['NODE_ENV', 'ZOHO_CLIENT_ID', 'ZOHO_CLIENT_SECRET', 'ZOHO_ACCOUNTS_URL', 'ZOHO_TEST_SERVER', 'ZOHO_REDIRECT_URI', 'ZOHO_ALLOWED_DOMAINS']) delete process.env[k];
  assert.equal((await fetch(`${base}/api/auth/zoho/start`, { redirect: 'manual' })).status, 404);
  fsrv.close();
});

test('Oracle safety: reserved words used as bind names are renamed (ORA-01745)', () => {
  const q = db.prepOra("INSERT INTO activity (user_id, action, at_x) VALUES (:uid, :action, ':uid stays in text') WHERE a = :user AND b = :size", { uid: 5, action: 'x', user: 'u', size: 2 });
  assert.equal(q.sql, "INSERT INTO activity (user_id, action, at_x) VALUES (:b_uid, :action, ':uid stays in text') WHERE a = :b_user AND b = :b_size");
  assert.deepEqual(q.binds, { b_uid: 5, action: 'x', b_user: 'u', b_size: 2 });
  // every SQL bind name in the code base must be safe on Oracle (prepOra fixes them, this keeps the source clean too)
  const fs = require('fs'); const path = require('path');
  const files = ['src/util.js', 'src/auth.js', ...fs.readdirSync(path.join(__dirname, '../src/routes')).map((f) => `src/routes/${f}`)];
  const reserved = ['uid', 'user', 'date', 'level', 'size', 'desc', 'start', 'comment', 'file', 'mode', 'session', 'number', 'order', 'group', 'table', 'view', 'row', 'rows', 'option', 'access', 'resource', 'public', 'successful', 'share', 'lock', 'long', 'raw', 'set', 'to', 'in', 'is', 'of', 'on', 'or'];
  for (const f of files) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    for (const m of src.matchAll(/(?:VALUES|WHERE|SET|AND|OR|=|,|\()\s*[^'`]*?:([a-z_]+)\b/gi)) {
      assert.ok(!reserved.includes(m[1].toLowerCase()), `${f} uses Oracle reserved bind :${m[1]}`);
    }
  }
});

test('Bulk user upload from Excel: template, preview, import, rules', async () => {
  const ExcelJS = require('exceljs');
  await login('hr', 'hr@x.com');
  // template
  const tr = await fetch(`${base}/api/users/bulk/template`, { headers: { Cookie: jars.hr } });
  assert.equal(tr.status, 200);
  const tb = new ExcelJS.Workbook(); await tb.xlsx.load(Buffer.from(await tr.arrayBuffer()));
  assert.deepEqual(tb.worksheets.map((w) => w.name), ['Users', 'Example', 'Instructions', 'People & teams']);
  assert.equal(tb.getWorksheet('Users').getCell('A1').value, 'Name *');
  assert.deepEqual(tb.getWorksheet('Users').getCell('C2').dataValidation.formulae, ['"HR,PM,EMP"']);   // HR cannot create MD/AMD
  await login('dev', 'dev1@x.com');
  assert.equal((await fetch(`${base}/api/users/bulk/template`, { headers: { Cookie: jars.dev } })).status, 403);

  const team = await db.read((c) => c.one('SELECT code FROM teams FETCH FIRST 1 ROWS ONLY'));
  const hrMail = 'hr@x.com';
  async function xlsx(rows) {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Users');
    ws.addRow(['Name *', 'Email *', 'Role *', 'Password', 'Reporting manager email *', 'Employee code', 'Department', 'Designation', 'Phone', 'Date of joining', 'Teams (codes, comma separated)']);
    for (const r of rows) ws.addRow(r);
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
  const file = await xlsx([
    ['Lead One', { text: 'lead1@x.com', hyperlink: 'mailto:lead1@x.com' }, 'PM', 'Lead@2026a', hrMail, 'E1', 'Delivery', 'PM', 9876543210, new Date(Date.UTC(2026, 11, 15)), team.code],
    ['Member One', 'mem1@x.com', 'employee', '', 'lead1@x.com', 'E2', '', '', '', '2026-12-15', ''],   // manager = row above; blank password
    ['Member Two', 'mem2@x.com', 'EMP', '', 'mem1@x.com', '', '', '', '', '', ''],                    // chain of 2 inside file
    ['Bad Role', 'bad1@x.com', 'BOSS', '', hrMail, '', '', '', '', '', ''],
    ['No Mgr', 'nomgr@x.com', 'EMP', '', '', '', '', '', '', '', ''],
    ['Exec', 'exec@x.com', 'AMD', '', hrMail, '', '', '', '', '', ''],                               // HR cannot create AMD
    ['Weak', 'weak@x.com', 'EMP', 'abc', hrMail, '', '', '', '', '', ''],
    ['Ghost Mgr', 'ghost@x.com', 'EMP', '', 'nobody@x.com', '', '', '', '', '', ''],
    ['Under Bad', 'under@x.com', 'EMP', '', 'bad1@x.com', '', '', '', '', '', ''],                    // manager row has errors
    ['Dup', 'mem1@x.com', 'EMP', '', hrMail, '', '', '', '', '', ''],
    ['Already', 'dev1@x.com', 'EMP', '', hrMail, '', '', '', '', '', ''],                             // exists -> skipped
    ['Team?', 'team@x.com', 'EMP', '', hrMail, '', '', '', '', '', 'NOPE'],
    ['Cyc A', 'cyca@x.com', 'EMP', '', 'cycb@x.com', '', '', '', '', '', ''],
    ['Cyc B', 'cycb@x.com', 'EMP', '', 'cyca@x.com', '', '', '', '', '', ''],
  ]);
  const up = (path, body, jar = 'hr') => fetch(`${base}/api/users/bulk/${path}`, { method: 'POST', body, headers: { Cookie: jars[jar], 'X-DIQ': '1', 'Content-Type': 'application/octet-stream' } });
  const pv = await (await up('preview', file)).json();
  const st = {}; for (const r of pv.rows) if (!(r.email in st)) st[r.email] = r.status;   // first row per email
  assert.deepEqual(pv.summary, { total: 14, ok: 3, exists: 1, error: 10 });
  assert.equal(st['lead1@x.com'], 'ok'); assert.equal(st['mem1@x.com'], 'ok'); assert.equal(st['mem2@x.com'], 'ok');
  assert.equal(st['dev1@x.com'], 'exists');
  const errOf = (e) => pv.rows.find((r) => r.email === e).errors.join(' | ');
  assert.match(pv.rows.find((r) => r.row === 11).errors[0], /Same email as row 3/);
  assert.match(errOf('bad1@x.com'), /Role must be/); assert.match(errOf('nomgr@x.com'), /manager email is missing/);
  assert.match(errOf('exec@x.com'), /cannot create AMD/); assert.match(errOf('weak@x.com'), /at least 8/);
  assert.match(errOf('ghost@x.com'), /not in DeliverIQ or in this file/); assert.match(errOf('under@x.com'), /row 5 has errors/);
  assert.match(errOf('team@x.com'), /Unknown team/); assert.match(errOf('cyca@x.com'), /Circular/);
  assert.ok(pv.rows.every((r) => r.password === undefined));                       // passwords never sent back
  assert.equal(await db.read((c) => c.one("SELECT id FROM users WHERE email = 'lead1@x.com'")), null);   // preview saves nothing

  const im = await (await up('import', file)).json();
  assert.equal(im.summary.created, 3);
  assert.deepEqual(im.created.map((r) => r.email), ['lead1@x.com', 'mem1@x.com', 'mem2@x.com']);   // managers first
  assert.equal(im.created[0].temp_password, null); assert.ok(im.created[1].temp_password);
  const u = await db.read((c) => c.query("SELECT email, role_code, reporting_manager_id, must_change_pw, phone, date_of_joining, id FROM users WHERE email IN ('lead1@x.com','mem1@x.com','mem2@x.com') ORDER BY id"));
  assert.equal(u[0].role_code, 'PM'); assert.equal(u[1].role_code, 'EMP');
  assert.equal(u[1].reporting_manager_id, u[0].id); assert.equal(u[2].reporting_manager_id, u[1].id);
  assert.equal(String(u[0].phone), '9876543210'); assert.equal(u[0].date_of_joining, '2026-12-15'); assert.equal(Number(u[0].must_change_pw), 1);
  assert.equal((await db.read((c) => c.query('SELECT team_id FROM team_members WHERE user_id = :u', { u: u[0].id }))).length, 1);
  // they can sign in: own password, and the temporary one
  assert.equal((await call('anon', 'POST', '/auth/login', { email: 'lead1@x.com', password: 'Lead@2026a' })).status, 200);
  assert.equal((await call('anon', 'POST', '/auth/login', { email: 'mem1@x.com', password: im.created[1].temp_password })).status, 200);
  // same file again: all now exist, nothing new
  const again = await (await up('import', file)).json();
  assert.equal(again.summary.created, 0); assert.equal(again.summary.exists, 4);
  // not Excel / no rights
  assert.equal((await up('preview', Buffer.from('hello'))).status, 400);
  assert.equal((await up('preview', file, 'dev')).status, 403);
});

test('Sign in with face (AttendIQ pass): flow, browser binding, forgery, replay, expiry', async () => {
  const crypto = require('crypto');
  const secret = crypto.randomBytes(32).toString('hex');
  const pass = (p, key = secret, prefix = 'diqf1') => {
    const body = `${prefix}.` + Buffer.from(JSON.stringify(p)).toString('base64url');
    return body + '.' + crypto.createHmac('sha256', Buffer.from(key, 'hex')).update(body).digest('base64url');
  };
  const dev = await db.read((c) => c.one("SELECT id, email FROM users WHERE email = 'dev1@x.com'"));
  Object.assign(process.env, { ATTENDIQ_URL: 'https://140.245.203.251:8087', ATTENDIQ_SSO_SECRET: secret });
  assert.equal((await call('anon', 'GET', '/auth/options')).data.face, false);                // needs ATTENDIQ_FACE_LOGIN=1 too
  assert.equal((await fetch(`${base}/api/auth/face/start`, { redirect: 'manual' })).status, 404);
  process.env.ATTENDIQ_FACE_LOGIN = '1';
  assert.equal((await call('anon', 'GET', '/auth/options')).data.face, true);

  async function start() {
    const s = await fetch(`${base}/api/auth/face/start`, { redirect: 'manual' });
    assert.equal(s.status, 302);
    const loc = new URL(s.headers.get('location'));
    assert.equal(loc.origin + loc.pathname, 'https://140.245.203.251:8087/face-login');
    return { state: loc.searchParams.get('state'), cookie: s.headers.getSetCookie().find((c) => c.startsWith('diq_face=')).split(';')[0] };
  }
  const now = () => Math.floor(Date.now() / 1000);
  const good = (state, extra = {}) => ({ aud: 'deliveriq', sub: dev.id, email: dev.email, state, iat: now(), exp: now() + 60, nonce: crypto.randomBytes(12).toString('hex'), ...extra });
  const complete = (token, cookie) => fetch(`${base}/api/auth/face/complete`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-DIQ': '1', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify({ token }) });

  // happy path
  let f = await start();
  const tok = pass(good(f.state));
  let r = await complete(tok, f.cookie);
  assert.equal(r.status, 200);
  jars.fdev = r.headers.getSetCookie().find((c) => c.startsWith('diq_session=')).split(';')[0];
  const me = (await call('fdev', 'GET', '/auth/me')).data.user;
  assert.equal(me.email, 'dev1@x.com'); assert.equal(me.signed_in_with, 'face');
  assert.ok((await db.read((c) => c.query("SELECT id FROM activity WHERE action = 'Signed in with face (AttendIQ)'"))).length >= 1);

  const errOf = async (token, cookie) => { const x = await complete(token, cookie); return [x.status, (await x.json()).error]; };
  f = await start(); assert.deepEqual(await errOf(tok, f.cookie), [401, 'browser']);                   // another browser's pass
  f = await start(); const t2 = pass(good(f.state));
  assert.deepEqual(await errOf(t2, f.cookie), [200, undefined]);
  f = await start(); assert.deepEqual(await errOf(t2, f.cookie), [401, 'browser']);                    // replay (cookie is single-use)
  f = await start(); assert.deepEqual(await errOf(pass(good(f.state)), null), [401, 'browser']);        // no state cookie
  f = await start(); assert.deepEqual(await errOf(pass(good(f.state), crypto.randomBytes(32).toString('hex')), f.cookie), [401, 'bad']);   // forged
  f = await start(); assert.deepEqual(await errOf(pass(good(f.state), secret, 'aiq1'), f.cookie), [401, 'bad']);   // Attendance pass reused
  f = await start(); assert.deepEqual(await errOf(pass(good(f.state, { aud: 'attendiq' })), f.cookie), [401, 'expired']);
  f = await start(); assert.deepEqual(await errOf(pass(good(f.state, { iat: now() - 300, exp: now() - 200 })), f.cookie), [401, 'expired']);
  f = await start(); assert.deepEqual(await errOf(pass(good(f.state, { exp: now() + 3600 })), f.cookie), [401, 'expired']);   // too long-lived
  f = await start(); assert.deepEqual(await errOf(pass(good(f.state, { sub: 999999 })), f.cookie), [401, 'notuser']);
  f = await start(); assert.deepEqual(await errOf(pass(good(f.state, { email: 'someone@x.com' })), f.cookie), [401, 'bad']);
  await db.tx((c) => c.exec('UPDATE users SET is_active = 0 WHERE id = :id', { id: dev.id }));
  f = await start(); assert.deepEqual(await errOf(pass(good(f.state)), f.cookie), [401, 'inactive']);
  await db.tx((c) => c.exec('UPDATE users SET is_active = 1 WHERE id = :id', { id: dev.id }));
  for (const k of ['ATTENDIQ_URL', 'ATTENDIQ_SSO_SECRET', 'ATTENDIQ_FACE_LOGIN']) delete process.env[k];
});

test('Divisions, tasks, daily timesheet, reports, compliance and reminders', async () => {
  const W = require('../src/workdays');
  const J = require('../src/jobs');
  const ExcelJS = require('exceljs');
  await login('md', 'md@x.com'); await login('hr', 'hr@x.com'); await login('pm1', 'pm1@x.com'); await login('pm2', 'pm2@x.com'); await login('dev', 'dev1@x.com');
  const ids = await db.read(async (c) => ({
    dev: (await c.one("SELECT id FROM users WHERE email = 'dev1@x.com'")).id, pm1: (await c.one("SELECT id FROM users WHERE email = 'pm1@x.com'")).id,
    hr: (await c.one("SELECT id FROM users WHERE email = 'hr@x.com'")).id,
  }));

  // ---- divisions (MD / AMD only), project linked to a division of its own client only
  assert.equal((await call('hr', 'POST', '/clients/1/divisions', { name: 'Jewellery' })).status, 403);
  const jw = (await call('md', 'POST', '/clients/1/divisions', { name: 'Jewellery', code: 'JWL' })).data.id;
  const wt = (await call('md', 'POST', '/clients/1/divisions', { name: 'Watches' })).data.id;
  assert.equal((await call('md', 'POST', '/clients/1/divisions', { name: 'jewellery' })).status, 400);
  const tata = (await call('md', 'POST', '/clients', { code: 'TAT', name: 'Tata' })).data.id;
  const tdv = (await call('md', 'POST', `/clients/${tata}/divisions`, { name: 'Motors' })).data.id;
  assert.equal((await call('pm1', 'POST', '/projects', { name: 'Wrong Div', client_id: 1, workflow_id: 1, division_id: tdv })).status, 400);
  const pj = (await call('pm1', 'POST', '/projects', { name: 'Gold Rate App', client_id: 1, team_id: 1, workflow_id: 1, division_id: jw })).data;
  const pw = (await call('pm1', 'POST', '/projects', { name: 'Watch Service', client_id: 1, team_id: 1, workflow_id: 1, division_id: wt })).data;
  assert.equal((await call('pm1', 'GET', `/projects/${pj.id}`)).data.division_name, 'Jewellery');
  assert.deepEqual((await call('md', 'GET', `/projects?division=${jw}`)).data.map((p) => p.id), [pj.id]);
  assert.equal((await call('md', 'GET', '/clients/1/divisions')).data.length, 2);

  // ---- tasks: PM of the project (or MD/AMD) creates and assigns; assignee changes status
  assert.equal((await call('pm2', 'POST', `/projects/${pj.id}/tasks`, { title: 'x' })).status, 403);
  assert.equal((await call('dev', 'POST', `/projects/${pj.id}/tasks`, { title: 'x' })).status, 403);
  const t1 = (await call('pm1', 'POST', `/projects/${pj.id}/tasks`, { title: 'Rate API', assignee_id: ids.dev, due_date: '2026-12-31', est_hours: 16 })).data;
  const t2 = (await call('pm1', 'POST', `/projects/${pw.id}/tasks`, { title: 'Service form', assignee_id: ids.dev })).data;
  const t3 = (await call('pm1', 'POST', `/projects/${pj.id}/tasks`, { title: 'Someone else', assignee_id: ids.hr })).data;
  assert.match(t1.code, new RegExp(`^${pj.code}-T001$`));
  assert.ok((await call('dev', 'GET', '/notifications?all=1')).data.items.some((n) => n.message.includes('Rate API')));
  const mine = (await call('dev', 'GET', '/my/tasks')).data.mine.map((t) => t.code);
  assert.ok(mine.includes(t1.code) && mine.includes(t2.code) && !mine.includes(t3.code));
  assert.equal((await call('dev', 'POST', `/tasks/${t1.id}/status`, { status: 'IN_PROGRESS' })).status, 200);
  assert.equal((await call('dev', 'POST', `/tasks/${t1.id}/status`, { status: 'CANCELLED' })).status, 400);
  assert.equal((await call('pm2', 'POST', `/tasks/${t1.id}/status`, { status: 'ON_HOLD' })).status, 403);
  assert.equal((await call('dev', 'GET', `/projects/${pj.id}/tasks`)).status, 200);                // assignee can see the project's tasks
  assert.equal((await call('pm2', 'GET', `/projects/${pj.id}/tasks`)).status, 403);

  // ---- timesheet: today / yesterday / last working day only; own tasks; 0.25-16 h; replace per day
  const hol = new Set();
  const today = W.istToday();
  const ts = (await call('dev', 'GET', '/timesheet')).data;
  assert.equal(ts.date, today); assert.equal(ts.editable, true); assert.deepEqual(ts.editable_dates, W.editableDates(today, hol));
  assert.ok(ts.tasks.some((t) => t.id === t1.id) && ts.tasks.some((t) => t.id === t2.id));
  const put = (who, date, entries) => call(who, 'PUT', '/timesheet', { date, entries });
  assert.equal((await put('dev', today, [{ task_id: t1.id, hours: 2.5, note: 'API done' }, { task_id: t2.id, hours: 1 }])).data.total, 3.5);
  assert.equal((await put('dev', today, [{ task_id: t1.id, hours: 0.3 }])).status, 400);
  assert.equal((await put('dev', today, [{ task_id: t1.id, hours: 17 }])).status, 400);
  assert.equal((await put('dev', today, [{ task_id: t3.id, hours: 1 }])).status, 403);                 // not my task
  assert.equal((await put('dev', today, [{ task_id: t1.id, hours: 1 }, { task_id: t1.id, hours: 1 }])).status, 400);
  assert.equal((await put('dev', W.addDays(today, -10), [{ task_id: t1.id, hours: 1 }])).status, 400);  // too old
  assert.equal((await call('dev', 'GET', `/timesheet?date=${W.addDays(today, 1)}`)).status, 400);       // future
  const back = (await call('dev', 'GET', '/timesheet')).data;
  assert.equal(back.total, 3.5); assert.equal(back.entries.find((e) => e.task_id === t1.id).note, 'API done');
  assert.equal(back.days[0].hours, 3.5);

  // ---- reports: MD sees all, PM sees own projects, EMP sees own; filters by client / division / project
  const rep = (who, q = '') => call(who, 'GET', `/reports/hours?from=${W.addDays(today, -30)}&to=${today}${q}`);
  const all = (await rep('md')).data;
  assert.equal(all.total, 3.5);
  assert.equal(all.by_person.find((p) => p.user_id === ids.dev).hours, 3.5);
  assert.deepEqual(all.by_client.map((x) => [x.division_name, x.hours]).sort(), [['Jewellery', 2.5], ['Watches', 1]]);
  assert.equal((await rep('md', `&division_id=${wt}`)).data.total, 1);
  assert.equal((await rep('md', `&project_id=${pj.id}`)).data.total, 2.5);
  assert.equal((await rep('md', `&client_id=${tata}`)).data.total, 0);
  assert.equal((await rep('pm1')).data.total, 3.5);
  assert.equal((await rep('pm2')).data.total, 0);
  assert.equal((await rep('dev')).data.total, 3.5);
  assert.equal((await rep('hr')).data.total, 3.5);
  const x = await fetch(`${base}/api/reports/hours.xlsx?from=${W.addDays(today, -30)}&to=${today}`, { headers: { Cookie: jars.md } });
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await x.arrayBuffer()));
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['By person', 'By project', 'By client & division', 'By task', 'Detail', 'Timesheet compliance']);
  assert.equal(wb.getWorksheet('Detail').rowCount, 3);

  // ---- compliance + reminders: only Mon-Fri working days since joining; escalation once, to the manager
  await db.tx((c) => c.exec('UPDATE users SET created_at = :t WHERE id = :id', { t: new Date(Date.now() - 40 * 864e5), id: ids.dev }));
  const from = W.addDays(today, -14);
  const comp = (await call('pm1', 'GET', `/reports/compliance?from=${from}&to=${today}`)).data;
  const d = comp.rows.find((r) => r.user_id === ids.dev);
  const need = W.workingDaysBetween(from, W.addDays(today, -1), hol);
  assert.equal(d.working_days, need.length); assert.equal(d.missed_days, need.length); assert.equal(d.manager, 'Priya');
  const reportees = (await db.read((c) => c.query('SELECT id FROM users WHERE reporting_manager_id = :m', { m: ids.pm1 }))).map((r) => r.id);
  assert.ok(comp.rows.every((r) => r.user_id === ids.pm1 || reportees.includes(r.user_id)));          // PM: own reportees (and self)
  assert.ok(!comp.rows.some((r) => r.user_id === ids.hr));
  assert.equal((await call('dev', 'GET', `/reports/compliance?from=${from}&to=${today}`)).status, 403);
  const prev = W.prevWorkingDay(today, hol);
  assert.equal(await J.escalate(prev), 1);                                                            // only dev1 joined before that day
  assert.equal(await J.escalate(prev), 0);                                                            // never twice
  assert.ok((await call('pm1', 'GET', '/notifications?all=1')).data.items.some((n) => n.message.startsWith('Arun has not recorded any work')));
  assert.ok((await call('dev', 'GET', '/notifications?all=1')).data.items.some((n) => n.message.includes('your reporting manager has been told')));
  await J.remind(today);
  assert.equal(await J.remind(today), 0);
  assert.equal((await db.read((c) => c.one("SELECT COUNT(*) AS n FROM timesheet_alerts WHERE user_id = :u AND kind = 'REMIND'", { u: ids.dev }))).n, 0);   // dev1 filled today
});

test('Chat: direct messages, groups (MD/AMD/PM only), project groups follow the team, unread, privacy', async () => {
  const chat = require('../src/routes/chat');
  await login('md', 'md@x.com'); await login('hr', 'hr@x.com'); await login('pm1', 'pm1@x.com'); await login('pm2', 'pm2@x.com'); await login('dev', 'dev1@x.com');
  const id = async (e) => (await db.read((c) => c.one('SELECT id FROM users WHERE email = :e', { e }))).id;
  const [md, hr, pm1, pm2, dev] = [await id('md@x.com'), await id('hr@x.com'), await id('pm1@x.com'), await id('pm2@x.com'), await id('dev1@x.com')];

  // direct message: one room per pair, both directions
  const dm = (await call('dev', 'POST', '/chat/dm', { user_id: pm1 })).data.id;
  assert.equal((await call('pm1', 'POST', '/chat/dm', { user_id: dev })).data.id, dm);
  assert.equal((await call('dev', 'POST', '/chat/dm', { user_id: dev })).status, 400);
  assert.equal((await call('dev', 'POST', `/chat/rooms/${dm}/messages`, { body: '  Hi Priya, login page is done  ' })).data.body, 'Hi Priya, login page is done');
  assert.equal((await call('dev', 'POST', `/chat/rooms/${dm}/messages`, { body: '   ' })).status, 400);
  assert.equal((await call('pm1', 'GET', '/chat/unread')).data.unread, 1);
  let rooms = (await call('pm1', 'GET', '/chat/rooms')).data;
  const r = rooms.find((x) => x.id === dm);
  assert.equal(r.title, 'Arun'); assert.equal(r.unread, 1); assert.equal(r.last.text, 'Hi Priya, login page is done');
  const msgs = (await call('pm1', 'GET', `/chat/rooms/${dm}/messages`)).data;
  assert.equal(msgs.messages.length, 1); assert.equal(msgs.messages[0].user_name, 'Arun');
  assert.equal((await call('pm1', 'GET', '/chat/unread')).data.unread, 0);                          // reading clears it
  assert.equal((await call('hr', 'GET', `/chat/rooms/${dm}/messages`)).status, 403);                 // not a member
  assert.equal((await call('hr', 'POST', `/chat/rooms/${dm}/messages`, { body: 'x' })).status, 403);
  const reply = (await call('pm1', 'POST', `/chat/rooms/${dm}/messages`, { body: 'Great, thanks!' })).data;
  assert.equal((await call('dev', 'GET', `/chat/rooms/${dm}/messages?after=${msgs.messages[0].id}`)).data.messages.map((m) => m.body)[0], 'Great, thanks!');

  // groups: only MD / AMD / PM create; admin manages; others cannot
  assert.equal((await call('dev', 'POST', '/chat/groups', { name: 'Devs', member_ids: [pm1] })).status, 403);
  assert.equal((await call('hr', 'POST', '/chat/groups', { name: 'HR', member_ids: [dev] })).status, 403);
  assert.equal((await call('pm1', 'POST', '/chat/groups', { name: 'Empty', member_ids: [] })).status, 400);
  const g = (await call('pm1', 'POST', '/chat/groups', { name: 'APEX Tips', member_ids: [dev, hr] })).data.id;
  assert.ok((await call('dev', 'GET', '/notifications?all=1')).data.items.some((n) => n.message.includes('APEX Tips')));
  assert.equal((await call('dev', 'PUT', `/chat/rooms/${g}`, { add_ids: [pm2] })).status, 403);
  assert.equal((await call('pm1', 'PUT', `/chat/rooms/${g}`, { name: 'APEX Tips & Tricks', add_ids: [pm2], remove_ids: [hr] })).status, 200);
  const gi = (await call('pm2', 'GET', `/chat/rooms/${g}`)).data;
  assert.equal(gi.name, 'APEX Tips & Tricks'); assert.deepEqual(gi.members.map((m) => m.id).sort(), [pm1, pm2, dev].sort());
  assert.equal((await call('hr', 'GET', `/chat/rooms/${g}`)).status, 403);                           // removed
  assert.equal((await call('md', 'POST', '/chat/groups', { name: 'Leadership', member_ids: [pm1, pm2] })).status, 200);
  assert.equal((await call('pm1', 'POST', `/chat/rooms/${g}/leave`)).status, 200);                  // admin leaves -> next member becomes admin
  assert.equal((await db.read((c) => c.query("SELECT user_id FROM chat_members WHERE room_id = :r AND member_role = 'ADMIN'", { r: g }))).length, 1);
  assert.equal((await call('dev', 'POST', `/chat/rooms/${dm}/leave`)).status, 400);                 // cannot leave a DM

  // project group: PM + delivery team + task assignees, kept in step; cannot be edited by hand
  const proj = await db.read((c) => c.one("SELECT id, team_id, pm_id FROM projects WHERE name = 'Gold Rate App'"));
  await chat.syncAll(true);
  const pr = await db.read((c) => c.one("SELECT id FROM chat_rooms WHERE kind = 'PROJECT' AND project_id = :p", { p: proj.id }));
  const mem = async () => (await db.read((c) => c.query('SELECT user_id FROM chat_members WHERE room_id = :r', { r: pr.id }))).map((x) => x.user_id);
  const expect = new Set([proj.pm_id, dev, hr]);                                                     // dev + hr have tasks there (earlier test)
  for (const t of await db.read((c) => c.query('SELECT user_id FROM team_members WHERE team_id = :t', { t: proj.team_id }))) expect.add(t.user_id);
  assert.deepEqual((await mem()).sort(), [...expect].sort());
  assert.equal((await call('pm1', 'PUT', `/chat/rooms/${pr.id}`, { add_ids: [md] })).status, 403);
  await db.tx((c) => c.exec("UPDATE tasks SET status = 'CANCELLED' WHERE project_id = :p AND assignee_id = :u", { p: proj.id, u: hr }));
  await chat.syncAll(true);
  assert.ok(!(await mem()).includes(hr) || expect.has(hr) && (await db.read((c) => c.one('SELECT user_id FROM team_members WHERE team_id = :t AND user_id = :u', { t: proj.team_id, u: hr }))));
  assert.equal((await call('dev', 'POST', `/chat/rooms/${pr.id}/messages`, { body: 'Rate API is live on UAT' })).status, 200);

  // delete own message only; search finds only rooms you are in
  assert.equal((await call('dev', 'DELETE', `/chat/messages/${reply.id}`)).status, 403);
  assert.equal((await call('pm1', 'DELETE', `/chat/messages/${reply.id}`)).status, 200);
  assert.equal((await call('dev', 'GET', `/chat/rooms/${dm}/messages`)).data.messages.find((m) => m.id === reply.id).body, '');
  assert.equal((await call('dev', 'GET', '/chat/search?q=rate api')).data.length, 1);
  assert.equal((await call('md', 'GET', '/chat/search?q=rate api')).data.length, 0);
});

test('Oracle safety: tables without an id column never use RETURNING id (ORA-00904)', () => {
  for (const t of ['team_members', 'chat_members', 'leave_quota', 'app_settings', 'checklist_run_items']) assert.equal(db.hasIdColumn(t), false, t);
  for (const t of ['users', 'chat_rooms', 'chat_messages', 'tasks', 'timesheet_entries']) assert.equal(db.hasIdColumn(t), true, t);
});

test('Modules, staged tasks (route / team queue / pickup / release / complete / close), quick add, own tasks, comments, documents, All Tasks', async () => {
  await login('md', 'md@x.com'); await login('pm1', 'pm1@x.com'); await login('pm2', 'pm2@x.com'); await login('dev', 'dev1@x.com'); await login('hr', 'hr@x.com');
  const id = async (e) => (await db.read((c) => c.one('SELECT id FROM users WHERE email = :e', { e }))).id;
  const [dev, dev2, pm1] = [await id('dev1@x.com'), await id('dev2@x.com'), await id('pm1@x.com')];
  const pj = await db.read((c) => c.one("SELECT id, code, team_id FROM projects WHERE name = 'Gold Rate App'"));
  // a team with dev1 + dev2, and the project's stages
  await db.tx((c) => c.exec('UPDATE users SET must_change_pw = 0 WHERE id = :u', { u: dev2 }));
  await login('dev2', 'dev2@x.com');
  const team = (await call('md', 'POST', '/teams', { name: 'Queue Team', code: 'QTM', team_type: 'Development', member_ids: [dev, dev2] })).data.id;
  const wf = await db.tx(async (c) => {
    const w = await c.insert('workflows', { name: 'Build & Test', is_active: 1, created_at: new Date() });
    for (const [i, n] of [[1, 'Build'], [2, 'Test']]) await c.insert('workflow_stages', { workflow_id: w, seq: i, name: n, require_doc: i === 2 ? 1 : 0 });
    return w;
  });

  // modules (PM / MD only), codes M01, M02
  assert.equal((await call('dev', 'POST', `/projects/${pj.id}/modules`, { name: 'x' })).status, 403);
  const m1 = (await call('pm1', 'POST', `/projects/${pj.id}/modules`, { name: 'Rate Engine', kind: 'Implementation' })).data.id;
  const m2 = (await call('pm1', 'POST', `/projects/${pj.id}/modules`, { name: 'Admin Screens' })).data.id;
  assert.deepEqual((await call('pm1', 'GET', `/projects/${pj.id}/modules`)).data.modules.map((m) => m.code), ['M01', 'M02']);
  assert.equal((await call('pm1', 'PUT', `/modules/${m2}`, { name: 'Admin Screens', status: 'ON_HOLD' })).status, 200);

  // staged task in a module, routed to the team queue
  const st = (await call('pm1', 'POST', `/projects/${pj.id}/tasks`, { title: 'Rate calculation', module_id: m1, flow: `wf:${wf}`, assign_type: 'team', team_id: team })).data;
  let t = (await call('pm1', 'GET', `/tasks/${st.id}`)).data;
  assert.equal(t.task.status, 'AWAITING_PICKUP'); assert.equal(t.task.stage_name, 'Build'); assert.equal(t.task.module_code, 'M01'); assert.equal(t.stages.length, 2);
  assert.ok((await call('dev', 'GET', '/my/tasks')).data.queue.some((x) => x.id === st.id));
  assert.equal((await call('hr', 'POST', `/tasks/${st.id}/pickup`)).status, 403);                  // not in the team
  assert.equal((await call('dev', 'POST', `/tasks/${st.id}/pickup`)).status, 200);
  assert.equal((await call('dev2', 'POST', `/tasks/${st.id}/pickup`)).status, 400);                // already taken (by dev1)
  assert.equal((await call('dev', 'POST', `/tasks/${st.id}/release`, { note: 'busy' })).status, 200);
  await login('dev2', 'dev2@x.com');
  assert.equal((await call('dev2', 'POST', `/tasks/${st.id}/pickup`)).status, 200);
  assert.equal((await call('dev2', 'POST', `/tasks/${st.id}/complete`, { note: '', hours: 2 })).status, 400);
  assert.equal((await call('dev2', 'POST', `/tasks/${st.id}/complete`, { note: 'Built', hours: 2.5 })).status, 200);
  t = (await call('pm1', 'GET', `/tasks/${st.id}`)).data;
  assert.equal(t.task.status, 'PENDING_PM'); assert.equal(t.can.close, false);                       // stage 2 still to do
  const ts = await db.read((c) => c.one('SELECT hours FROM timesheet_entries WHERE task_id = :t AND user_id = :u', { t: st.id, u: dev2 }));
  assert.equal(Number(ts.hours), 2.5);                                                                 // stage hours went into the timesheet
  // stage 2 (Test) requires a document
  assert.equal((await call('pm1', 'POST', `/tasks/${st.id}/route`, { seq: 2, assign_type: 'user', user_id: dev })).status, 200);
  assert.match((await call('dev', 'POST', `/tasks/${st.id}/complete`, { note: 'Tested', hours: 1 })).data.error, /supporting document/);
  const up = await fetch(`${base}/api/tasks/${st.id}/documents`, { method: 'POST', body: Buffer.from('test evidence'),
    headers: { Cookie: jars.dev, 'X-DIQ': '1', 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent('Test report.pdf') } });
  assert.equal(up.status, 200);
  assert.equal((await fetch(`${base}/api/tasks/${st.id}/documents`, { method: 'POST', body: Buffer.from('x'),
    headers: { Cookie: jars.dev, 'X-DIQ': '1', 'X-Filename': 'run.exe' } })).status, 400);
  assert.equal((await call('dev', 'POST', `/tasks/${st.id}/complete`, { note: 'Tested', hours: 1 })).status, 200);
  assert.equal((await call('pm1', 'POST', `/tasks/${st.id}/close`)).status, 200);
  t = (await call('pm1', 'GET', `/tasks/${st.id}`)).data;
  assert.equal(t.task.status, 'COMPLETED'); assert.equal(t.runs.filter((r) => r.outcome === 'COMPLETED').length, 2);
  const doc = t.documents[0];
  const dl = await fetch(`${base}/api/documents/${doc.id}`, { headers: { Cookie: jars.pm1 } });
  assert.equal(dl.status, 200); assert.equal(await dl.text(), 'test evidence');
  assert.equal((await fetch(`${base}/api/documents/${doc.id}`, { headers: { Cookie: jars.pm2 } })).status, 403);

  // comments notify the PM / assignee; hold / resume / cancel by the PM
  assert.equal((await call('dev', 'POST', `/tasks/${st.id}/comments`, { body: 'All green on UAT' })).status, 200);
  assert.equal((await call('pm1', 'GET', `/tasks/${st.id}`)).data.comments[0].body, 'All green on UAT');
  const q = (await call('pm1', 'POST', `/projects/${pj.id}/tasks/quick`, { lines: '- Logo\n- Footer\n\n3. Favicon', module_id: m2, assignee_id: dev, due_date: '2026-12-30' })).data;
  assert.equal(q.created, 3);
  const qt = (await call('pm1', 'GET', `/projects/${pj.id}/tasks`)).data.tasks.filter((x) => q.codes.includes(x.code));
  assert.deepEqual(qt.map((x) => x.title).sort(), ['Favicon', 'Footer', 'Logo']); assert.ok(qt.every((x) => x.module_id === m2 && x.assignee_id === dev && x.stage_count === 0));
  assert.equal((await call('pm1', 'POST', `/tasks/${qt[0].id}/hold`, { action: 'hold' })).status, 200);
  assert.equal((await call('pm1', 'POST', `/tasks/${qt[0].id}/hold`, { action: 'resume' })).status, 200);
  assert.equal((await call('dev', 'POST', `/tasks/${qt[0].id}/hold`, { action: 'cancel' })).status, 403);
  assert.equal((await call('pm1', 'POST', `/tasks/${qt[0].id}/hold`, { action: 'cancel' })).status, 200);

  // own tasks from the timesheet: only projects you work on; PM notified; then fill hours
  const mine = (await call('dev', 'GET', '/my/projects')).data;
  assert.ok(mine.some((p) => p.id === pj.id && p.modules.some((m) => m.id === m1)));
  const other = (await call('md', 'POST', '/projects', { name: 'Secret Proj', client_id: 1, workflow_id: 1 })).data.id;
  assert.equal((await call('dev', 'POST', '/my/tasks', { project_id: other, title: 'x' })).status, 403);
  const own = (await call('dev', 'POST', '/my/tasks', { project_id: pj.id, module_id: m1, title: 'Fixed rounding bug found in UAT' })).data;
  const ownT = (await call('dev', 'GET', `/tasks/${own.id}`)).data.task;
  assert.equal(ownT.self_added, true); assert.equal(ownT.assignee_id, dev); assert.equal(ownT.status, 'IN_PROGRESS');
  assert.ok((await call('pm1', 'GET', '/notifications?all=1')).data.items.some((n) => n.message.includes('added their own task')));
  assert.equal((await call('dev', 'PUT', '/timesheet', { date: require('../src/workdays').istToday(), entries: [{ task_id: own.id, hours: 1.5, note: 'rounding' }] })).status, 200);

  // All Tasks list: filters + scope
  const all = (await call('md', 'GET', `/tasks?project_id=${pj.id}&module_id=${m2}`)).data;
  assert.equal(all.length, 3);
  assert.equal((await call('md', 'GET', '/tasks?self=1')).data.length, 1);
  assert.ok((await call('md', 'GET', '/tasks?q=rounding')).data.length === 1);
  assert.ok((await call('pm2', 'GET', `/tasks?project_id=${pj.id}`)).data.length === 0);            // not their project
  assert.equal((await call('dev', 'POST', `/tasks/${st.id}/status`, { status: 'COMPLETED' })).status, 400);  // staged: no direct status
});

test('Leave & WFH: types, apply, overlap, approvals, balances, quota, calendar, holidays, leave-aware reminders and assignment', async () => {
  for (const [w, e] of [['md', 'md@x.com'], ['hr', 'hr@x.com'], ['pm1', 'pm1@x.com'], ['pm2', 'pm2@x.com'], ['dev', 'dev1@x.com']]) await login(w, e);
  const W = require('../src/workdays'); const J = require('../src/jobs');
  const dev = (await db.read((c) => c.one("SELECT id FROM users WHERE email = 'dev1@x.com'"))).id;
  // setup (HR only)
  assert.equal((await call('dev', 'GET', '/leave/setup')).status, 403);
  const cl = (await call('hr', 'POST', '/leave/types', { code: 'cl-1', name: 'Casual Leave', kind: 'LEAVE', annual_quota: 2, paid: true, allow_half: true, color: 'blue' })).data.id;
  const wfh = (await call('hr', 'POST', '/leave/types', { code: 'WFH', name: 'Work From Home', kind: 'WFH', annual_quota: '', allow_half: false })).data.id;
  assert.equal((await call('hr', 'POST', '/leave/types', { code: 'CL1', name: 'Dup' })).status, 400);
  assert.equal((await call('hr', 'PUT', '/leave/settings', { leave_year_start: 1, weekly_off: [5, 6] })).status, 200);
  assert.equal((await call('hr', 'POST', '/holidays', { hdate: '2030-03-06', name: 'Test Holiday' })).status, 200);

  // apply: Mon 4 - Fri 8 Mar 2030 minus the Wednesday holiday = 4 days
  const r1 = await call('dev', 'POST', '/leave', { leave_type_id: cl, date_from: '2030-03-04', date_to: '2030-03-08', reason: 'Family function' });
  assert.equal(r1.status, 200); assert.equal(r1.data.days, 4); assert.equal(r1.data.over, true); assert.equal(r1.data.approver, 'Priya');
  assert.equal((await call('dev', 'POST', '/leave', { leave_type_id: wfh, date_from: '2030-03-08', date_to: '2030-03-08', reason: 'x' })).status, 400);   // overlap
  assert.match((await call('dev', 'POST', '/leave', { leave_type_id: cl, date_from: '2030-03-09', date_to: '2030-03-10', reason: 'x' })).data.error, /weekly offs/);
  assert.equal((await call('dev', 'POST', '/leave', { leave_type_id: wfh, date_from: '2030-03-11', date_to: '2030-03-11', half_day: 'FIRST', reason: 'x' })).status, 400);  // WFH: no half
  assert.equal((await call('dev', 'POST', '/leave', { leave_type_id: cl, date_from: '2030-03-12', date_to: '2030-03-12', half_day: 'FIRST', reason: 'Bank' })).data.days, 0.5);
  assert.ok((await call('pm1', 'GET', '/notifications?all=1')).data.items.some((n) => n.message.includes('requested Casual Leave')));

  // approvals: only the reporting manager (or HR / MD / AMD); balances shown
  assert.equal((await call('pm2', 'GET', '/leave/approvals')).status, 403);
  const ap = (await call('pm1', 'GET', '/leave/approvals')).data;
  assert.equal(ap.pending.length, 2); assert.equal(ap.pending[0].balance.quota, 2);
  assert.equal((await call('pm2', 'POST', `/leave/${r1.data.id}/decide`, { action: 'approve' })).status, 403);
  assert.equal((await call('dev', 'POST', `/leave/${r1.data.id}/decide`, { action: 'approve' })).status, 403);
  assert.match((await call('pm1', 'POST', `/leave/${r1.data.id}/decide`, { action: 'reject' })).data.error, /reason/);
  assert.equal((await call('pm1', 'POST', `/leave/${r1.data.id}/decide`, { action: 'approve' })).status, 200);
  assert.equal((await call('pm1', 'POST', `/leave/${r1.data.id}/decide`, { action: 'approve' })).status, 400);
  let my = (await call('dev', 'GET', '/leave?year=2030')).data;
  let b = my.balances.find((x) => x.code === 'CL1');
  assert.equal(b.taken, 4); assert.equal(b.pending, 0.5); assert.equal(b.balance, -2); assert.equal(b.excess, 2);
  assert.ok((await call('dev', 'GET', '/notifications?all=1')).data.items.some((n) => n.message.includes('was approved by Priya')));
  // employee cancels approved leave that has not started; quota override by HR
  assert.equal((await call('dev', 'POST', `/leave/${r1.data.id}/cancel`)).status, 200);
  assert.equal((await call('hr', 'PUT', '/leave/quota', { user_id: dev, year: 2030, leave_type_id: cl, quota: 10 })).status, 200);
  b = (await call('dev', 'GET', '/leave?year=2030')).data.balances.find((x) => x.code === 'CL1');
  assert.equal(b.quota, 10); assert.equal(b.custom, true); assert.equal(b.taken, 0);
  const rep = (await call('hr', 'GET', '/leave/report?year=2030')).data;
  assert.ok(rep.rows.find((r) => r.id === dev).balances.some((x) => x.code === 'CL1' && x.quota === 10));
  assert.equal((await call('pm1', 'GET', '/leave/report')).status, 403);

  // leave covering today: no timesheet reminder, no new assignments, reason hidden from others in the calendar
  const today = W.istToday();
  const now = await call('dev', 'POST', '/leave', { leave_type_id: cl, date_from: W.addDays(today, -6), date_to: today, reason: 'Fever' });
  assert.equal(now.status, 200);
  assert.equal((await call('hr', 'POST', `/leave/${now.data.id}/decide`, { action: 'approve' })).status, 200);
  const due = await db.read((c) => J.due(c, today));
  assert.ok(!due.some((u) => u.id === dev));
  const pj = await db.read((c) => c.one("SELECT id FROM projects WHERE name = 'Gold Rate App'"));
  assert.match((await call('pm1', 'POST', `/projects/${pj.id}/tasks`, { title: 'While away', assign_type: 'user', user_id: dev })).data.error, /is on Casual Leave/);
  const cal = (await call('pm2', 'GET', `/leave/calendar?m=${today.slice(0, 7)}`)).data;
  const mine = cal.rows.find((r) => r.id === now.data.id);
  assert.ok(mine); assert.equal(mine.reason, null);
  assert.equal((await call('pm1', 'GET', `/leave/calendar?m=${today.slice(0, 7)}`)).data.rows.find((r) => r.id === now.data.id).reason, 'Fever');
  assert.ok(cal.away_today.some((x) => x.user_name === 'Arun'));
  const ts = (await call('dev', 'GET', '/timesheet')).data;
  assert.equal(ts.days[0].leave.code, 'CL1'); assert.equal(ts.days[0].working, false);
  // HR revokes it -> assignment allowed again
  assert.equal((await call('hr', 'POST', `/leave/${now.data.id}/decide`, { action: 'revoke', note: 'Came back' })).status, 200);
  assert.equal((await call('pm1', 'POST', `/projects/${pj.id}/tasks`, { title: 'Back again', assign_type: 'user', user_id: dev })).status, 200);
  // holidays
  const hs = (await call('hr', 'GET', '/leave/setup?year=2030')).data.holidays;
  assert.equal((await call('dev', 'DELETE', `/holidays/${hs[0].id}`)).status, 403);
  assert.equal((await call('hr', 'DELETE', `/holidays/${hs[0].id}`)).status, 200);
});

test('Checklists: create, team take / release, required items, complete, history + compliance; periods', async () => {
  for (const [w, e] of [['md', 'md@x.com'], ['hr', 'hr@x.com'], ['pm1', 'pm1@x.com'], ['pm2', 'pm2@x.com'], ['dev', 'dev1@x.com'], ['dev2', 'dev2@x.com']]) await login(w, e);
  const CL = require('../src/routes/checklists');
  assert.deepEqual(CL.periodOf('WEEKLY', '2026-12-16'), { key: '2026-W51', start: '2026-12-14' });
  assert.deepEqual(CL.periodOf('MONTHLY', '2026-12-16'), { key: '2026-12', start: '2026-12-01' });
  assert.equal(CL.isoWeek('2027-01-01'), '2026-W53');
  const team = (await db.read((c) => c.one("SELECT id FROM teams WHERE name = 'Queue Team'"))).id;
  assert.equal((await call('dev', 'POST', '/checklists', { name: 'x', items: [{ item_text: 'a' }], team_id: team })).status, 403);
  assert.match((await call('pm1', 'POST', '/checklists', { name: 'DB backup check', items: [], team_id: team })).data.error, /at least one item/);
  const id = (await call('pm1', 'POST', '/checklists', { name: 'DB backup check', frequency: 'DAILY', team_id: team, due_time: '23:59',
    items: [{ item_text: 'RMAN log has no errors' }, { item_text: 'Archive space below 80%' }, { item_text: 'Screenshot attached', required: false }] })).data.id;
  assert.ok((await call('dev2', 'GET', '/my/checklists')).data.some((x) => x.id === id));
  let r = (await call('dev', 'GET', `/checklists/${id}/run`)).data;
  assert.equal(r.can_edit, true); assert.equal(r.items.length, 3);
  assert.equal((await call('dev', 'POST', `/checklists/${id}/run`, { action: 'start', period: r.period.key })).status, 200);
  assert.match((await call('dev2', 'POST', `/checklists/${id}/run`, { action: 'save', period: r.period.key })).data.error, /already taken/);
  assert.ok(!(await call('dev2', 'GET', '/my/checklists')).data.some((x) => x.id === id));            // a teammate has it
  assert.equal((await call('dev', 'POST', `/checklists/${id}/run`, { action: 'release', period: r.period.key })).status, 200);
  const items = r.items.map((i) => ({ item_id: i.id, checked: i.required ? 1 : 0 }));
  assert.match((await call('dev2', 'POST', `/checklists/${id}/run`, { action: 'complete', period: r.period.key, items: [{ item_id: r.items[0].id, checked: 1 }] })).data.error, /1 required item is not ticked/);
  const done = await call('dev2', 'POST', `/checklists/${id}/run`, { action: 'complete', period: r.period.key, items, minutes: 7, note: 'All fine' });
  assert.equal(done.status, 200); assert.equal(done.data.minutes, 7);
  assert.equal((await call('dev2', 'POST', `/checklists/${id}/run`, { action: 'save', period: r.period.key, items })).status, 400);   // already done
  const v = (await call('pm1', 'GET', `/checklists/${id}`)).data;
  assert.equal(v.history[0].state, 'DONE'); assert.equal(v.avg_minutes, 7); assert.equal(v.history[0].run.done_by_name, 'Divya');
  assert.ok((await call('pm1', 'GET', '/notifications?all=1')).data.items.some((n) => n.message.includes('completed DB backup check')));
  // edit: drop an item (kept for history), reopen by the manager
  assert.equal((await call('pm1', 'PUT', `/checklists/${id}`, { name: 'DB backup check', frequency: 'DAILY', team_id: team, items: [{ id: r.items[0].id, item_text: 'RMAN log OK' }] })).status, 200);
  assert.equal((await call('pm1', 'GET', `/checklists/${id}`)).data.items.length, 1);
  assert.equal((await call('pm1', 'GET', `/checklists/${id}/run`)).data.items.length, 3);                // the done run still shows all three
  assert.equal((await call('dev', 'POST', `/checklists/${id}/run`, { action: 'reopen', period: r.period.key })).status, 403);
  assert.equal((await call('pm1', 'POST', `/checklists/${id}/run`, { action: 'reopen', period: r.period.key })).status, 200);
  assert.equal((await call('pm2', 'GET', `/checklists/${id}`)).status, 403);
  const list = (await call('hr', 'GET', '/checklists?freq=DAILY')).data;
  assert.ok(list.rows.some((x) => x.id === id && x.current.state === 'IN_PROGRESS'));
});

test('Support roster: shifts, assign (leave check), on duty now, grid, end', async () => {
  for (const [w, e] of [['md', 'md@x.com'], ['pm1', 'pm1@x.com'], ['pm2', 'pm2@x.com'], ['dev', 'dev1@x.com']]) await login(w, e);
  const S = require('../src/routes/support');
  assert.deepEqual(S.shiftActive({ start_time: '20:00', end_time: '08:00' }, '02:00'), { active: true, offset: -1 });
  assert.deepEqual(S.shiftActive({ start_time: '08:00', end_time: '20:00' }, '21:00'), { active: false, offset: 0 });
  const team = (await db.read((c) => c.one("SELECT id FROM teams WHERE name = 'Queue Team'"))).id;
  const ids = await db.read((c) => c.query("SELECT id, email FROM users WHERE email IN ('dev1@x.com','dev2@x.com')"));
  const dev = ids.find((x) => x.email === 'dev1@x.com').id; const dev2 = ids.find((x) => x.email === 'dev2@x.com').id;
  assert.equal((await call('dev', 'POST', '/support/shifts', { team_id: team, action: 'defaults' })).status, 403);
  assert.equal((await call('md', 'POST', '/support/shifts', { team_id: team, action: 'defaults' })).status, 200);
  assert.equal((await call('md', 'POST', '/support/shifts', { team_id: team, action: 'defaults' })).status, 400);
  assert.equal((await call('md', 'POST', '/support/shifts', { team_id: team, name: 'Bad', start_time: '9:00', end_time: '10:00' })).status, 400);
  let s = (await call('md', 'GET', '/support')).data;
  const shifts = s.shifts.filter((x) => x.team_id === team);
  assert.equal(shifts.length, 2);
  // a 24-hour cover: Morning + Night for dev2, backup dev1, from today
  for (const sh of shifts) assert.equal((await call('md', 'POST', '/support/roster', { team_id: team, shift_id: sh.id, user_id: dev2, backup_id: dev })).status, 200);
  assert.equal((await call('md', 'POST', '/support/roster', { team_id: team, shift_id: shifts[0].id, user_id: dev, backup_id: dev })).status, 400);
  s = (await call('dev', 'GET', '/support')).data;
  assert.ok(s.on_duty.some((x) => x.user_name === 'Divya' && x.backup_name === 'Arun'));
  assert.equal(s.grid.find((g) => g.team_id === team).shifts[0].days[0][0].user_name, 'Divya');
  assert.deepEqual(s.manage_team_ids, []); assert.equal(s.people.length, 0);
  assert.ok((await call('dev', 'GET', '/notifications?all=1')).data.items.some((n) => n.message.includes('You are the backup for Divya')));
  // a newer client-specific entry is shown next to the general one
  const cl = (await db.read((c) => c.one('SELECT id FROM clients FETCH FIRST 1 ROWS ONLY'))).id;
  await call('md', 'POST', '/support/roster', { team_id: team, shift_id: shifts[0].id, user_id: dev, client_id: cl });
  s = (await call('md', 'GET', '/support')).data;
  assert.equal(s.grid.find((g) => g.team_id === team).shifts[0].days[0].length, 2);
  // end future / current entries
  for (const e of s.entries.filter((x) => x.team_id === team)) assert.equal((await call('md', 'POST', `/support/roster/${e.id}/end`)).status, 200);
  s = (await call('md', 'GET', '/support')).data;
  assert.equal(s.entries.filter((x) => x.team_id === team).length, 0);
  assert.equal((await call('pm2', 'POST', '/support/shifts', { team_id: team, action: 'delete', shift_id: shifts[1].id })).status, 200);   // team has no manager -> any PM
});

test('Follow-up sheets: CSV preview + import (types, people, dates), grid edit, bulk, schema, my follow-ups, export; workload', async () => {
  for (const [w, e] of [['md', 'md@x.com'], ['hr', 'hr@x.com'], ['pm1', 'pm1@x.com'], ['pm2', 'pm2@x.com'], ['dev', 'dev1@x.com']]) await login(w, e);
  const S = require('../src/routes/sheets');
  assert.equal(S.parseDate('05/03/2027'), '2027-03-05'); assert.equal(S.parseDate('5-Mar-27'), '2027-03-05'); assert.equal(S.parseDate('later'), null);
  assert.equal(S.guessType('Owner', ['Arun']), 'person'); assert.equal(S.guessType('ETA', ['01/02/2027', '03/02/2027']), 'date');
  assert.deepEqual(S.parseCsv('a;b\n"x;1";2\n'), [['a', 'b'], ['x;1', '2']]);
  const pj = await db.read((c) => c.one("SELECT id FROM projects WHERE name = 'Gold Rate App'"));
  const csv = 'UAT tracker,,,\nItem,Owner,Status,Due date,Remarks\nLogin screen,Arun,Open,05/01/2027,\nRate API,Unknown Person,In Progress,10-Jan-2027,waiting for client\nReports,arun,Done,,\n';
  const up = (path, who, q = '') => fetch(`${base}/api${path}${q}`, { method: 'POST', body: Buffer.from(csv), headers: { Cookie: jars[who], 'X-DIQ': '1', 'X-Filename': 'uat.csv' } }).then(async (r) => ({ status: r.status, data: await r.json() }));
  assert.equal((await up(`/projects/${pj.id}/sheets/preview`, 'pm2')).status, 403);
  const pv = await up(`/projects/${pj.id}/sheets/preview`, 'pm1');
  assert.equal(pv.status, 200);
  const b = pv.data.books[0];
  assert.equal(b.header_row, 1); assert.deepEqual(b.guesses, ['text', 'person', 'status', 'date', 'longtext']); assert.deepEqual(b.unmatched, ['Unknown Person']);
  const cfg = { ws: 0, header: 1, name: 'UAT tracker', columns: b.headers.map((label, index) => ({ index, label, type: b.guesses[index] })) };
  const im = await up(`/projects/${pj.id}/sheets/import`, 'pm1', `?cfg=${encodeURIComponent(JSON.stringify(cfg))}`);
  assert.equal(im.status, 200); assert.equal(im.data.rows, 3);
  const sid = im.data.id;
  let v = (await call('pm1', 'GET', `/sheets/${sid}`)).data;
  const dev = (await db.read((c) => c.one("SELECT id FROM users WHERE email = 'dev1@x.com'"))).id;
  assert.equal(v.rows[0].data.c2, `u:${dev}`); assert.equal(v.rows[0].data.c4, '2027-01-05'); assert.equal(v.rows[1].data.c2, 'Unknown Person');
  assert.equal(v.rows[0].assignee_id, dev); assert.equal(v.can_edit, true); assert.ok(v.sheet.name === 'UAT tracker');
  // assignee: sees only own rows, updates status (note appended to Remarks), PM notified; cannot edit cells
  const mine = (await call('dev', 'GET', '/my/followups')).data;
  assert.equal(mine.length, 1); assert.equal(mine[0].title, 'Login screen'); assert.equal(mine[0].due, '2027-01-05');      // "Done" row excluded
  assert.equal((await call('dev', 'GET', `/sheets/${sid}`)).data.rows.length, 2);
  assert.equal((await call('dev', 'POST', `/sheetrows/${mine[0].id}/status`, { status: 'Done', note: 'Signed off' })).status, 200);
  assert.equal((await call('dev', 'PUT', `/sheets/${sid}/rows/${mine[0].id}`, { values: { c1: 'x' } })).status, 403);
  v = (await call('pm1', 'GET', `/sheets/${sid}`)).data;
  assert.equal(v.rows[0].status, 'Done'); assert.match(v.rows[0].data.c5, /Arun: Signed off/);
  assert.ok((await call('pm1', 'GET', '/notifications?all=1')).data.items.some((n) => n.message.includes('to Done in UAT tracker')));
  // PM edits: assign a row (notifies), add row after the first, move, bulk status, rows -> tasks
  assert.equal((await call('pm1', 'PUT', `/sheets/${sid}/rows/${v.rows[1].id}`, { values: { c2: `u:${dev}`, c3: 'In Progress' } })).data.row.assignee_id, dev);
  assert.ok((await call('dev', 'GET', '/notifications?all=1')).data.items.some((n) => n.message.includes('assigned you a follow-up item in UAT tracker: Rate API')));
  const add = (await call('pm1', 'POST', `/sheets/${sid}/rows`, { after: v.rows[0].id })).data;
  assert.equal(add.rows[1].id, add.id); assert.equal(add.rows.length, 4);
  assert.equal((await call('pm1', 'POST', `/sheets/${sid}/move`, { id: add.id, dir: 'up' })).data.rows[0].id, add.id);
  await call('pm1', 'PUT', `/sheets/${sid}/rows/${add.id}`, { values: { c1: 'Performance test', c4: '2027-01-20' } });
  assert.match((await call('pm1', 'POST', `/sheets/${sid}/bulk`, { ids: [add.id], action: 'task' })).data.error, /set the owner/);   // every task must be assigned
  await call('pm1', 'PUT', `/sheets/${sid}/rows/${add.id}`, { values: { c2: `u:${dev}` } });
  const bk = (await call('pm1', 'POST', `/sheets/${sid}/bulk`, { ids: [add.id, v.rows[1].id], action: 'task' })).data;
  assert.equal(bk.created, 2);
  const tk = await db.read((c) => c.query("SELECT title, assignee_id, due_date FROM tasks WHERE title IN ('Performance test', 'Rate API') AND description LIKE '%follow-up sheet%' ORDER BY title"));
  assert.deepEqual(tk.map((t) => [t.title, t.assignee_id, t.due_date]), [['Performance test', dev, '2027-01-20'], ['Rate API', dev, '2027-01-10']]);
  assert.equal((await call('pm1', 'POST', `/sheets/${sid}/bulk`, { ids: [add.id], action: 'task' })).data.created, 0);     // only once
  assert.equal((await call('pm1', 'POST', `/sheets/${sid}/bulk`, { ids: [add.id], action: 'status', value: 'Blocked' })).data.rows[0].status, 'Blocked');
  // schema: rename, retype Remarks -> text, add a column, drop Due; person column turned to text shows names
  const cols = v.sheet.cols;
  assert.equal((await call('pm1', 'PUT', `/sheets/${sid}/schema`, { name: 'UAT', statuses: ['Open', 'Blocked', 'Done'],
    cols: [cols[0], { ...cols[1], type: 'text' }, cols[2], { label: 'Priority', type: 'text' }] })).status, 200);
  v = (await call('pm1', 'GET', `/sheets/${sid}`)).data;
  assert.equal(v.sheet.name, 'UAT'); assert.deepEqual(v.sheet.cols.map((x) => x.key), ['c1', 'c2', 'c3', 'c6']);
  assert.equal(v.rows.find((r) => r.data.c1 === 'Login screen').data.c2, 'Arun'); assert.equal(v.rows[0].assignee_id, null);
  // export, list, blank sheet, delete
  const xl = await fetch(`${base}/api/sheets/${sid}/export`, { headers: { Cookie: jars.hr } });
  assert.equal(xl.status, 200); assert.ok((await xl.arrayBuffer()).byteLength > 1000);
  assert.ok((await call('hr', 'GET', '/sheets')).data.sheets.some((x) => x.id === sid && x.total === 4));
  assert.equal((await call('pm2', 'GET', '/sheets')).data.sheets.length, 0);
  const blank = (await call('pm1', 'POST', `/projects/${pj.id}/sheets`, { name: 'Go-live' })).data.id;
  assert.equal((await call('pm1', 'GET', `/sheets/${blank}`)).data.rows.length, 5);
  assert.equal((await call('pm2', 'DELETE', `/sheets/${blank}`)).status, 403);
  assert.equal((await call('pm1', 'DELETE', `/sheets/${blank}`)).status, 200);

  // workload
  assert.equal((await call('dev', 'GET', '/workload')).status, 403);
  const wl = (await call('md', 'GET', '/workload?days=30')).data;
  const me = wl.rows.find((r) => r.id === dev);
  assert.ok(me.active >= 1); assert.ok(['AVAILABLE', 'BUSY', 'OVER'].includes(me.level));
  assert.ok((await call('pm1', 'GET', '/workload')).data.rows.some((r) => r.id === dev));            // reportee
  assert.equal((await call('pm2', 'GET', `/workload/${dev}`)).status, 403);
  assert.ok((await call('pm1', 'GET', `/workload/${dev}`)).data.tasks.length >= 1);
});

test('AI assistant: context is scoped to the user, streams from the model, falls back to data when the model is down', async () => {
  for (const [w, e] of [['md', 'md@x.com'], ['pm1', 'pm1@x.com'], ['dev', 'dev1@x.com']]) await login(w, e);
  const config = require('../src/config'); const AS = require('../src/routes/assistant');
  const http = require('node:http');
  let seen = null;
  const fake = http.createServer((req, res) => {
    if (req.url === '/api/tags') { res.end(JSON.stringify({ models: [{ name: 'nomic-embed-text' }, { name: 'qwen2.5:3b' }] })); return; }
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      seen = JSON.parse(b);
      res.write(`${JSON.stringify({ message: { content: 'You have ' } })}\n`); res.end(`${JSON.stringify({ message: { content: 'tasks.' }, done: true })}\n`);
    });
  }).listen(0);
  const old = config.llm.url;
  try {
    config.llm.url = `http://127.0.0.1:${fake.address().port}`; AS._reset();
    assert.deepEqual((await call('dev', 'GET', '/assistant/status')).data, { ok: true, model: 'qwen2.5:3b' });
    const r = await fetch(`${base}/api/assistant`, { method: 'POST', headers: { Cookie: jars.dev, 'X-DIQ': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'What is my leave balance and who is on support?' }) });
    assert.equal(await r.text(), 'You have tasks.'); assert.equal(r.headers.get('x-model'), 'qwen2.5:3b');
    const data = seen.messages[seen.messages.length - 1].content;
    assert.match(data, /USER: Arun \| role EMP/); assert.match(data, /MY LEAVE BALANCES/); assert.match(data, /ON SUPPORT DUTY NOW/);
    assert.ok(!/TEAM WORKLOAD NOW/.test(data));
    assert.equal((await call('dev', 'POST', '/assistant', { message: '' })).status, 400);
    // workload / people only for managers
    const ctx = await db.read(async (c) => AS.buildContext(c, await c.one("SELECT * FROM users WHERE email = 'pm1@x.com'"), 'who is free? how busy is Arun? Gold Rate project status'));
    assert.match(ctx.ctx, /TEAM WORKLOAD NOW/); assert.match(ctx.ctx, /PERSON Arun/); assert.match(ctx.ctx, /PROJECT .* Gold Rate App/);
    const devCtx = await db.read(async (c) => AS.buildContext(c, await c.one("SELECT * FROM users WHERE email = 'dev1@x.com'"), 'how busy is Priya'));
    assert.ok(!/PERSON Priya/.test(devCtx.ctx));
    // model down -> data fallback
    config.llm.url = 'http://127.0.0.1:1'; AS._reset();
    assert.equal((await call('dev', 'GET', '/assistant/status')).data.ok, false);
    const fb = await fetch(`${base}/api/assistant`, { method: 'POST', headers: { Cookie: jars.dev, 'X-DIQ': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'my leave balance' }) });
    const t = await fb.text();
    assert.match(t, /AI model is offline/); assert.match(t, /\*\*MY LEAVE BALANCES/);
  } finally { config.llm.url = old; AS._reset(); fake.close(); }
});

test('Workflows are chosen per task (not per project); every new task is assigned when created', async () => {
  for (const [w, e] of [['md', 'md@x.com'], ['pm1', 'pm1@x.com'], ['dev', 'dev1@x.com']]) await login(w, e);
  const pid = (await call('md', 'POST', '/projects', { name: 'Stock Audit', client_id: 1, pm_id: 3 })).data.id;   // no workflow needed
  const pj = (await call('pm1', 'GET', `/projects/${pid}`)).data;
  assert.equal(pj.workflow_id, null); assert.equal(pj.stages.length, 0);
  const dev = (await db.read((c) => c.one("SELECT id FROM users WHERE email = 'dev1@x.com'"))).id;
  // workflows offered: company-wide + this client's + this PM's; not another client's
  const other = await db.tx(async (c) => {
    const cl2 = await c.insert('clients', { code: 'OTH', name: 'Other Co', is_active: 1, created_at: new Date() });
    const w = await c.insert('workflows', { name: 'Other client flow', scope: 'CLIENT', client_id: cl2, is_active: 1, created_at: new Date() });
    await c.insert('workflow_stages', { workflow_id: w, seq: 1, name: 'Only for them', require_doc: 0 });
    const mine = await c.insert('workflows', { name: 'Analyse-Build-Test', scope: 'GLOBAL', is_active: 1, created_at: new Date() });
    for (const [i, n] of [[1, 'Analyse'], [2, 'Build'], [3, 'Test']]) await c.insert('workflow_stages', { workflow_id: mine, seq: i, name: n, require_doc: 0 });
    return { w, mine };
  });
  const tl = (await call('pm1', 'GET', `/projects/${pid}/tasks`)).data;
  assert.ok(tl.workflows.some((w) => w.id === other.mine && w.stages.length === 3)); assert.ok(!tl.workflows.some((w) => w.id === other.w));
  assert.equal(tl.has_project_stages, undefined);
  // assignment is required at creation
  assert.match((await call('pm1', 'POST', `/projects/${pid}/tasks`, { title: 'No owner', flow: 'simple' })).data.error, /Assign the task/);
  assert.match((await call('pm1', 'POST', `/projects/${pid}/tasks/quick`, { lines: 'a\nb' })).data.error, /Assign the task/);
  assert.match((await call('pm1', 'POST', `/projects/${pid}/tasks`, { title: 'x', flow: `wf:${other.w}`, assign_type: 'user', user_id: dev })).data.error, /not available/);
  const t = (await call('pm1', 'POST', `/projects/${pid}/tasks`, { title: 'Count stock', flow: `wf:${other.mine}`, assign_type: 'user', user_id: dev })).data;
  const tv = (await call('pm1', 'GET', `/tasks/${t.id}`)).data;
  assert.equal(tv.stages.length, 3); assert.equal(tv.task.stage_name, 'Analyse'); assert.equal(tv.task.assignee_id, dev); assert.equal(tv.task.status, 'IN_PROGRESS');
  // an employee's own task can follow a workflow too; stage 1 is theirs
  const mp = (await call('dev', 'GET', '/my/projects')).data.find((p) => p.id === pid);
  assert.ok(mp.workflows.some((w) => w.id === other.mine));
  const own = (await call('dev', 'POST', '/my/tasks', { project_id: pid, title: 'Reconcile variances', flow: `wf:${other.mine}` })).data;
  const ov = (await call('dev', 'GET', `/tasks/${own.id}`)).data;
  assert.equal(ov.task.self_added, true); assert.equal(ov.task.assignee_id, dev); assert.equal(ov.task.status, 'IN_PROGRESS'); assert.equal(ov.task.stage_name, 'Analyse'); assert.equal(ov.can.complete, true);
  const simple = (await call('dev', 'POST', '/my/tasks', { project_id: pid, title: 'Quick fix' })).data;
  assert.equal((await call('dev', 'GET', `/tasks/${simple.id}`)).data.task.stage_count, 0);
  // the workflows page counts tasks that use each workflow
  assert.equal((await call('md', 'GET', '/workflows')).data.find((w) => w.id === other.mine).used, 2);
});
