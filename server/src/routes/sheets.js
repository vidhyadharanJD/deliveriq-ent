/* Follow-up sheets: a project's Excel-style trackers (imported from .xlsx / .csv or blank), edited in a grid.
   Column types: text, longtext, number, date, status, person. The first status / person column is mirrored into
   sheet_rows.status / assignee_id so people see "their" rows in My Work and can update the status there.
   Edit: MD / AMD and the project's PM. View: also HR. Assignees see and update their own rows. */
const express = require('express');
const ExcelJS = require('exceljs');
const db = require('../db');
const U = require('../util');
const W = require('../workdays');

const router = express.Router();
const { h, bad, forbidden, notFound, str, int, now, EXEC } = U;
const TYPES = ['text', 'longtext', 'number', 'date', 'status', 'person'];
const DEFAULT_STATUSES = ['Not Started', 'In Progress', 'On Hold', 'Blocked', 'Done'];
const MAX_ROWS = 2000; const MAX_COLS = 40;
const DONE_RX = /^(done|completed?|closed|resolved|fixed|delivered|live|signed ?off|finished|ok|yes|cancelled|canceled|n\/?a|not required)$/i;
const isDone = (s) => DONE_RX.test(String(s || '').trim());

/* ---------------------------------------------------------------- helpers */
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
function parseDate(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  const s = String(v || '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/);
  const ok = (y, mo, d) => (y > 1900 && y < 2200 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null);
  if (m) return ok(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);                 // Indian style: day first
  if (m) return ok(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  m = s.match(/^(\d{1,2})[\s-]([A-Za-z]{3,4})[a-z]*[\s,-]+(\d{2,4})$/);
  if (m && MONTHS[m[2].toLowerCase()]) return ok(m[3].length === 2 ? 2000 + +m[3] : +m[3], MONTHS[m[2].toLowerCase()], +m[1]);
  return null;
}
function guessType(label, values) {
  const lab = String(label || '').toLowerCase();
  const vals = values.filter(Boolean).slice(0, 300);
  if (/status|state|stage/.test(lab) && !/%|percent|date|remark|comment/.test(lab)) return 'status';
  if (/owner|assign|responsib|resource|developer|person|done by|handled|poc|\blead\b|who/.test(lab)) return 'person';
  const nd = vals.filter((v) => parseDate(v)).length;
  if ((vals.length && (nd >= 0.8 * vals.length || (/date|due|eta|target|deadline|start|end|plan/.test(lab) && nd >= 0.5 * vals.length))) || (!vals.length && /date|due|eta|target|deadline/.test(lab))) return 'date';
  if (vals.length && vals.every((v) => /^-?[\d,]*\.?\d+%?$/.test(String(v)))) return 'number';
  if (/desc|remark|comment|note|detail|update|issue|reason|action/.test(lab)) return 'longtext';
  if (vals.length && vals.reduce((a, v) => a + String(v).length, 0) / vals.length > 60) return 'longtext';
  return 'text';
}
function parseCsv(text) {
  const first = text.split(/\r?\n/, 5).join('\n');
  const delim = [',', ';', '\t', '|'].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i += 1; row.push(cell.trim()); rows.push(row); row = []; cell = ''; if (rows.length > MAX_ROWS + 20) break; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell.trim()); rows.push(row); }
  return rows;
}
function cellText(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map((x) => x.text).join('');
    if (v.text !== undefined) return String(v.text);
    if (v.result !== undefined) return cellText(v.result);
    if (v.hyperlink) return String(v.hyperlink);
    return '';
  }
  return String(v).trim();
}
async function parseWorkbook(buf, filename) {
  const ext = String(filename).toLowerCase().split('.').pop();
  let books = [];
  if (ext === 'csv' || ext === 'txt') {
    let text = buf.toString('utf8'); if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    books = [{ name: 'Sheet1', rows: parseCsv(text) }];
  } else if (ext === 'xlsx' || ext === 'xlsm') {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    wb.eachSheet((ws) => {
      const rows = [];
      ws.eachRow({ includeEmpty: true }, (r, n) => {
        if (rows.length > MAX_ROWS + 20) return;
        const vals = []; for (let i = 1; i <= Math.min(MAX_COLS, ws.columnCount || MAX_COLS); i += 1) vals.push(cellText(r.getCell(i).value));
        while (rows.length < n - 1) rows.push([]);
        rows.push(vals);
      });
      books.push({ name: ws.name, rows });
    });
  } else throw bad('Only .xlsx, .xlsm or .csv files can be turned into a sheet (save .xls as .xlsx first).');
  return books.map((b) => {
    const rows = b.rows.map((r) => r.slice(0, MAX_COLS).map((x) => String(x || '').slice(0, 4000)));
    while (rows.length && !rows[rows.length - 1].some(Boolean)) rows.pop();
    const width = Math.max(0, ...rows.map((r) => r.reduce((a, v, i) => (v ? i + 1 : a), 0)));
    return { name: b.name, rows: rows.map((r) => [...r, ...Array(width).fill('')].slice(0, width)) };
  }).filter((b) => b.rows.length && b.rows[0].length);
}
function detectHeader(rows) {
  const width = rows[0] ? rows[0].length : 0;
  for (let i = 0; i < Math.min(15, rows.length); i += 1) if (rows[i].filter(Boolean).length >= Math.max(2, Math.floor(width * 0.5))) return i;
  return 0;
}
function headersOf(row) {
  const seen = {};
  return row.map((x, i) => { const hh = x || `Column ${i + 1}`; seen[hh] = (seen[hh] || 0) + 1; return seen[hh] === 1 ? hh : `${hh} (${seen[hh]})`; });
}
async function userMatcher(c) {
  const users = await c.query('SELECT id, name, email FROM users WHERE is_active = 1');
  const m = {}; const first = {};
  for (const u of users) {
    m[u.name.toLowerCase().trim()] = u.id; m[u.email.toLowerCase()] = u.id; m[u.email.toLowerCase().split('@')[0]] = u.id;
    const fn = u.name.toLowerCase().trim().split(/\s+/)[0]; (first[fn] = first[fn] || []).push(u.id);
  }
  for (const [fn, ids] of Object.entries(first)) if (fn && ids.length === 1 && !(fn in m)) m[fn] = ids[0];
  return (v) => { const k = String(v || '').trim().toLowerCase(); if (!k) return ''; return m[k] ? `u:${m[k]}` : String(v).trim(); };
}
const uidOf = (v) => (/^u:\d+$/.test(String(v || '')) ? Number(String(v).slice(2)) : null);
const keyOf = (cols, type) => (cols.find((c) => c.type === type) || {}).key || null;
const titleKey = (cols) => (cols.find((c) => ['text', 'longtext'].includes(c.type)) || cols[0] || {}).key;
function dueKey(cols) {
  const ds = cols.filter((c) => c.type === 'date');
  return (ds.find((c) => /due|target|eta|deadline|end|finish|plan/i.test(c.label)) || ds[ds.length - 1] || {}).key || null;
}

const SHEET_SELECT = `SELECT s.id, s.project_id, s.name, s.description, s.source_file, s.columns_json, s.statuses_json, s.created_by, s.created_at, s.updated_at,
       p.name AS project_name, p.code AS project_code, p.pm_id, p.status AS project_status, c.name AS client_name, u.name AS created_by_name
  FROM sheets s JOIN projects p ON p.id = s.project_id JOIN clients c ON c.id = p.client_id LEFT JOIN users u ON u.id = s.created_by`;
async function getSheet(c, id) {
  const s = await c.one(`${SHEET_SELECT} WHERE s.id = :id`, { id });
  if (!s) throw notFound('Sheet not found.');
  return { ...s, cols: JSON.parse(s.columns_json), statuses: JSON.parse(s.statuses_json) };
}
const canEdit = (u, s) => EXEC.includes(u.role_code) || s.pm_id === u.id;
const canView = (u, s) => canEdit(u, s) || u.role_code === 'HR';
async function editable(c, u, id) { const s = await getSheet(c, id); if (!canEdit(u, s)) throw forbidden('Only the project manager (or MD / AMD) can change this sheet.'); return s; }
async function projectFor(c, u, pid) {
  const p = await c.one('SELECT id, code, name, pm_id, status FROM projects WHERE id = :id', { id: pid });
  if (!p) throw notFound('Project not found.');
  if (!(EXEC.includes(u.role_code) || p.pm_id === u.id)) throw forbidden('Only the project manager (or MD / AMD) can add sheets.');
  return p;
}
const rowOut = (r) => ({ id: r.id, seq: Number(r.seq), data: JSON.parse(r.data_json || '{}'), task_id: r.task_id, status: r.status, assignee_id: r.assignee_id, updated_at: r.updated_at });
const allRows = async (c, sid) => (await c.query('SELECT * FROM sheet_rows WHERE sheet_id = :s ORDER BY seq, id', { s: sid })).map(rowOut);
async function userName(c, id) { const r = id ? await c.one('SELECT name FROM users WHERE id = :id', { id }) : null; return r ? r.name : '?'; }

/* Write row data and keep the status / assignee mirrors in step; log + notify on change. */
async function syncRow(c, me, s, rid, data, old) {
  const sk = keyOf(s.cols, 'status'); const pk = keyOf(s.cols, 'person');
  const status = sk ? String(data[sk] || '').slice(0, 60) || null : null;
  const assignee = pk ? uidOf(data[pk]) : null;
  await c.exec('UPDATE sheet_rows SET data_json = :d, status = :st, assignee_id = :a, updated_by = :me, updated_at = :at WHERE id = :id',
    { d: JSON.stringify(data), st: status, a: assignee, me: me.id, at: now(), id: rid });
  if (!old) return;
  const label = String(data[titleKey(s.cols)] || `row ${rid}`).slice(0, 80);
  if (sk && (old[sk] || '') !== (data[sk] || '')) await U.log(c, me, 'sheet', s.id, 'Status changed', `${label}: ${old[sk] || '—'} → ${data[sk] || '—'}`);
  if (pk && (old[pk] || '') !== (data[pk] || '') && assignee) {
    await U.log(c, me, 'sheet', s.id, 'Row assigned', `${label} → ${await userName(c, assignee)}`);
    if (assignee !== me.id) await U.notify(c, me, [assignee], `${me.name} assigned you a follow-up item in ${s.name}: ${label}`, '/my-work#followups');
  }
}
const touch = (c, sid) => c.exec('UPDATE sheets SET updated_at = :at WHERE id = :id', { at: now(), id: sid });
async function summary(c, sid) {
  const rows = await c.query('SELECT status, assignee_id FROM sheet_rows WHERE sheet_id = :s', { s: sid });
  const done = rows.filter((r) => isDone(r.status)).length;
  return { total: rows.length, done, pct: rows.length ? Math.round((done * 100) / rows.length) : 0, assigned: rows.filter((r) => r.assignee_id).length };
}

/* ---------------------------------------------------------------- list */
router.get('/sheets', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const all = ['MD', 'AMD', 'HR'].includes(me.role_code);
    const pid = int(req.query.project_id);
    const where = [all ? null : 'p.pm_id = :me', pid ? 's.project_id = :pid' : null].filter(Boolean);
    const rows = await c.query(`${SHEET_SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY s.updated_at DESC`, { ...(all ? {} : { me: me.id }), ...(pid ? { pid } : {}) });
    const out2 = [];
    for (const r of rows) { const { columns_json: a, statuses_json: b2, ...rest } = r; out2.push({ ...rest, ...(await summary(c, r.id)), can_edit: canEdit(me, r) }); }
    const projects = EXEC.includes(me.role_code)
      ? await c.query("SELECT id, code, name FROM projects WHERE status IN ('ACTIVE','ON_HOLD','OPEN') ORDER BY name")
      : await c.query("SELECT id, code, name FROM projects WHERE pm_id = :me AND status IN ('ACTIVE','ON_HOLD') ORDER BY name", { me: me.id });
    return { sheets: out2, projects };
  });
  res.json(out);
}));

/* ---------------------------------------------------------------- create blank / import */
router.post('/projects/:id/sheets', h(async (req, res) => {
  const me = req.user;
  const out = await db.tx(async (c) => {
    const p = await projectFor(c, me, int(req.params.id));
    const name = str(req.body.name, 120) || 'Follow-up tracker';
    const cols = [['Task / Step', 'text'], ['Details', 'longtext'], ['Owner', 'person'], ['Status', 'status'], ['Start date', 'date'], ['Due date', 'date'], ['Remarks', 'longtext']]
      .map(([label, type], i) => ({ key: `c${i + 1}`, label, type }));
    const sid = await c.insert('sheets', { project_id: p.id, name, columns_json: JSON.stringify(cols), statuses_json: JSON.stringify(DEFAULT_STATUSES), created_by: me.id, created_at: now(), updated_at: now() });
    for (let n = 1; n <= 5; n += 1) await c.insert('sheet_rows', { sheet_id: sid, seq: n, data_json: JSON.stringify({ c4: 'Not Started' }), status: 'Not Started', updated_by: me.id, updated_at: now() });
    await U.log(c, me, 'sheet', sid, 'Blank sheet created', name);
    await U.log(c, me, 'project', p.id, 'Follow-up sheet created', name);
    return { id: sid };
  });
  res.json(out);
}));

const RAW = express.raw({ type: () => true, limit: '10mb' });
const fname = (req) => decodeURIComponent(String(req.get('X-Filename') || 'upload.xlsx')).replace(/[^\w.\- ()]/g, '_').slice(0, 200);
/* Step 1: upload the file, get worksheets with header row, headers, guessed types and a sample. Nothing is stored. */
router.post('/projects/:id/sheets/preview', RAW, h(async (req, res) => {
  if (!req.body || !req.body.length) throw bad('Choose an Excel or CSV file.');
  const books = await parseWorkbook(req.body, fname(req)).catch((e) => { throw e.status ? e : bad(`Could not read the file: ${e.message}`); });
  if (!books.length) throw bad('The file has no data.');
  const out = await db.read(async (c) => {
    await projectFor(c, req.user, int(req.params.id));
    const match = await userMatcher(c);
    return books.map((b, wi) => {
      const hdr = int(req.query.ws) === wi && req.query.header !== undefined ? Math.max(0, Math.min(b.rows.length - 1, int(req.query.header) || 0)) : detectHeader(b.rows);
      const headers = headersOf(b.rows[hdr]);
      const body = b.rows.slice(hdr + 1).filter((r) => r.some(Boolean));
      const guesses = headers.map((hh, i) => guessType(hh, body.map((r) => r[i])));
      const unmatched = new Set();
      guesses.forEach((g, i) => { if (g === 'person') for (const r of body) { const v = match(r[i]); if (v && !v.startsWith('u:')) unmatched.add(v); } });
      return { index: wi, name: b.name, header_row: hdr, headers, guesses, rows: Math.min(body.length, MAX_ROWS), sample: body.slice(0, 8), top: b.rows.slice(0, Math.max(hdr + 1, 6)), unmatched: [...unmatched].slice(0, 30) };
    });
  });
  res.json({ filename: fname(req), books: out, types: TYPES });
}));
/* Step 2: upload the same file again with the chosen worksheet / header / columns (query cfg = JSON). */
router.post('/projects/:id/sheets/import', RAW, h(async (req, res) => {
  const me = req.user;
  let cfg; try { cfg = JSON.parse(String(req.query.cfg || '{}')); } catch (e) { throw bad('Bad import settings.'); }
  if (!req.body || !req.body.length) throw bad('Choose an Excel or CSV file.');
  const books = await parseWorkbook(req.body, fname(req)).catch((e) => { throw e.status ? e : bad(`Could not read the file: ${e.message}`); });
  const b = books[int(cfg.ws) || 0];
  if (!b) throw bad('That worksheet is not in the file.');
  const hdr = Math.max(0, Math.min(b.rows.length - 1, int(cfg.header) || 0));
  const headers = headersOf(b.rows[hdr]);
  const body = b.rows.slice(hdr + 1).filter((r) => r.some(Boolean)).slice(0, MAX_ROWS);
  const chosen = (Array.isArray(cfg.columns) ? cfg.columns : []).filter((x) => x && x.include !== false && int(x.index) !== null && int(x.index) < headers.length);
  if (!chosen.length) throw bad('Include at least one column.');
  const cols = chosen.map((x, i) => ({ key: `c${i + 1}`, label: (str(x.label, 80) || headers[int(x.index)]).slice(0, 80), type: TYPES.includes(x.type) ? x.type : 'text', src: int(x.index) }));
  const out = await db.tx(async (c) => {
    const p = await projectFor(c, me, int(req.params.id));
    const name = str(cfg.name, 120) || b.name;
    const sk = keyOf(cols, 'status'); const pk = keyOf(cols, 'person');
    let statuses = [...DEFAULT_STATUSES];
    if (sk) {
      const si = cols.find((x) => x.key === sk).src; const found = [];
      for (const r of body) { const v = r[si].trim(); if (v && !found.includes(v)) found.push(v); }
      if (found.length && found.length <= 25) statuses = [...found.sort((a, z) => Number(isDone(a)) - Number(isDone(z))), ...DEFAULT_STATUSES.filter((x) => !found.some((f) => f.toLowerCase() === x.toLowerCase()))];
    }
    const match = await userMatcher(c);
    const sid = await c.insert('sheets', { project_id: p.id, name, description: str(cfg.description, 1000), source_file: fname(req),
      columns_json: JSON.stringify(cols.map(({ src, ...x }) => x)), statuses_json: JSON.stringify(statuses), created_by: me.id, created_at: now(), updated_at: now() });
    let n = 0; const assigned = new Set();
    for (const r of body) {
      n += 1;
      const data = {};
      for (const col of cols) {
        let v = r[col.src] || '';
        if (col.type === 'date') v = parseDate(v) || v;
        if (col.type === 'person') v = match(v);
        data[col.key] = v;
      }
      const a = pk ? uidOf(data[pk]) : null; if (a) assigned.add(a);
      await c.insert('sheet_rows', { sheet_id: sid, seq: n, data_json: JSON.stringify(data), status: sk ? String(data[sk] || '').slice(0, 60) || null : null, assignee_id: a, updated_by: me.id, updated_at: now() });
    }
    await U.notify(c, me, [...assigned].filter((x) => x !== me.id), `${me.name} shared follow-up sheet "${name}" (${p.code}) with items assigned to you`, '/my-work#followups');
    await U.log(c, me, 'project', p.id, 'Follow-up sheet imported', `${name} · ${n} rows from ${fname(req)}`);
    await U.log(c, me, 'sheet', sid, 'Imported from Excel', `${fname(req)} · ${n} rows`);
    return { id: sid, rows: n };
  });
  res.json(out);
}));

/* ---------------------------------------------------------------- view + edit */
router.get('/sheets/:id', h(async (req, res) => {
  const me = req.user;
  const out = await db.read(async (c) => {
    const s = await getSheet(c, int(req.params.id));
    const rows = await allRows(c, s.id);
    if (!canView(me, s) && !rows.some((r) => r.assignee_id === me.id)) throw forbidden();
    const { columns_json: a, statuses_json: b, ...rest } = s;
    return { sheet: rest, rows: canView(me, s) ? rows : rows.filter((r) => r.assignee_id === me.id),
      users: await c.query('SELECT id, name FROM users WHERE is_active = 1 ORDER BY name'),
      tasks: Object.fromEntries((await c.query('SELECT id, code FROM tasks WHERE project_id = :p', { p: s.project_id })).map((t) => [t.id, t.code])),
      activity: await c.query("SELECT a.id, a.action, a.details, a.created_at, u.name AS user_name FROM activity a LEFT JOIN users u ON u.id = a.user_id WHERE a.entity_type = 'sheet' AND a.entity_id = :s ORDER BY a.id DESC FETCH FIRST 40 ROWS ONLY", { s: s.id }),
      can_edit: canEdit(me, s), types: TYPES, keys: { status: keyOf(s.cols, 'status'), person: keyOf(s.cols, 'person'), title: titleKey(s.cols), due: dueKey(s.cols) }, today: W.istToday() };
  });
  res.json(out);
}));

router.post('/sheets/:id/rows', h(async (req, res) => {
  const out = await db.tx(async (c) => {
    const s = await editable(c, req.user, int(req.params.id));
    const after = int(req.body.after);
    let seq;
    const ref = after ? await c.one('SELECT seq FROM sheet_rows WHERE id = :id AND sheet_id = :s', { id: after, s: s.id }) : null;
    if (ref) { seq = Number(ref.seq) + 1; await c.exec('UPDATE sheet_rows SET seq = seq + 1 WHERE sheet_id = :s AND seq >= :q', { s: s.id, q: seq }); }
    else seq = Number(((await c.one('SELECT MAX(seq) AS m FROM sheet_rows WHERE sheet_id = :s', { s: s.id })) || {}).m || 0) + 1;
    const sk = keyOf(s.cols, 'status');
    const data = sk && s.statuses.length ? { [sk]: s.statuses[0] } : {};
    const id = await c.insert('sheet_rows', { sheet_id: s.id, seq, data_json: JSON.stringify(data), status: sk ? data[sk] : null, updated_by: req.user.id, updated_at: now() });
    await touch(c, s.id);
    return { id, rows: await allRows(c, s.id) };
  });
  res.json(out);
}));

router.put('/sheets/:id/rows/:rid', h(async (req, res) => {
  const out = await db.tx(async (c) => {
    const s = await editable(c, req.user, int(req.params.id));
    const r = await c.one('SELECT * FROM sheet_rows WHERE id = :id AND sheet_id = :s', { id: int(req.params.rid), s: s.id });
    if (!r) throw notFound();
    const keys = new Set(s.cols.map((x) => x.key));
    const old = JSON.parse(r.data_json || '{}'); const data = { ...old };
    for (const [k, v] of Object.entries(req.body.values || {})) if (keys.has(k)) data[k] = v === null || v === undefined ? '' : String(v).slice(0, 4000);
    await syncRow(c, req.user, s, r.id, data, old);
    await touch(c, s.id);
    return { row: rowOut(await c.one('SELECT * FROM sheet_rows WHERE id = :id', { id: r.id })) };
  });
  res.json(out);
}));

router.post('/sheets/:id/bulk', h(async (req, res) => {
  const me = req.user; const { action, value } = req.body;
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(int).filter(Boolean).slice(0, MAX_ROWS);
  if (!ids.length) throw bad('Select rows first.');
  const out = await db.tx(async (c) => {
    const s = await editable(c, me, int(req.params.id));
    const il = db.inList('r', ids);
    const rows = await c.query(`SELECT * FROM sheet_rows WHERE sheet_id = :s AND id IN (${il.sql})`, { s: s.id, ...il.binds });
    let created = 0;
    if (action === 'delete') {
      for (const r of rows) await c.exec('DELETE FROM sheet_rows WHERE id = :id', { id: r.id });
      await U.log(c, me, 'sheet', s.id, 'Rows deleted', `${rows.length} row(s)`);
    } else if (action === 'status' || action === 'assign') {
      const key = keyOf(s.cols, action === 'status' ? 'status' : 'person');
      if (!key) throw bad(`This sheet has no ${action === 'status' ? 'status' : 'person'} column.`);
      for (const r of rows) { const old = JSON.parse(r.data_json || '{}'); await syncRow(c, me, s, r.id, { ...old, [key]: String(value || '') }, old); }
    } else if (action === 'task') {
      if (!['ACTIVE', 'ON_HOLD'].includes(s.project_status)) throw bad('The project is not active.');
      const T = require('./tasks');
      const p = await c.one('SELECT id, code, name, pm_id, client_id, team_id, status, workflow_id FROM projects WHERE id = :id', { id: s.project_id });
      const tk = titleKey(s.cols); const dk = dueKey(s.cols); const pk = keyOf(s.cols, 'person');
      const noOwner = rows.filter((r) => !r.task_id && !(pk && uidOf(JSON.parse(r.data_json || '{}')[pk])));
      if (noOwner.length) throw bad(`Every task must be assigned - set the owner (a DeliverIQ person) for ${noOwner.length} selected row${noOwner.length === 1 ? '' : 's'} first.`);
      for (const r of rows) {
        if (r.task_id) continue;
        const data = JSON.parse(r.data_json || '{}');
        const lines = [];
        for (const col of s.cols) if (data[col.key]) lines.push(`${col.label}: ${uidOf(data[col.key]) ? await userName(c, uidOf(data[col.key])) : data[col.key]}`);
        const who = pk ? uidOf(data[pk]) : null;
        const t = await T.createTask(c, me, p, { title: String(data[tk] || `${s.name} item ${r.seq}`).slice(0, 200), flow: 'simple',
          description: `${lines.join('\n')}\n\n(Created from follow-up sheet "${s.name}", row ${r.seq})`, due_date: dk ? parseDate(data[dk]) : null,
          assign_type: 'user', user_id: who });
        await c.exec('UPDATE sheet_rows SET task_id = :t WHERE id = :id', { t: t.id, id: r.id });
        created += 1;
      }
      await U.log(c, me, 'sheet', s.id, 'Tasks created from rows', `${created} task(s)`);
    } else throw bad('Unknown action.');
    await touch(c, s.id);
    return { rows: await allRows(c, s.id), created, tasks: Object.fromEntries((await c.query('SELECT id, code FROM tasks WHERE project_id = :p', { p: s.project_id })).map((t) => [t.id, t.code])) };
  });
  res.json(out);
}));

router.post('/sheets/:id/move', h(async (req, res) => {
  const out = await db.tx(async (c) => {
    const s = await editable(c, req.user, int(req.params.id));
    const ids = (await c.query('SELECT id FROM sheet_rows WHERE sheet_id = :s ORDER BY seq, id', { s: s.id })).map((r) => r.id);
    const i = ids.indexOf(int(req.body.id)); const j = i + (req.body.dir === 'down' ? 1 : -1);
    if (i >= 0 && j >= 0 && j < ids.length) {
      [ids[i], ids[j]] = [ids[j], ids[i]];
      let n = 0; for (const id of ids) { n += 1; await c.exec('UPDATE sheet_rows SET seq = :n WHERE id = :id', { n, id }); }
    }
    return { rows: await allRows(c, s.id) };
  });
  res.json(out);
}));

/* Columns (add / rename / retype / reorder / drop), statuses and the sheet name. */
router.put('/sheets/:id/schema', h(async (req, res) => {
  const me = req.user;
  await db.tx(async (c) => {
    const s = await editable(c, me, int(req.params.id));
    const old = Object.fromEntries(s.cols.map((x) => [x.key, x]));
    const used = new Set(s.cols.map((x) => Number(String(x.key).slice(1))).filter(Number.isFinite));
    const cols = [];
    for (const x of (Array.isArray(req.body.cols) ? req.body.cols : []).slice(0, MAX_COLS)) {
      let key = old[x.key] ? x.key : null;
      if (!key) { let n = Math.max(0, ...used) + 1; while (used.has(n)) n += 1; used.add(n); key = `c${n}`; }
      cols.push({ key, label: (str(x.label, 80) || 'Column'), type: TYPES.includes(x.type) ? x.type : 'text' });
    }
    if (!cols.length) throw bad('A sheet needs at least one column.');
    const statuses = (Array.isArray(req.body.statuses) ? req.body.statuses : []).map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 30);
    const name = str(req.body.name, 120) || s.name;
    await c.exec('UPDATE sheets SET name = :n, columns_json = :c, statuses_json = :st, updated_at = :at WHERE id = :id',
      { n: name, c: JSON.stringify(cols), st: JSON.stringify(statuses.length ? statuses : DEFAULT_STATUSES), at: now(), id: s.id });
    const s2 = { ...s, cols, name };
    const match = await userMatcher(c);
    for (const r of await c.query('SELECT id, data_json FROM sheet_rows WHERE sheet_id = :s', { s: s.id })) {
      const data = JSON.parse(r.data_json || '{}');
      for (const col of cols) {
        const v = data[col.key] || '';
        if (col.type === 'person' && v && !v.startsWith('u:')) data[col.key] = match(v);
        else if (col.type === 'date' && v) data[col.key] = parseDate(v) || v;
        else if (col.type !== 'person' && uidOf(v) && old[col.key] && old[col.key].type === 'person') data[col.key] = await userName(c, uidOf(v));
      }
      await syncRow(c, me, s2, r.id, data);
    }
    await U.log(c, me, 'sheet', s.id, 'Columns / statuses updated', cols.map((x) => x.label).join(', '));
  });
  res.json({ ok: true });
}));

router.delete('/sheets/:id', h(async (req, res) => {
  await db.tx(async (c) => {
    const s = await editable(c, req.user, int(req.params.id));
    await c.exec('DELETE FROM sheets WHERE id = :id', { id: s.id });
    await U.log(c, req.user, 'project', s.project_id, 'Follow-up sheet deleted', s.name);
  });
  res.json({ ok: true });
}));

router.get('/sheets/:id/export', h(async (req, res) => {
  const { s, rows, users } = await db.read(async (c) => {
    const sh = await getSheet(c, int(req.params.id));
    if (!canView(req.user, sh)) throw forbidden();
    return { s: sh, rows: await allRows(c, sh.id), users: Object.fromEntries((await c.query('SELECT id, name FROM users')).map((u) => [u.id, u.name])) };
  });
  const wb = new ExcelJS.Workbook(); wb.creator = 'DeliverIQ';
  const ws = wb.addWorksheet(s.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet');
  ws.columns = [{ header: '#', key: '_n', width: 6 }, ...s.cols.map((x) => ({ header: x.label, key: x.key, width: x.type === 'longtext' ? 50 : x.type === 'date' ? 14 : 22 }))];
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17365D' } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  rows.forEach((r, i) => {
    const v = { _n: i + 1 };
    for (const x of s.cols) { const raw = r.data[x.key] || ''; v[x.key] = x.type === 'person' && uidOf(raw) ? users[uidOf(raw)] || '' : x.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00Z`) : raw; }
    ws.addRow(v);
  });
  for (const x of s.cols) if (x.type === 'date') ws.getColumn(x.key).numFmt = 'dd-mmm-yyyy';
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(s.name)}.xlsx"; filename*=UTF-8''${encodeURIComponent(s.name)}.xlsx`);
  await wb.xlsx.write(res); res.end();
}));

/* ---------------------------------------------------------------- my follow-ups (assignees) */
async function myFollowups(c, uid) {
  const rows = await c.query(`SELECT r.id, r.sheet_id, r.seq, r.data_json, r.status, r.task_id, s.name AS sheet_name, s.columns_json, s.statuses_json, p.code AS project_code, p.name AS project_name
      FROM sheet_rows r JOIN sheets s ON s.id = r.sheet_id JOIN projects p ON p.id = s.project_id WHERE r.assignee_id = :u ORDER BY s.name, r.seq`, { u: uid });
  return rows.filter((r) => !isDone(r.status)).map((r) => {
    const cols = JSON.parse(r.columns_json); const data = JSON.parse(r.data_json || '{}'); const dk = dueKey(cols);
    return { id: r.id, sheet_id: r.sheet_id, sheet_name: r.sheet_name, project_code: r.project_code, title: String(data[titleKey(cols)] || `Row ${r.seq}`),
      status: r.status, due: dk ? parseDate(data[dk]) : null, statuses: JSON.parse(r.statuses_json), has_status: !!keyOf(cols, 'status') };
  });
}
router.get('/my/followups', h(async (req, res) => res.json(await db.read((c) => myFollowups(c, req.user.id)))));
router.post('/sheetrows/:rid/status', h(async (req, res) => {
  const me = req.user;
  await db.tx(async (c) => {
    const r = await c.one('SELECT * FROM sheet_rows WHERE id = :id', { id: int(req.params.rid) });
    if (!r) throw notFound();
    const s = await getSheet(c, r.sheet_id);
    if (r.assignee_id !== me.id && !canEdit(me, s)) throw forbidden('Only the person the row is assigned to (or the PM) can update it.');
    const sk = keyOf(s.cols, 'status');
    if (!sk) throw bad('This sheet has no status column.');
    const st = String(req.body.status || '').trim().slice(0, 60);
    if (!st) throw bad('Choose a status.');
    const old = JSON.parse(r.data_json || '{}');
    const data = { ...old, [sk]: st };
    const rk = s.cols.find((x) => x.type === 'longtext' && /remark|comment|update|note/i.test(x.label));
    if (rk && str(req.body.note, 1000)) data[rk.key] = `${old[rk.key] ? `${old[rk.key]}\n` : ''}${W.istToday()} ${me.name}: ${str(req.body.note, 1000)}`.slice(-4000);
    await syncRow(c, me, s, r.id, data, old);
    await touch(c, s.id);
    if (s.pm_id && s.pm_id !== me.id) await U.notify(c, me, [s.pm_id], `${me.name} set "${String(data[titleKey(s.cols)] || `row ${r.seq}`).slice(0, 60)}" to ${st} in ${s.name}`, `/sheets/${s.id}`);
  });
  res.json({ ok: true });
}));

module.exports = { router, isDone, parseDate, guessType, parseCsv, myFollowups };
