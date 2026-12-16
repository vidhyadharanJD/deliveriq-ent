/* Follow-up sheets: list (+ new blank / import from Excel or CSV), the editable grid, and a project tab. */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { Icon, Empty, Field, Loading, ErrorBox, useApi, useToast, fmtDate, ago } from '../components/ui';
import { Modal } from './Tasks';
import { Timeline } from './Dashboard';

const TYPE_LABEL = { text: 'Text', longtext: 'Long text', number: 'Number', date: 'Date', status: 'Status', person: 'Person' };
export function statusColor(s) {
  const v = String(s || '').toLowerCase();
  if (/^(done|completed?|closed|resolved|fixed|delivered|live|signed ?off|finished|ok|yes)$/.test(v)) return 'green';
  if (/block|stuck|issue|fail|reject|risk|delay/.test(v)) return 'red';
  if (/hold|wait|pending|review/.test(v)) return 'amber';
  if (/progress|ongoing|started|wip|dev|test/.test(v)) return 'blue';
  if (/cancel|n\/?a|not required/.test(v)) return 'gray';
  return 'gray';
}
const SBadge = ({ s }) => (s ? <span className={`badge nodot b-${statusColor(s)}`}>{s}</span> : <span className="muted">—</span>);

async function upload(path, file) {
  const r = await fetch(`/api${path}`, { method: 'POST', body: file, credentials: 'same-origin', headers: { 'X-DIQ': '1', 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Upload failed (${r.status})`);
  return j;
}

/* ------------------------------------------------------------------ create: blank or import wizard */
function NewSheet({ projects, projectId, onClose }) {
  const nav = useNavigate(); const toast = useToast();
  const [pid, setPid] = useState(projectId ? String(projectId) : '');
  const [name, setName] = useState('');
  const [file, setFile] = useState(null);
  const [pv, setPv] = useState(null);
  const [ws, setWs] = useState(0);
  const [cols, setCols] = useState([]);
  const [busy, setBusy] = useState(false);
  const book = pv && pv.books[ws];
  const pick = (b) => setCols(b.headers.map((label, index) => ({ index, label, type: b.guesses[index], include: true })));
  const preview = async (f) => {
    if (!pid) { toast('Choose the project first.', 'danger'); return; }
    setBusy(true);
    try { const r = await upload(`/projects/${pid}/sheets/preview`, f); setFile(f); setPv(r); setWs(0); pick(r.books[0]); if (!name) setName(/^sheet\d*$/i.test(r.books[0].name) ? f.name.replace(/\.[^.]+$/, '') : r.books[0].name); } catch (x) { toast(x.message, 'danger'); } finally { setBusy(false); }
  };
  const reheader = async (hdr) => {
    setBusy(true);
    try { const r = await upload(`/projects/${pid}/sheets/preview?ws=${ws}&header=${hdr}`, file); setPv(r); pick(r.books[ws]); } catch (x) { toast(x.message, 'danger'); } finally { setBusy(false); }
  };
  const create = async () => {
    setBusy(true);
    try {
      if (!file) { const r = await api.post(`/projects/${pid}/sheets`, { name }); nav(`/sheets/${r.id}`); return; }
      const cfg = { ws, header: book.header_row, name, columns: cols };
      const r = await upload(`/projects/${pid}/sheets/import?cfg=${encodeURIComponent(JSON.stringify(cfg))}`, file);
      toast(`Sheet created with ${r.rows} rows.`); nav(`/sheets/${r.id}`);
    } catch (x) { toast(x.message, 'danger'); } finally { setBusy(false); }
  };
  return <Modal wide title="New follow-up sheet" onClose={onClose}><div className="card-b form">
    <div className="row"><Field label="Project" req><select value={pid} onChange={(e) => setPid(e.target.value)} disabled={!!pv}><option value="">Choose…</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></Field>
      <Field label="Sheet name"><input type="text" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. UAT tracker" /></Field></div>
    {!pv && <><Field label="Import from Excel / CSV (optional)" hint="Your client's tracker - .xlsx or .csv, up to 10 MB / 2000 rows. Leave empty for a blank tracker."><input type="file" accept=".xlsx,.xlsm,.csv" disabled={busy} onChange={(e) => e.target.files[0] && preview(e.target.files[0])} /></Field></>}
    {book && <>
      {pv.books.length > 1 && <Field label="Worksheet"><select value={ws} onChange={(e) => { const i = Number(e.target.value); setWs(i); pick(pv.books[i]); }}>{pv.books.map((b) => <option key={b.index} value={b.index}>{b.name} ({b.rows} rows)</option>)}</select></Field>}
      <Field label="Header row" hint="The row with the column names"><select value={book.header_row} onChange={(e) => reheader(e.target.value)}>{book.top.map((r, i) => <option key={i} value={i}>Row {i + 1}: {r.filter(Boolean).slice(0, 4).join(' | ').slice(0, 70)}</option>)}</select></Field>
      <div className="table-wrap"><table className="t"><thead><tr><th>Use</th><th>Column</th><th>Type</th><th>Example</th></tr></thead>
        <tbody>{cols.map((c, i) => <tr key={c.index}><td><input type="checkbox" checked={c.include} onChange={(e) => setCols(cols.map((x, j) => (j === i ? { ...x, include: e.target.checked } : x)))} /></td>
          <td><input type="text" maxLength={80} value={c.label} onChange={(e) => setCols(cols.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} /></td>
          <td><select style={{ minWidth: 120 }} value={c.type} onChange={(e) => setCols(cols.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)))}>{pv.types.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</select></td>
          <td className="small muted ellip">{book.sample.map((r) => r[c.index]).filter(Boolean).slice(0, 2).join(' · ')}</td></tr>)}</tbody></table></div>
      <div className="small muted">{book.rows} rows will be imported.{book.unmatched.length ? ` Not matched to a DeliverIQ user (kept as text): ${book.unmatched.slice(0, 8).join(', ')}${book.unmatched.length > 8 ? '…' : ''}` : ''}</div>
    </>}
    <div className="actions" style={{ marginTop: 12 }}><button type="button" className="btn primary" disabled={busy || !pid} onClick={create}><Icon n="check" sm /> {busy ? 'Working…' : file ? 'Import sheet' : 'Create blank sheet'}</button>
      <button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
  </div></Modal>;
}

/* ------------------------------------------------------------------ list */
function SheetTable({ sheets }) {
  return sheets.length ? <table className="t"><thead><tr><th>Sheet</th><th>Project</th><th>Progress</th><th>Assigned rows</th><th>Updated</th></tr></thead>
    <tbody>{sheets.map((s) => <tr key={s.id}><td><Link to={`/sheets/${s.id}`}><b>{s.name}</b></Link>{s.source_file && <div className="small muted">from {s.source_file}</div>}</td>
      <td>{s.project_code}<div className="small muted">{s.client_name}</div></td>
      <td style={{ minWidth: 160 }}><div className="prog-row"><div className={`progress ${s.pct === 100 ? 'green' : ''}`} style={{ flex: 1 }}><span style={{ width: `${s.pct}%` }} /></div><small>{s.done}/{s.total}</small></div></td>
      <td>{s.assigned}</td><td className="small">{ago(s.updated_at)}</td></tr>)}</tbody></table>
    : <div className="card-b"><Empty icon="sheet">No follow-up sheets yet. Import a client's Excel tracker or start a blank one.</Empty></div>;
}
export function SheetList() {
  const { data, error } = useApi('/sheets');
  const [nw, setNw] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return <>
    <div className="page-head"><div><h1>Follow-up Sheets</h1><div className="sub">Client trackers (UAT lists, issue logs, go-live plans) kept inside the project - owners update their rows from My Work.</div></div>
      {data.projects.length > 0 && <div className="actions"><button type="button" className="btn primary" onClick={() => setNw(true)}><Icon n="plus" sm /> New sheet</button></div>}</div>
    <div className="card"><SheetTable sheets={data.sheets} /></div>
    {nw && <NewSheet projects={data.projects} onClose={() => setNw(false)} />}
  </>;
}
export function ProjectSheets({ project }) {
  const { data, error } = useApi(`/sheets?project_id=${project.id}`);
  const [nw, setNw] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const can = data.projects.some((p) => p.id === project.id);
  return <div className="card"><div className="card-h"><h2><Icon n="sheet" /> Follow-up sheets</h2>{can && <button type="button" className="btn primary sm" onClick={() => setNw(true)}><Icon n="plus" sm /> New sheet</button>}</div>
    <SheetTable sheets={data.sheets} />{nw && <NewSheet projects={data.projects} projectId={project.id} onClose={() => setNw(false)} />}</div>;
}

/* ------------------------------------------------------------------ the grid */
function Cell({ col, value, users, statuses, edit, onSave }) {
  const [v, setV] = useState(value || '');
  useEffect(() => setV(value || ''), [value]);
  const save = (x) => { if ((x ?? v) !== (value || '')) onSave(x ?? v); };
  if (!edit) {
    if (col.type === 'person') return <span>{users[String(value || '').slice(2)] || value || ''}</span>;
    if (col.type === 'status') return <SBadge s={value} />;
    if (col.type === 'date') return <span>{/^\d{4}-\d{2}-\d{2}$/.test(value || '') ? fmtDate(value) : value}</span>;
    return <span className="pre">{value}</span>;
  }
  if (col.type === 'status') return <select className={`cell sel b-${statusColor(v)}`} value={v} onChange={(e) => { setV(e.target.value); save(e.target.value); }}><option value="" />{[...new Set([...statuses, ...(v ? [v] : [])])].map((s) => <option key={s}>{s}</option>)}</select>;
  if (col.type === 'person') {
    const isUser = /^u:\d+$/.test(v);
    return <select className="cell" value={isUser ? v : v ? '_t' : ''} onChange={(e) => { setV(e.target.value); save(e.target.value); }}><option value="">—</option>{!isUser && v && <option value="_t">{v}</option>}
      {Object.entries(users).map(([id, n]) => <option key={id} value={`u:${id}`}>{n}</option>)}</select>;
  }
  if (col.type === 'date') return <input className="cell" type="date" value={/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''} title={v} onChange={(e) => { setV(e.target.value); save(e.target.value); }} />;
  if (col.type === 'longtext') return <textarea className="cell" rows={1} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => save()} />;
  return <input className="cell" type={col.type === 'number' ? 'text' : 'text'} inputMode={col.type === 'number' ? 'decimal' : undefined} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => save()} onKeyDown={(e) => e.key === 'Enter' && e.target.blur()} />;
}

export function SheetView() {
  const { id } = useParams();
  const nav = useNavigate(); const toast = useToast();
  const { data, error, reload } = useApi(`/sheets/${id}`, [id]);
  const [rows, setRows] = useState(null);
  const [tasks, setTasks] = useState({});
  const [sel, setSel] = useState(new Set());
  const [filter, setFilter] = useState({ q: '', status: '', person: '' });
  const [schema, setSchema] = useState(null);
  const [bulkVal, setBulkVal] = useState('');
  const topRef = useRef(null);
  useEffect(() => { if (data) { setRows(data.rows); setTasks(data.tasks); setSel(new Set()); } }, [data]);
  if (error) return <ErrorBox error={error} />;
  if (!data || !rows) return <Loading />;
  const s = data.sheet; const cols = s.cols; const k = data.keys; const edit = data.can_edit;
  const users = Object.fromEntries(data.users.map((u) => [u.id, u.name]));
  const run = async (fn, msg) => { try { const r = await fn(); if (msg) toast(msg); return r; } catch (x) { toast(x.message, 'danger'); return null; } };
  const saveCell = (r, key) => async (val) => {
    const out = await run(() => api.put(`/sheets/${s.id}/rows/${r.id}`, { values: { [key]: val } }));
    if (out) setRows((rs) => rs.map((x) => (x.id === r.id ? out.row : x)));
  };
  const bulk = async (action, value) => {
    const out = await run(() => api.post(`/sheets/${s.id}/bulk`, { ids: [...sel], action, value }), action === 'task' ? null : 'Done.');
    if (out) { setRows(out.rows); setTasks(out.tasks); setSel(new Set()); if (action === 'task') toast(`${out.created} task${out.created === 1 ? '' : 's'} created.`); }
  };
  const shown = rows.filter((r) => (!filter.q || Object.values(r.data).join(' ').toLowerCase().includes(filter.q.toLowerCase()))
    && (!filter.status || (filter.status === '_open' ? statusColor(r.status) !== 'green' : r.status === filter.status))
    && (!filter.person || String(r.assignee_id || '') === filter.person));
  const done = rows.filter((r) => statusColor(r.status) === 'green').length;
  const overdue = (r) => k.due && /^\d{4}-\d{2}-\d{2}$/.test(r.data[k.due] || '') && r.data[k.due] < data.today && statusColor(r.status) !== 'green';
  return <>
    <div className="page-head" ref={topRef}><div><div className="small muted"><Link to={`/projects/${s.project_id}`}>{s.project_code} · {s.project_name}</Link> · {s.client_name}</div><h1>{s.name}</h1>
      <div className="sub">{done}/{rows.length} done{s.source_file ? ` · imported from ${s.source_file}` : ''} · updated {ago(s.updated_at)}</div></div>
      <div className="actions"><a className="btn ghost" href={`/api/sheets/${s.id}/export`}><Icon n="download" sm /> Excel</a>
        {edit && <button type="button" className="btn ghost" onClick={() => setSchema({ name: s.name, cols: cols.map((c) => ({ ...c })), statuses: s.statuses.join('\n') })}><Icon n="edit" sm /> Columns</button>}
        {edit && <button type="button" className="btn ghost" onClick={async () => { if (window.confirm(`Delete the sheet "${s.name}" and all its rows?`)) { const r = await run(() => api.del(`/sheets/${s.id}`), 'Sheet deleted.'); if (r) nav('/sheets'); } }}><Icon n="trash" sm /></button>}</div></div>
    <div className="card">
      <div className="card-b sheet-bar">
        <input type="search" placeholder="Search rows" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
        {k.status && <select value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}><option value="">All statuses</option><option value="_open">Not done</option>{s.statuses.map((x) => <option key={x}>{x}</option>)}</select>}
        {k.person && <select value={filter.person} onChange={(e) => setFilter({ ...filter, person: e.target.value })}><option value="">Everyone</option>{[...new Set(rows.map((r) => r.assignee_id).filter(Boolean))].map((u) => <option key={u} value={u}>{users[u]}</option>)}</select>}
        <span className="muted small">{shown.length} rows</span>
        {edit && sel.size > 0 && <span className="bulk">{sel.size} selected:
          {k.status && <select value={bulkVal} onChange={(e) => { setBulkVal(''); if (e.target.value) bulk('status', e.target.value); }}><option value="">Set status…</option>{s.statuses.map((x) => <option key={x}>{x}</option>)}</select>}
          {k.person && <select value="" onChange={(e) => bulk('assign', e.target.value)}><option value="">Assign to…</option>{data.users.map((u) => <option key={u.id} value={`u:${u.id}`}>{u.name}</option>)}</select>}
          <button type="button" className="btn ghost sm" onClick={() => bulk('task')}>Make tasks</button>
          <button type="button" className="btn ghost sm" onClick={() => bulk('delete')}><Icon n="trash" sm /> Delete</button></span>}
      </div>
      <div className="table-wrap sheet-wrap"><table className="t sheet">
        <thead><tr>{edit && <th style={{ width: 28 }}><input type="checkbox" checked={shown.length > 0 && shown.every((r) => sel.has(r.id))} onChange={(e) => setSel(e.target.checked ? new Set(shown.map((r) => r.id)) : new Set())} /></th>}
          <th style={{ width: 34 }}>#</th>{cols.map((c) => <th key={c.key} className={`ct-${c.type}`}>{c.label}</th>)}<th>Task</th>{edit && <th />}</tr></thead>
        <tbody>{shown.map((r, i) => <tr key={r.id} className={overdue(r) ? 'late' : ''}>
          {edit && <td><input type="checkbox" checked={sel.has(r.id)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(r.id); else n.delete(r.id); setSel(n); }} /></td>}
          <td className="muted small">{i + 1}</td>
          {cols.map((c) => <td key={c.key} className={`ct-${c.type}`}><Cell col={c} value={r.data[c.key]} users={users} statuses={s.statuses} edit={edit} onSave={saveCell(r, c.key)} /></td>)}
          <td className="small">{r.task_id ? <Link to={`/tasks/${r.task_id}`}>{tasks[r.task_id] || 'task'}</Link> : ''}</td>
          {edit && <td className="row-tools"><button type="button" className="iconbtn" title="Move up" onClick={async () => { const o = await run(() => api.post(`/sheets/${s.id}/move`, { id: r.id, dir: 'up' })); if (o) setRows(o.rows); }}><Icon n="up" sm /></button>
            <button type="button" className="iconbtn" title="Insert a row below" onClick={async () => { const o = await run(() => api.post(`/sheets/${s.id}/rows`, { after: r.id })); if (o) setRows(o.rows); }}><Icon n="plus" sm /></button></td>}
        </tr>)}</tbody></table></div>
      {edit && <div className="card-b"><button type="button" className="btn ghost sm" onClick={async () => { const o = await run(() => api.post(`/sheets/${s.id}/rows`, {})); if (o) setRows(o.rows); }}><Icon n="plus" sm /> Add row</button>
        <span className="muted small" style={{ marginLeft: 10 }}>Changes save as you leave a cell. Overdue rows are tinted.</span></div>}
    </div>
    <div className="card" style={{ marginTop: 16, maxWidth: 900 }}><div className="card-h"><h3><Icon n="activity" /> Recent changes</h3></div><div className="card-b"><Timeline rows={data.activity} /></div></div>
    {schema && <Modal wide title="Columns and statuses" onClose={() => setSchema(null)}><form className="card-b form" onSubmit={async (e) => {
      e.preventDefault();
      const ok = await run(() => api.put(`/sheets/${s.id}/schema`, { name: schema.name, cols: schema.cols, statuses: schema.statuses.split('\n') }), 'Sheet updated.');
      if (ok) { setSchema(null); reload(); }
    }}>
      <Field label="Sheet name"><input type="text" maxLength={120} value={schema.name} onChange={(e) => setSchema({ ...schema, name: e.target.value })} /></Field>
      {schema.cols.map((c, i) => <div key={c.key || `n${i}`} className="cl-item" style={{ gridTemplateColumns: '1fr 150px auto auto auto' }}>
        <input type="text" maxLength={80} value={c.label} onChange={(e) => setSchema({ ...schema, cols: schema.cols.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
        <select value={c.type} onChange={(e) => setSchema({ ...schema, cols: schema.cols.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)) })}>{data.types.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</select>
        <button type="button" className="iconbtn" disabled={i === 0} onClick={() => { const a = [...schema.cols]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; setSchema({ ...schema, cols: a }); }}><Icon n="up" sm /></button>
        <button type="button" className="iconbtn" disabled={i === schema.cols.length - 1} onClick={() => { const a = [...schema.cols]; [a[i + 1], a[i]] = [a[i], a[i + 1]]; setSchema({ ...schema, cols: a }); }}><Icon n="down" sm /></button>
        <button type="button" className="iconbtn" title="Remove column (its data is hidden)" onClick={() => setSchema({ ...schema, cols: schema.cols.filter((_, j) => j !== i) })}><Icon n="trash" sm /></button></div>)}
      <button type="button" className="btn ghost sm" onClick={() => setSchema({ ...schema, cols: [...schema.cols, { label: 'New column', type: 'text' }] })}><Icon n="plus" sm /> Add column</button>
      <Field label="Status values (one per line)" hint="The first status column uses these. Rows with Done / Completed / Closed count as done."><textarea rows={5} value={schema.statuses} onChange={(e) => setSchema({ ...schema, statuses: e.target.value })} /></Field>
      <div className="actions"><button className="btn primary"><Icon n="check" sm /> Save</button><button type="button" className="btn ghost" onClick={() => setSchema(null)}>Cancel</button></div>
    </form></Modal>}
  </>;
}

/* ------------------------------------------------------------------ My Work: my follow-up rows */
export function MyFollowups() {
  const toast = useToast();
  const { data, reload } = useApi('/my/followups');
  if (!data || !data.length) return null;
  const set = async (r, status) => { try { await api.post(`/sheetrows/${r.id}/status`, { status }); toast(`${r.title}: ${status}`); reload(); } catch (x) { toast(x.message, 'danger'); } };
  return <div className="card" id="followups" style={{ marginTop: 16 }}><div className="card-h"><h2><Icon n="sheet" /> My follow-up items ({data.length})</h2></div>
    <table className="t"><thead><tr><th>Item</th><th>Sheet</th><th>Due</th><th>Status</th></tr></thead>
      <tbody>{data.map((r) => <tr key={r.id}><td><b>{r.title}</b></td><td><Link to={`/sheets/${r.sheet_id}`}>{r.sheet_name}</Link><div className="small muted">{r.project_code}</div></td>
        <td>{r.due ? fmtDate(r.due) : '—'}</td>
        <td>{r.has_status ? <select className="mini-select" value={r.status || ''} onChange={(e) => set(r, e.target.value)}><option value="" />{[...new Set([...r.statuses, ...(r.status ? [r.status] : [])])].map((x) => <option key={x}>{x}</option>)}</select> : <SBadge s={r.status} />}</td></tr>)}</tbody></table></div>;
}
