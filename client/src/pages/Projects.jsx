import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api';
import { useAuth, isExec } from '../components/Layout';
import StageEditor, { Chain } from '../components/StageEditor';
import { Icon, Badge, Prio, Progress, Due, Code, Empty, Field, Loading, ErrorBox, PROJECT_STATUS, useApi, useToast, fmtDate, ago, Avatar } from '../components/ui';
import { Kpi, Timeline } from './Dashboard';
import { ProjectTasks, ProjectModules } from './Tasks';
import { ProjectSheets } from './Sheets';

const PRIOS = ['Critical', 'High', 'Medium', 'Low'];

/* ------------------------------------------------------------------ list / pool */
export function ProjectList({ pool }) {
  const { user } = useAuth();
  const [sp, setSp] = useSearchParams();
  const f = { q: sp.get('q') || '', status: sp.get('status') || '', client: sp.get('client') || '' };
  const { data: rows, error, reload } = useApi('/projects' + qs(pool ? { pool: 1 } : f));
  const { data: clients } = useApi('/clients');
  const toast = useToast();
  const set = (k, v) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n); };
  const accept = async (p) => {
    if (!window.confirm(`Accept ${p.code} as its project manager?`)) return;
    try { await api.post(`/projects/${p.id}/accept`); toast('Project accepted. You are now the project manager.'); reload(); } catch (e) { toast(e.message, 'danger'); reload(); }
  };
  if (error) return <ErrorBox error={error} />;
  return <>
    <div className="page-head"><div><h1>{pool ? 'Project Pool' : 'Projects'}</h1>
      <div className="sub">{pool ? 'Projects posted by the MD / AMD without a manager. The first project manager to accept owns it.' : `${rows ? rows.length : '…'} project(s)`}</div></div>
      <div className="actions">{['MD', 'AMD', 'PM'].includes(user.role) && <Link className="btn primary" to="/projects/new"><Icon n="plus" sm /> New project</Link>}</div></div>
    {pool ? <div className="grid g3">
      {!rows ? <Loading /> : rows.length ? rows.map((p) => <div className="card pool-card" key={p.id}>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}><Code>{p.code}</Code><Prio p={p.priority} /></div>
        <h2><Link to={`/projects/${p.id}`}>{p.name}</Link></h2>
        <span className="chip" style={{ width: 'fit-content' }}><Icon n="building" sm /> {p.client_name}</span>
        <p className="muted" style={{ margin: 0 }}>{(p.description || 'No description').slice(0, 180)}</p>
        <dl className="kv" style={{ gridTemplateColumns: '90px 1fr', fontSize: 12.5 }}><dt>Workflow</dt><dd>{p.workflow_name || '—'}</dd>
          <dt>Target</dt><dd><Due d={p.target_date} /></dd><dt>Posted</dt><dd>{p.created_by_name} · {ago(p.created_at)}</dd></dl>
        <div className="actions" style={{ marginTop: 'auto' }}><Link className="btn" to={`/projects/${p.id}`}>Details</Link>
          {user.role === 'PM' && <button className="btn primary" onClick={() => accept(p)}><Icon n="hand" sm /> Accept project</button>}</div>
      </div>) : <div className="card" style={{ gridColumn: '1/-1' }}><Empty icon="layers">The pool is empty — every project has a manager.</Empty></div>}
    </div> : <div className="card">
      <div className="filters">
        <input type="search" placeholder="Search name, code or client" defaultValue={f.q} onKeyDown={(e) => e.key === 'Enter' && set('q', e.target.value)} />
        <select value={f.status} onChange={(e) => set('status', e.target.value)}><option value="">All statuses</option>{Object.entries(PROJECT_STATUS).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select>
        <select value={f.client} onChange={(e) => set('client', e.target.value)}><option value="">All clients</option>{(clients || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        {(f.q || f.status || f.client) && <button className="btn ghost" onClick={() => setSp({})}>Clear</button>}
      </div>
      <div className="table-wrap"><table className="t"><thead><tr><th>Project</th><th>Client</th><th>Project manager</th><th>Priority</th><th>Status</th><th style={{ width: 170 }}>Progress</th><th>Target date</th></tr></thead><tbody>
        {!rows ? <tr><td colSpan={7}><Loading /></td></tr> : rows.length ? rows.map((p) => <tr key={p.id}>
          <td><Code>{p.code}</Code><br /><Link className="title" to={`/projects/${p.id}`}>{p.name}</Link></td><td>{p.client_name}{p.division_name && <div className="small muted">{p.division_name}</div>}</td>
          <td>{p.pm_name ? <span className="prog-row" style={{ gap: 7 }}><Avatar name={p.pm_name} sm />{p.pm_name}</span> : <span className="badge b-amber nodot">Awaiting PM</span>}</td>
          <td><Prio p={p.priority} /></td><td><Badge map={PROJECT_STATUS} v={p.status} /></td>
          <td><Progress p={p.progress} /><small>{p.progress.done}/{p.progress.total} tasks</small></td><td><Due d={p.target_date} done={['COMPLETED', 'CANCELLED'].includes(p.status)} /></td></tr>)
          : <tr><td colSpan={7}><Empty icon="briefcase">No projects found.</Empty></td></tr>}
      </tbody></table></div>
    </div>}
  </>;
}

/* ------------------------------------------------------------------ create / edit */
export function ProjectForm() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const { user } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const { data: clients } = useApi('/clients');
  const { data: teams } = useApi('/teams');
  const { data: workflows } = useApi('/workflows');
  const { data: people } = useApi('/people');
  const [f, setF] = useState({ name: '', client_id: sp.get('client') || '', division_id: '', team_id: '', priority: 'Medium', start_date: '', target_date: '', description: '', objectives: '', scope_notes: '', workflow_id: '', pm_id: '', code: '' });
  const { data: divisions } = useApi(f.client_id ? `/clients/${f.client_id}/divisions` : null, [f.client_id]);
  const [preview, setPreview] = useState('');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  useEffect(() => { if (id) api.get(`/projects/${id}`).then((p) => setF({ ...f, ...Object.fromEntries(Object.keys(f).map((k) => [k, p[k] ?? ''])) })).catch((e) => setErr(e.message)); }, [id]); // eslint-disable-line
  useEffect(() => {
    if (workflows && !f.workflow_id && !id) { const d = workflows.find((w) => w.is_default && w.is_active) || workflows.find((w) => w.is_active); if (d) setF((x) => ({ ...x, workflow_id: String(d.id) })); }
  }, [workflows]); // eslint-disable-line
  useEffect(() => {
    if (id || !f.client_id) { setPreview(''); return undefined; }
    const t = setTimeout(() => api.get('/projects/code-preview' + qs({ client: f.client_id, team: f.team_id, name: f.name, start: f.start_date })).then((r) => setPreview(r.code)).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [f.client_id, f.team_id, f.name, f.start_date, id]);
  const wf = useMemo(() => (workflows || []).find((w) => String(w.id) === String(f.workflow_id)), [workflows, f.workflow_id]);

  const submit = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      if (id) { await api.put(`/projects/${id}`, f); toast('Project saved.'); nav(`/projects/${id}`); }
      else { const r = await api.post('/projects', f); toast(`Project ${r.code} created.`); nav(`/projects/${r.id}`); }
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  const pms = (people || []).filter((p) => p.role_code === 'PM');
  return <>
    <div className="crumbs"><Link to="/projects">Projects</Link> / {id ? f.code : 'New'}</div>
    <div className="page-head"><div><h1>{id ? `Edit ${f.name}` : 'Create a new project'}</h1>
      <div className="sub">{id ? 'Update project details.' : user.role === 'PM' ? 'The project will be created with you as its project manager.' : 'Assign a project manager directly, or leave it blank to post it to the PM pool.'}</div></div></div>
    <form onSubmit={submit} className="grid g-main">
      <div className="stack">
        <div className="card"><div className="card-h"><h2><Icon n="briefcase" /> Project details</h2></div>
          <div className="card-b form">
            {err && <div className="form-error">{err}</div>}
            <div className="row"><Field label="Project name" req><input type="text" required value={f.name} onChange={set('name')} /></Field>
              <Field label="Client" req hint={clients && !clients.length ? 'No clients yet — ask the MD/AMD to add one.' : null}>
                <select required value={f.client_id} onChange={(e) => setF({ ...f, client_id: e.target.value, division_id: '' })}><option value="">Select client…</option>{(clients || []).filter((c) => c.is_active).map((c) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}</select></Field></div>
            {divisions && divisions.length > 0 && <div className="row"><Field label="Division" hint="Reports can show the whole client or one division.">
              <select value={f.division_id || ''} onChange={set('division_id')}><option value="">— Whole client (no division) —</option>
                {divisions.filter((d) => Number(d.is_active) || String(d.id) === String(f.division_id)).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field><div /></div>}
            <div className="row"><Field label="Delivery team"><select value={f.team_id || ''} onChange={set('team_id')}><option value="">— General (GEN) —</option>{(teams || []).map((t) => <option key={t.id} value={t.id}>{t.name} ({t.code})</option>)}</select></Field>
              {id ? <Field label="Project code" hint="Changing team or name later does not change the code."><input type="text" value={f.code} onChange={set('code')} /></Field>
                : <Field label="Project code (automatic)" hint="Client · Team · Project name · Financial year · Sequence"><div className="code-preview">{preview || 'Select client to generate'}</div></Field>}</div>
            <div className="row"><Field label="Start date"><input type="date" value={f.start_date || ''} onChange={set('start_date')} /></Field>
              <Field label="Target date"><input type="date" value={f.target_date || ''} onChange={set('target_date')} /></Field></div>
            <Field label="Priority"><div className="seg">{PRIOS.map((p) => <button type="button" key={p} className={f.priority === p ? 'on' : ''} onClick={() => setF({ ...f, priority: p })}>{p}</button>)}</div></Field>
            <Field label="Description"><textarea rows={5} value={f.description || ''} onChange={set('description')} placeholder="Business background, what the client needs, systems involved…" /></Field>
            <Field label="Objectives & deliverables"><textarea value={f.objectives || ''} onChange={set('objectives')} /></Field>
            <Field label="Scope, assumptions & constraints"><textarea value={f.scope_notes || ''} onChange={set('scope_notes')} placeholder="In scope / out of scope, environments, dependencies, risks" /></Field>
          </div></div>
      </div>
      <div className="stack">
        {!id && <div className="card"><div className="card-h"><h3><Icon n="user" /> Project manager</h3></div>
          {user.role === 'PM' ? <div className="card-b"><div className="prog-row" style={{ gap: 10 }}><Avatar name={user.name} o /><div><b>{user.name}</b><br /><small className="muted">You will be the project manager. MD / AMD are notified.</small></div></div></div>
            : <div className="card-b form"><Field hint="Pool projects are visible to all project managers; the first to accept becomes the PM.">
              <select value={f.pm_id} onChange={set('pm_id')}><option value="">— Post to PM pool —</option>{pms.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field></div>}</div>}
        {!id && <div className="card"><div className="card-h"><h3><Icon n="flow" /> Delivery workflow *</h3></div>
          <div className="card-b form"><select required value={f.workflow_id} onChange={set('workflow_id')}>
            {(workflows || []).filter((w) => w.is_active).map((w) => <option key={w.id} value={w.id}>{w.name}{w.is_default ? ' (default)' : ''}{w.scope === 'CLIENT' ? ` · ${w.client_name}` : w.scope === 'PM' ? ` · PM ${w.pm_name}` : ''}</option>)}</select>
            {wf && <Chain names={wf.stages.map((s) => s.name)} />}
            <div className="hint">Stages are copied into the project; the PM or HR can adjust them for this project later.</div></div></div>}
        <div className="card"><div className="card-b"><button className="btn primary lg block" disabled={busy}><Icon n="check" sm /> {id ? 'Save changes' : 'Create project'}</button>
          <Link className="btn ghost block" style={{ marginTop: 8 }} to={id ? `/projects/${id}` : '/projects'}>Cancel</Link></div></div>
      </div>
    </form>
  </>;
}

/* ------------------------------------------------------------------ detail */
export function ProjectView() {
  const { id } = useParams();
  const { user } = useAuth();
  const toast = useToast();
  const [tab, setTab] = useState('overview');
  const { data: p, error, reload } = useApi(`/projects/${id}`);
  const { data: people } = useApi(isExec(user) ? '/people' : null);
  const { data: teams } = useApi('/teams');
  const { data: workflows } = useApi('/workflows');
  const [stages, setStages] = useState(null);
  const [pmSel, setPmSel] = useState('');
  const [st, setSt] = useState({ status: '', note: '' });
  useEffect(() => { if (p) { setStages(p.stages.map((s) => ({ ...s }))); setPmSel(p.pm_id || ''); setSt({ status: p.status, note: '' }); } }, [p]);
  if (error) return <ErrorBox error={error} />;
  if (!p) return <Loading />;
  const act = async (fn, msg) => { try { await fn(); toast(msg); reload(); } catch (e) { toast(e.message, 'danger'); } };
  const tabs = [['overview', 'Overview', 'info'], ['tasks', 'Tasks', 'list'], ['modules', 'Modules', 'layers'], ['sheets', 'Follow-up sheets', 'sheet'], ['stages', 'Delivery stages', 'flow'], ['activity', 'Activity', 'activity']];
  return <>
    <div className="crumbs"><Link to="/projects">Projects</Link> / <Link to={`/clients/${p.client_id}`}>{p.client_name}</Link> / {p.code}</div>
    <div className="page-head">
      <div><div className="prog-row" style={{ gap: 10, marginBottom: 6 }}><Code>{p.code}</Code><Badge map={PROJECT_STATUS} v={p.status} /><Prio p={p.priority} /></div>
        <h1>{p.name}</h1><div className="sub">{p.client_name}{p.division_name ? ` · ${p.division_name}` : ''} · PM: {p.pm_name || 'not assigned'} · Target {fmtDate(p.target_date)}</div></div>
      <div className="actions">
        {p.status === 'OPEN' && user.role === 'PM' && <button className="btn primary" onClick={() => window.confirm('Accept this project as its project manager?') && act(() => api.post(`/projects/${id}/accept`), 'Project accepted.')}><Icon n="hand" sm /> Accept project</button>}
        {p.can_manage && <Link className="btn" to={`/projects/${id}/edit`}><Icon n="edit" sm /> Edit</Link>}
      </div>
    </div>
    <div className="grid g4" style={{ marginBottom: 18 }}>
      <div className="card kpi"><div className="ico o"><Icon n="target" /></div><div style={{ flex: 1 }}><div className="v">{p.progress.pct}%</div><Progress p={p.progress} /></div></div>
      <Kpi icon="list" c="b" v={Number(p.task_counts.open_n || 0)} l="Open tasks" />
      <Kpi icon="hand" c="p" v={Number(p.task_counts.pending_pm || 0)} l="Awaiting PM" />
      <Kpi icon="checkCircle" c="g" v={Number(p.task_counts.done || 0)} l="Delivered tasks" />
    </div>
    <div className="tabs">{tabs.map(([k, l, i]) => <a key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}><Icon n={i} sm /> {l}</a>)}</div>

    {tab === 'overview' && <div className="grid g-main">
      <div className="stack">
        <div className="card"><div className="card-h"><h2>Description</h2></div><div className="card-b"><div className="rich">{p.description || 'No description.'}</div></div></div>
        <div className="grid g2">
          <div className="card"><div className="card-h"><h3><Icon n="target" sm /> Objectives &amp; deliverables</h3></div><div className="card-b"><div className="rich">{p.objectives || '—'}</div></div></div>
          <div className="card"><div className="card-h"><h3><Icon n="shield" sm /> Scope &amp; constraints</h3></div><div className="card-b"><div className="rich">{p.scope_notes || '—'}</div></div></div>
        </div>
        <div className="note">Tasks (module-wise or on their own), stages, comments and documents are in the <b>Tasks</b> and <b>Modules</b> tabs.</div>
      </div>
      <div className="stack">
        <div className="card"><div className="card-h"><h3>Details</h3></div><div className="card-b"><dl className="kv" style={{ gridTemplateColumns: '110px 1fr' }}>
          <dt>Client</dt><dd><Link to={`/clients/${p.client_id}`}>{p.client_name}</Link>{p.division_name ? ` · ${p.division_name}` : ''}</dd><dt>Manager</dt><dd>{p.pm_name || '—'}</dd>
          <dt>Team</dt><dd>{p.team_name || 'General'}</dd><dt>Workflow</dt><dd>{p.workflow_name || 'Custom'}</dd>
          <dt>Start</dt><dd>{fmtDate(p.start_date)}</dd><dt>Target</dt><dd><Due d={p.target_date} /></dd>
          <dt>Created by</dt><dd>{p.created_by_name}</dd><dt>Created</dt><dd>{fmtDate(p.created_at, true)}</dd></dl></div></div>
        {isExec(user) && <div className="card"><div className="card-h"><h3><Icon n="user" sm /> Project manager</h3></div><div className="card-b form">
          <select value={pmSel} onChange={(e) => setPmSel(e.target.value)}><option value="">— Return to PM pool —</option>{(people || []).filter((u) => u.role_code === 'PM').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
          <button className="btn navy" onClick={() => act(() => api.post(`/projects/${id}/assign-pm`, { pm_id: pmSel || null }), 'Project manager updated.')}>Update manager</button></div></div>}
        {p.can_manage && p.pm_id && <div className="card"><div className="card-h"><h3><Icon n="activity" sm /> Project status</h3></div><div className="card-b form">
          <select value={st.status} onChange={(e) => setSt({ ...st, status: e.target.value })}>{['ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED'].map((k) => <option key={k} value={k}>{PROJECT_STATUS[k][0]}</option>)}</select>
          <input type="text" placeholder="Reason / note (optional)" value={st.note} onChange={(e) => setSt({ ...st, note: e.target.value })} />
          <button className="btn" onClick={() => act(() => api.post(`/projects/${id}/status`, st), 'Project status updated.')}>Update status</button></div></div>}
      </div>
    </div>}

    {tab === 'stages' && stages && <div className="grid g-main">
      <div className="card"><div className="card-h"><h2><Icon n="flow" /> Stage sequence</h2></div>
        <div className="card-b">{(p.can_manage || user.role === 'HR') ? <StageEditor stages={stages} setStages={setStages} teams={teams || []} />
          : <table className="t"><tbody>{p.stages.map((s) => <tr key={s.id}><td><b>{s.seq}. {s.name}</b><br /><small>{s.description}</small></td><td>{s.team_name || '—'}</td><td>{s.require_doc ? <span className="badge b-orange nodot">Doc required</span> : ''}</td></tr>)}</tbody></table>}</div>
        {(p.can_manage || user.role === 'HR') && <div className="card-b" style={{ borderTop: '1px solid var(--line-2)' }}><div className="form-actions">
          <button className="btn primary" onClick={() => act(() => api.put(`/projects/${id}/stages`, { stages }), 'Project stages updated.')}><Icon n="check" sm /> Save stages</button></div></div>}
      </div>
      {(p.can_manage || user.role === 'HR') && <div className="card" style={{ height: 'fit-content' }}><div className="card-h"><h3><Icon n="layers" sm /> Load from template</h3></div>
        <div className="card-b form"><select id="fromWf" defaultValue={p.workflow_id || ''}>{(workflows || []).filter((w) => w.is_active).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
          <button className="btn" onClick={() => window.confirm("Replace this project's stages with the selected template?") && act(() => api.put(`/projects/${id}/stages`, { from_workflow: document.getElementById('fromWf').value }), 'Stages replaced from template.')}>Replace with template</button></div></div>}
    </div>}

    {tab === 'tasks' && <ProjectTasks project={p} />}
    {tab === 'modules' && <ProjectModules project={p} />}
    {tab === 'sheets' && <ProjectSheets project={p} />}
    {tab === 'activity' && <div className="card" style={{ maxWidth: 900 }}><div className="card-h"><h2><Icon n="activity" /> Audit trail</h2></div><div className="card-b"><Timeline rows={p.activity} /></div></div>}
  </>;
}
