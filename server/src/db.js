/**
 * Database access. Production: Oracle 23ai through node-oracledb (thin mode — no Instant Client needed).
 * Tests: an in-memory SQLite copy (node:sqlite) so the API can be exercised without Oracle.
 *
 * SQL in this codebase is written in a portable subset: named binds (:name), COALESCE, FETCH FIRST n ROWS ONLY,
 * no vendor date functions (dates are bound from JavaScript). Result column names are always lower-case.
 */
const config = require('./config');

let driver = null;          // 'oracle' | 'sqlite'
let pool = null;            // oracle pool
let lite = null;            // sqlite db

function pad(n) { return String(n).padStart(2, '0'); }
function fmtTs(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function lowerRow(r) {
  const o = {};
  for (const k of Object.keys(r)) {
    const v = r[k];
    o[k.toLowerCase()] = v instanceof Date ? fmtTs(v) : v;
  }
  return o;
}

async function init() {
  if (config.db.driver === 'sqlite') {
    const { DatabaseSync } = require('node:sqlite');
    lite = new DatabaseSync(config.db.sqliteFile || ':memory:');
    lite.exec('PRAGMA foreign_keys = ON');
    const { sqlite } = require('../scripts/gen-ddl');
    lite.exec(sqlite());
    driver = 'sqlite';
    return;
  }
  const oracledb = require('oracledb');
  oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
  oracledb.fetchAsString = [oracledb.CLOB];
  oracledb.autoCommit = false;
  pool = await oracledb.createPool({
    user: config.db.user, password: config.db.password, connectString: config.db.connectString, ...walletOpts(),
    poolMin: config.db.poolMin, poolMax: config.db.poolMax, poolIncrement: 1, poolPingInterval: 60, stmtCacheSize: 50,
  });
  driver = 'oracle';
}

/* Autonomous Database (ATP) with mTLS wallet: thin mode reads tnsnames.ora + ewallet.pem from configDir. */
function walletOpts() {
  if (!config.db.configDir) return {};
  return { configDir: config.db.configDir, walletLocation: config.db.configDir, walletPassword: config.db.walletPassword };
}

async function close() {
  if (pool) await pool.close(5);
  if (lite) lite.close();
}

/* ---------- SQLite translation (tests only) ---------- */
function toLite(sql) {
  return sql
    .replace(/FETCH\s+FIRST\s+(\d+|:\w+)\s+ROWS\s+ONLY/gi, 'LIMIT $1')
    .replace(/\bSYSTIMESTAMP\b/gi, 'CURRENT_TIMESTAMP')
    .replace(/\bINSTR\(/gi, 'INSTR(');
}
function liteBinds(b) {
  const o = {};
  for (const [k, v] of Object.entries(b || {})) {
    if (v && typeof v === 'object' && 'dir' in v) continue;       // out binds are not used in sqlite
    o[k] = v instanceof Date ? fmtTs(v) : typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v;
  }
  return o;
}
function liteRun(sql, binds) {
  const st = lite.prepare(toLite(sql));
  // node:sqlite needs every named parameter in the statement and nothing else
  const names = new Set((sql.match(/:(\w+)/g) || []).map((s) => s.slice(1)));
  const b = liteBinds(binds);
  const use = {};
  for (const n of names) use[n] = n in b ? b[n] : null;
  return { st, binds: use };
}

/* ---------- connection wrapper ---------- */
class Conn {
  constructor(c) { this.c = c; }

  async query(sql, binds = {}) {
    if (driver === 'sqlite') {
      const { st, binds: b } = liteRun(sql, binds);
      return st.all(b).map(lowerRow);
    }
    const q = prepOra(sql, binds);
    const r = await this.c.execute(q.sql, q.binds);
    return (r.rows || []).map(lowerRow);
  }

  async one(sql, binds = {}) {
    const rows = await this.query(sql, binds);
    return rows[0] || null;
  }

  async exec(sql, binds = {}) {
    if (driver === 'sqlite') {
      const { st, binds: b } = liteRun(sql, binds);
      const r = st.run(b);
      return { rowsAffected: Number(r.changes) };
    }
    const q = prepOra(sql, binds);
    const r = await this.c.execute(q.sql, q.binds);
    return { rowsAffected: r.rowsAffected || 0 };
  }

  /** INSERT ... and return the new identity id. */
  async insert(table, values) {
    const cols = Object.keys(values);
    const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => ':' + c).join(', ')})`;
    if (driver === 'sqlite') {
      const { st, binds: b } = liteRun(sql, values);
      return Number(st.run(b).lastInsertRowid);
    }
    const q = prepOra(sql, values);
    if (!hasIdColumn(table)) { await this.c.execute(q.sql, q.binds); return null; }   // membership tables (composite key): nothing to return
    const oracledb = require('oracledb');
    const r = await this.c.execute(`${q.sql} RETURNING id INTO :new_id`,
      { ...q.binds, new_id: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } });
    return r.outBinds.new_id[0];
  }

  async commit() { if (driver === 'oracle') await this.c.commit(); else lite.exec('COMMIT'); }
  async rollback() { if (driver === 'oracle') await this.c.rollback(); else { try { lite.exec('ROLLBACK'); } catch (e) { /* none */ } } }
}

/* Oracle complains about binds that are not used in the statement: keep only referenced names. */
/* Oracle reserved words cannot be bind names (ORA-01745), e.g. :uid, :user, :date, :level, :size.
   prepOra() renames such binds to :b_<name> in the SQL (outside quoted strings) and in the values, so code
   written and tested on SQLite cannot fail on Oracle this way. */
const ORA_RESERVED = new Set(('access add all alter and any as asc audit between by char check cluster column comment compress '
  + 'connect create current date decimal default delete desc distinct drop else exclusive exists file float for from grant '
  + 'group having identified immediate in increment index initial insert integer intersect into is level like lock long '
  + 'maxextents minus mlslabel mode modify noaudit nocompress not nowait null number of offline on online option or order '
  + 'pctfree prior privileges public raw rename resource revoke row rowid rownum rows select session set share size smallint '
  + 'start successful synonym sysdate table then to trigger uid union unique update user validate values varchar varchar2 '
  + 'view whenever where with').split(' '));
/* Only tables with an identity 'id' column can use RETURNING id (team_members, chat_members, leave_quota... have none: ORA-00904). */
function hasIdColumn(table) {
  const t = require('./schema').TABLES[table];
  return !t || t.id === 'id';
}

function prepOra(sql, binds) {
  const parts = sql.split(/('(?:[^']|'')*')/);          // odd indexes = quoted string literals, left untouched
  const fixed = parts.map((s, i) => (i % 2 ? s : s.replace(/:(\w+)/g, (m, n) => (ORA_RESERVED.has(n.toLowerCase()) ? `:b_${n}` : m)))).join('');
  const b = {};
  for (const [k, v] of Object.entries(binds || {})) b[ORA_RESERVED.has(k.toLowerCase()) ? `b_${k}` : k] = v;
  return { sql: fixed, binds: oraBinds(fixed, b) };
}

function oraBinds(sql, binds) {
  const names = new Set((sql.replace(/'[^']*'/g, '').match(/:(\w+)/g) || []).map((s) => s.slice(1)));
  const o = {};
  for (const n of names) {
    let v = binds[n];
    if (v === undefined) v = null;
    if (typeof v === 'boolean') v = v ? 1 : 0;
    o[n] = v;
  }
  return o;
}

/** Run fn(conn) in a transaction: commits on success, rolls back on error. */
async function tx(fn) {
  if (driver === 'sqlite') {
    lite.exec('BEGIN');
    const c = new Conn(null);
    try { const r = await fn(c); lite.exec('COMMIT'); return r; } catch (e) { try { lite.exec('ROLLBACK'); } catch (x) { /* */ } throw e; }
  }
  const c = await pool.getConnection();
  const w = new Conn(c);
  try { const r = await fn(w); await c.commit(); return r; } catch (e) { try { await c.rollback(); } catch (x) { /* */ } throw e; } finally { await c.close(); }
}

/** Read-only helper. */
async function read(fn) {
  if (driver === 'sqlite') return fn(new Conn(null));
  const c = await pool.getConnection();
  try { return await fn(new Conn(c)); } finally { await c.close(); }
}

function inList(prefix, values) {
  /* expands IN-lists into named binds: inList('t', [1,2]) -> { sql: ':t0, :t1', binds: {t0:1, t1:2} } */
  const vals = values && values.length ? values : [-1];
  const binds = {};
  vals.forEach((v, i) => { binds[prefix + i] = v; });
  return { sql: vals.map((_, i) => ':' + prefix + i).join(', '), binds };
}

module.exports = { init, close, tx, read, inList, fmtTs, walletOpts, prepOra, hasIdColumn, get driver() { return driver; } };
