/* My Work (tasks), My Timesheet, Reports, the project Tasks tab and client Divisions. */
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api';
import { useAuth } from '../components/Layout';
import { Icon, Badge, Prio, Due, Empty, Field, Loading, ErrorBox, useApi, useToast, fmtDate } from '../components/ui';

export const WSTATUS = { NEW: ['Open', 'gray'], IN_PROGRESS: ['In progress', 'blue'], ON_HOLD: ['On hold', 'amber'], COMPLETED: ['Completed', 'green'],
  CANCELLED: ['Cancelled', 'red'], AWAITING_PICKUP: ['In team queue', 'amber'], PENDING_PM: ['Awaiting PM', 'purple'] };
const MINE = ['NEW', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED'];
const ALL = ['NEW', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED'];
const h2 = (n) => (Math.round(Number(n || 0) * 100) / 100).toString();

function StatusSelect({ task, manager, onDone }) {
  const toast = useToast();
  const opts = manager ? ALL : MINE;
  const change = async (e) => {
    try { await api.post(`/tasks/${task.id}/status`, { status: e.target.value }); toast(`${task.code}: ${WSTATUS[e.target.value][0]}`); onDone(); } catch (x) { toast(x.message, 'danger'); }
  };
  return <select className="mini-select" value={task.status} onChange={change}>{opts.includes(task.status) ? null : <option value={task.status}>{(WSTATUS[task.status] || [task.status])[0]}</option>}
    {opts.map((s) => <option key={s} value={s}>{WSTATUS[s][0]}</option>)}</select>;
}

/* ------------------------------------------------------------------ My Work */
export function MyWork() {
  const { data, error, reload } = useApi('/my/tasks');
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const open = data.filter((t) => t.status !== 'COMPLETED');
  const done = data.filter((t) => t.status === 'COMPLETED');
  const row = (t) => <tr key={t.id}>
    <td><b>{t.title}</b><div className="small muted">{t.code}</div></td>
    <td><Link to={`/projects/${t.project_id}`}>{t.project_name}</Link><div className="small muted">{t.client_name}{t.division_name ? ` · ${t.division_name}` : ''}</div></td>
    <td><Prio p={t.priority} /></td><td><Due d={t.due_date} done={t.status === 'COMPLETED'} /></td>
    <td className="num">{h2(t.hours_logged)}{t.est_hours ? <span className="muted"> / {h2(t.est_hours)}</span> : null} h</td>
    <td><StatusSelect task={t} onDone={reload} /></td></tr>;
  return <>
    <div className="page-head"><div><h1>My Work</h1><div className="sub">{open.length} open task{open.length === 1 ? '' : 's'} · record your hours every working day</div></div>
      <div className="actions"><Link className="btn primary" to="/timesheet"><Icon n="clock" sm /> Fill today's timesheet</Link></div></div>
    <div className="card"><div className="card-h"><h2><Icon n="list" /> Open tasks</h2></div>
      {open.length ? <table className="t"><thead><tr><th>Task</th><th>Project</th><th>Priority</th><th>Due</th><th>Hours</th><th>Status</th></tr></thead><tbody>{open.map(row)}</tbody></table>
        : <div className="card-b"><Empty icon="check">No open tasks. Your project manager assigns tasks from the project's Tasks tab.</Empty></div>}</div>
    {done.length > 0 && <div className="card" style={{ marginTop: 16 }}><div className="card-h"><h3>Completed in the last 14 days</h3></div>
      <table className="t"><tbody>{done.map(row)}</tbody></table></div>}
  </>;
}

/* ------------------------------------------------------------------ Timesheet */
export function Timesheet() {
  const [sp, setSp] = useSearchParams();
  const toast = useToast();
  const date = sp.get('date') || '';
  const { data, error, reload } = useApi('/timesheet' + qs({ date }), [date]);
  const [vals, setVals] = useState({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!data) return;
    const v = {};
    for (const t of data.tasks) v[t.id] = { hours: '', note: '' };
    for (const e of data.entries) if (e.task_id) v[e.task_id] = { hours: String(Number(e.hours)), note: e.note || '' };
    setVals(v);
  }, [data]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const total = Object.values(vals).reduce((a, v) => a + (Number(v.hours) || 0), 0);
  const set = (id, k) => (e) => setVals({ ...vals, [id]: { ...vals[id], [k]: e.target.value } });
  const save = async () => {
    setBusy(true);
    try {
      const entries = Object.entries(vals).filter(([, v]) => Number(v.hours) > 0).map(([task_id, v]) => ({ task_id: Number(task_id), hours: Number(v.hours), note: v.note }));
      const r = await api.put('/timesheet', { date: data.date, entries });
      toast(`Saved ${h2(r.total)} h for ${data.label}.`); reload();
    } catch (x) { toast(x.message, 'danger'); } finally { setBusy(false); }
  };
  const ro = !data.editable;
  return <>
    <div className="page-head"><div><h1>My Timesheet</h1>
      <div className="sub">Hours per task. You can fill today, yesterday and the last working day. Monday-Friday: a reminder at 5:30 PM, and your reporting manager is told the next morning if a day is empty. Saturday is optional.</div></div></div>
    <div className="grid g-main">
      <div className="card">
        <div className="card-h"><h2><Icon n="clock" /> {data.label}{!data.working && <span className="badge b-gray nodot" style={{ marginLeft: 8 }}>Not a working day</span>}</h2>
          <div className="seg-mini">{data.editable_dates.map((d) => <button key={d} type="button" className={`btn sm ${d === data.date ? 'navy' : 'ghost'}`} onClick={() => setSp(d === data.editable_dates[0] ? {} : { date: d })}>
            {d === data.editable_dates[0] ? 'Today' : data.days.find((x) => x.date === d)?.label || d}</button>)}</div></div>
        {ro && <div className="card-b"><div className="note o"><Icon n="key" sm /> This day can no longer be changed.</div></div>}
        {data.tasks.length ? <table className="t ts-table"><thead><tr><th>Task</th><th style={{ width: 110 }}>Hours</th><th>What I did</th></tr></thead>
          <tbody>{data.tasks.map((t) => <tr key={t.id}>
            <td><b>{t.title}</b><div className="small muted">{t.project_code} · {t.client_name}{t.division_name ? ` · ${t.division_name}` : ''}</div>
              <div className="small"><Badge map={WSTATUS} v={t.status} /></div></td>
            <td><input type="number" min="0" max="16" step="0.25" placeholder="0" disabled={ro} value={(vals[t.id] || {}).hours || ''} onChange={set(t.id, 'hours')} /></td>
            <td><input type="text" maxLength={1000} placeholder="Short note (optional)" disabled={ro} value={(vals[t.id] || {}).note || ''} onChange={set(t.id, 'note')} /></td>
          </tr>)}</tbody></table>
          : <div className="card-b"><Empty icon="list">You have no open tasks. Ask your project manager to assign your work as tasks.</Empty></div>}
        <div className="card-b bulk-foot"><div><b>Total: {h2(total)} h</b>{total > 24 && <span className="err-list"> - more than 24 hours</span>}</div>
          {!ro && data.tasks.length > 0 && <button type="button" className="btn primary" disabled={busy || total > 24} onClick={save}><Icon n="check" sm /> {busy ? 'Saving…' : 'Save timesheet'}</button>}</div>
      </div>
      <div className="card"><div className="card-h"><h3>Last 14 days</h3></div>
        <table className="t"><tbody>{data.days.map((d) => <tr key={d.date} className={d.date === data.date ? 'sel' : ''}>
          <td>{d.editable ? <a href="#d" onClick={(e) => { e.preventDefault(); setSp(d.date === data.editable_dates[0] ? {} : { date: d.date }); }}>{d.label}</a> : d.label}</td>
          <td className="num">{d.hours ? `${h2(d.hours)} h` : d.working ? <span className="badge b-red nodot">Missing</span> : <span className="muted">—</span>}</td></tr>)}</tbody></table>
      </div>
    </div>
  </>;
}

/* ------------------------------------------------------------------ Reports */
export function Reports() {
  const { user } = useAuth();
  const [sp, setSp] = useSearchParams();
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ from: `${today.slice(0, 7)}-01`, to: today, client_id: '', division_id: '', project_id: '', user_id: '' });
  const tab = sp.get('tab') || 'person';
  const manager = ['MD', 'AMD', 'HR', 'PM'].includes(user.role);
  const q = qs(f);
  const { data, error } = useApi('/reports/hours' + q, [q]);
  const { data: comp } = useApi(manager && tab === 'compliance' ? '/reports/compliance' + qs({ from: f.from, to: f.to }) : null, [f.from, f.to, tab]);
  const { data: clients } = useApi('/clients');
  const { data: divisions } = useApi(f.client_id ? `/clients/${f.client_id}/divisions` : null, [f.client_id]);
  const { data: projects } = useApi('/projects');
  const { data: people } = useApi('/people');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value, ...(k === 'client_id' ? { division_id: '', project_id: '' } : {}) });
  const tabs = [['person', 'By person'], ['project', 'By project'], ['client', 'By client & division'], ['task', 'By task'], ['detail', 'Detail'], ...(manager ? [['compliance', 'Timesheet compliance']] : [])];
  const projList = useMemo(() => (projects || []).filter((p) => (!f.client_id || String(p.client_id) === f.client_id) && (!f.division_id || String(p.division_id) === f.division_id)), [projects, f.client_id, f.division_id]);
  if (error) return <ErrorBox error={error} />;
  const T = ({ cols, rows }) => rows && rows.length ? <table className="t"><thead><tr>{cols.map(([h]) => <th key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}>{cols.map(([h, k, fn]) => <td key={h} className={k === 'hours' ? 'num' : ''}>{fn ? fn(r) : (r[k] ?? '—')}</td>)}</tr>)}</tbody></table>
    : <div className="card-b"><Empty icon="info">No hours recorded for these filters.</Empty></div>;
  return <>
    <div className="page-head"><div><h1>Reports</h1><div className="sub">Who worked on what, and for how long{data ? ` · showing ${data.scope}` : ''}</div></div>
      <div className="actions"><a className="btn primary" href={`/api/reports/hours.xlsx${q}`}><Icon n="download" sm /> Download Excel</a></div></div>
    <div className="card"><div className="card-b form filters">
      <div className="row r6">
        <Field label="From"><input type="date" value={f.from} onChange={set('from')} /></Field>
        <Field label="To"><input type="date" value={f.to} onChange={set('to')} /></Field>
        <Field label="Client"><select value={f.client_id} onChange={set('client_id')}><option value="">All clients</option>{(clients || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Division"><select value={f.division_id} onChange={set('division_id')} disabled={!f.client_id}><option value="">{f.client_id ? 'Whole client' : '—'}</option>{(divisions || []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
        <Field label="Project"><select value={f.project_id} onChange={set('project_id')}><option value="">All projects</option>{projList.map((p) => <option key={p.id} value={p.id}>{p.code}</option>)}</select></Field>
        {manager && <Field label="Person"><select value={f.user_id} onChange={set('user_id')}><option value="">Everyone</option>{(people || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
      </div></div></div>
    {data && <div className="grid g4" style={{ margin: '16px 0' }}>
      <div className="card kpi"><div className="card-b"><small>Total hours</small><b>{h2(data.total)}</b></div></div>
      <div className="card kpi"><div className="card-b"><small>People</small><b>{data.by_person.length}</b></div></div>
      <div className="card kpi"><div className="card-b"><small>Projects</small><b>{data.by_project.length}</b></div></div>
      <div className="card kpi"><div className="card-b"><small>Entries</small><b>{data.detail_total}</b></div></div></div>}
    <div className="tabs">{tabs.map(([k, l]) => <a key={k} className={tab === k ? 'active' : ''} onClick={() => setSp({ tab: k })}>{l}</a>)}</div>
    <div className="card">{!data ? <Loading /> : <>
      {tab === 'person' && <T rows={data.by_person} cols={[['Person', 'person'], ['Emp code', 'employee_code'], ['Role', 'role_code'], ['Hours', 'hours'], ['Days', 'days'], ['Projects', 'projects']]} />}
      {tab === 'project' && <T rows={data.by_project} cols={[['Project', 'project_code', (r) => <Link to={`/projects/${r.project_id}`}>{r.project_code}</Link>], ['Name', 'project_name'], ['Client', 'client_name'], ['Division', 'division_name'], ['PM', 'pm_name'], ['Hours', 'hours'], ['People', 'people']]} />}
      {tab === 'client' && <T rows={data.by_client} cols={[['Client', 'client_name'], ['Division', 'division_name'], ['Hours', 'hours'], ['Projects', 'projects'], ['People', 'people']]} />}
      {tab === 'task' && <T rows={data.by_task} cols={[['Task', 'task_code'], ['Title', 'task_title'], ['Status', 'task_status', (r) => <Badge map={WSTATUS} v={r.task_status} />], ['Person', 'person'], ['Hours', 'hours'], ['Days', 'days']]} />}
      {tab === 'detail' && <><T rows={data.detail} cols={[['Date', 'work_date', (r) => fmtDate(r.work_date)], ['Person', 'person'], ['Project', 'project_code'], ['Task', 'task_title'], ['Hours', 'hours'], ['Note', 'note']]} />
        {data.detail_total > data.detail.length && <div className="card-b muted small">Showing the latest {data.detail.length} of {data.detail_total} entries - download Excel for all.</div>}</>}
      {tab === 'compliance' && (!comp ? <Loading /> : <T rows={comp.rows} cols={[['Person', 'person'], ['Manager', 'manager'], ['Working days', 'working_days'], ['Filled', 'filled_days'],
        ['Missed', 'missed_days', (r) => (r.missed_days ? <span className="badge b-red nodot">{r.missed_days}</span> : <span className="badge b-green nodot">0</span>)],
        ['Missed dates', 'missed', (r) => <span className="small">{r.missed.slice(0, 6).map((d) => fmtDate(d)).join(', ')}{r.missed.length > 6 ? ` +${r.missed.length - 6} more` : ''}</span>], ['Hours', 'hours']]} />)}
    </>}</div>
  </>;
}

/* ------------------------------------------------------------------ Project Tasks tab */
const EMPTY_TASK = { title: '', assignee_id: '', due_date: '', est_hours: '', priority: 'Medium', description: '' };
export function ProjectTasks({ project }) {
  const toast = useToast();
  const { data, error, reload } = useApi(`/projects/${project.id}/tasks`);
  const { data: people } = useApi('/people');
  const [form, setForm] = useState(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const save = async (e) => {
    e.preventDefault();
    try {
      if (form.id) await api.put(`/tasks/${form.id}`, form); else await api.post(`/projects/${project.id}/tasks`, form);
      toast(form.id ? 'Task saved.' : 'Task added.'); setForm(null); reload();
    } catch (x) { toast(x.message, 'danger'); }
  };
  return <div className="card">
    <div className="card-h"><h2><Icon n="list" /> Tasks <span className="muted small">({data.tasks.length})</span></h2>
      {data.can_manage && !form && <button type="button" className="btn primary sm" onClick={() => setForm({ ...EMPTY_TASK })}><Icon n="plus" sm /> Add task</button>}</div>
    {form && <form className="card-b form task-form" onSubmit={save}>
      <div className="row"><Field label="Task" req><input type="text" required maxLength={200} value={form.title} onChange={set('title')} placeholder="e.g. Rate API integration" /></Field>
        <Field label="Assign to"><select value={form.assignee_id || ''} onChange={set('assignee_id')}><option value="">— Not assigned —</option>{(people || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field></div>
      <div className="row r3"><Field label="Due date"><input type="date" value={form.due_date || ''} onChange={set('due_date')} /></Field>
        <Field label="Estimated hours"><input type="number" min="0" step="0.5" value={form.est_hours ?? ''} onChange={set('est_hours')} /></Field>
        <Field label="Priority"><select value={form.priority} onChange={set('priority')}>{['Low', 'Medium', 'High', 'Critical'].map((p) => <option key={p}>{p}</option>)}</select></Field></div>
      <Field label="Details"><textarea rows={3} value={form.description || ''} onChange={set('description')} /></Field>
      <div className="actions"><button className="btn primary"><Icon n="check" sm /> {form.id ? 'Save task' : 'Add task'}</button><button type="button" className="btn ghost" onClick={() => setForm(null)}>Cancel</button></div>
    </form>}
    {data.tasks.length ? <table className="t"><thead><tr><th>Task</th><th>Assignee</th><th>Due</th><th>Hours</th><th>Status</th>{data.can_manage && <th />}</tr></thead>
      <tbody>{data.tasks.map((t) => <tr key={t.id}>
        <td><b>{t.title}</b><div className="small muted">{t.code}</div></td><td>{t.assignee_name || <span className="muted">Not assigned</span>}</td>
        <td><Due d={t.due_date} done={t.status === 'COMPLETED'} /></td>
        <td className="num">{h2(t.hours_logged)}{t.est_hours ? <span className="muted"> / {h2(t.est_hours)}</span> : null} h</td>
        <td>{data.can_manage ? <StatusSelect task={t} manager onDone={reload} /> : <Badge map={WSTATUS} v={t.status} />}</td>
        {data.can_manage && <td><button type="button" className="btn ghost sm" onClick={() => setForm({ ...t, assignee_id: t.assignee_id || '', est_hours: t.est_hours ?? '' })}><Icon n="edit" sm /></button></td>}
      </tr>)}</tbody></table>
      : !form && <div className="card-b"><Empty icon="list">No tasks yet.{data.can_manage ? ' Add tasks and assign them - people record their hours against them every day.' : ''}</Empty></div>}
  </div>;
}

/* ------------------------------------------------------------------ Client divisions */
export function Divisions({ clientId, canEdit }) {
  const toast = useToast();
  const { data, reload } = useApi(`/clients/${clientId}/divisions`);
  const [name, setName] = useState('');
  const add = async (e) => {
    e.preventDefault();
    try { await api.post(`/clients/${clientId}/divisions`, { name }); setName(''); toast('Division added.'); reload(); } catch (x) { toast(x.message, 'danger'); }
  };
  const toggle = async (d) => {
    try { await api.put(`/divisions/${d.id}`, { name: d.name, code: d.code, is_active: !Number(d.is_active) }); reload(); } catch (x) { toast(x.message, 'danger'); }
  };
  return <div className="card"><div className="card-h"><h3><Icon n="layers" /> Divisions</h3></div><div className="card-b">
    {data && data.length ? <ul className="div-list">{data.map((d) => <li key={d.id} className={Number(d.is_active) ? '' : 'off'}>
      <span><b>{d.name}</b> <span className="muted small">{d.projects} project{Number(d.projects) === 1 ? '' : 's'}</span></span>
      {canEdit && <button type="button" className="btn ghost sm" onClick={() => toggle(d)}>{Number(d.is_active) ? 'Deactivate' : 'Activate'}</button>}</li>)}</ul>
      : <p className="muted small">No divisions. Projects are reported for the whole client.</p>}
    {canEdit && <form className="div-add" onSubmit={add}><input type="text" required maxLength={120} placeholder="New division, e.g. Watches" value={name} onChange={(e) => setName(e.target.value)} />
      <button className="btn navy sm"><Icon n="plus" sm /> Add</button></form>}
  </div></div>;
}
