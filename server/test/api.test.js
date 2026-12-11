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
  assert.equal(p.data.pm_id, 3); assert.equal(p.data.status, 'ACTIVE'); assert.equal(p.data.stages.length, 3); assert.equal(p.data.can_manage, true);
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
