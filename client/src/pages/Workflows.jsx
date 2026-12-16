import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../components/Layout';
import StageEditor from '../components/StageEditor';
import { Icon, Empty, Field, Loading, ErrorBox, useApi, useToast } from '../components/ui';

export function WorkflowList() {
  const { user } = useAuth();
  const { data: rows, error } = useApi('/workflows');
  if (error) return <ErrorBox error={error} />;
  const canEdit = (w) => ['MD', 'AMD', 'HR'].includes(user.role) || (w.scope === 'PM' && w.pm_id === user.id);
  return <>
    <div className="page-head"><div><h1>Delivery workflows</h1><div className="sub">Step-by-step stage templates chosen for each task when it is created — company-wide, per client, or per project manager.</div></div>
      <div className="actions">{['MD', 'AMD', 'HR', 'PM'].includes(user.role) && <Link className="btn primary" to="/workflows/new"><Icon n="plus" sm /> New workflow</Link>}</div></div>
    <div className="stack">
      {!rows ? <Loading /> : rows.length ? rows.map((w) => <div className="card" key={w.id} style={{ opacity: w.is_active ? 1 : 0.6 }}><div className="card-b">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div><h2 style={{ display: 'flex', gap: 8, alignItems: 'center' }}>{w.name}{w.is_default ? <span className="badge b-orange nodot">Default</span> : null}{!w.is_active && <span className="badge b-gray">Inactive</span>}</h2>
            <div className="muted" style={{ marginTop: 4 }}>{w.scope === 'GLOBAL' ? 'Company-wide' : w.scope === 'CLIENT' ? <>Client: <b>{w.client_name}</b></> : <>Project manager: <b>{w.pm_name}</b></>} · used by {w.used} task(s)</div></div>
          {canEdit(w) && <Link className="btn sm" to={`/workflows/${w.id}/edit`}><Icon n="edit" sm /> Edit</Link>}</div>
        {w.description && <p className="muted" style={{ marginTop: 8 }}>{w.description}</p>}
        <div className="stepper" style={{ marginTop: 14 }}>{w.stages.map((s) => <div className="step done" key={s.id}><div className="dot">{s.seq}</div><div className="nm">{s.name}</div>
          <div className="meta">{s.team_name || ''}{s.require_doc ? ' · 📎 doc' : ''}</div></div>)}</div>
      </div></div>) : <div className="card"><Empty>No workflows defined.</Empty></div>}
    </div>
  </>;
}

export function WorkflowForm() {
  const { id } = useParams();
  const { user } = useAuth();
  const nav = useNavigate(); const toast = useToast();
  const { data: teams } = useApi('/teams');
  const { data: clients } = useApi('/clients');
  const { data: people } = useApi('/people');
  const [f, setF] = useState({ name: '', description: '', scope: 'GLOBAL', client_id: '', pm_id: '', is_default: 0, is_active: 1 });
  const [stages, setStages] = useState([{ name: 'Development' }, { name: 'Code Review' }, { name: 'Testing', require_doc: 1 }, { name: 'UAT Migration' }]);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (id) api.get('/workflows').then((all) => { const w = all.find((x) => String(x.id) === id); if (w) { setF({ name: w.name, description: w.description || '', scope: w.scope, client_id: w.client_id || '', pm_id: w.pm_id || '', is_default: w.is_default, is_active: w.is_active }); setStages(w.stages); } });
  }, [id]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    try { await (id ? api.put(`/workflows/${id}`, { ...f, stages }) : api.post('/workflows', { ...f, stages })); toast('Workflow saved. New tasks using it get this stage sequence.'); nav('/workflows'); } catch (x) { setErr(x.message); }
  };
  if (id && !f.name && !err) return <Loading />;
  if (err && !f.name) return <ErrorBox error={{ message: err }} />;
  return <>
    <div className="crumbs"><Link to="/workflows">Workflows</Link> / {id ? f.name : 'New'}</div>
    <div className="page-head"><div><h1>{id ? `Edit ${f.name}` : 'Design a workflow'}</h1><div className="sub">Define the stages, their order, the default team for each stage, and where documents are mandatory.</div></div></div>
    <form className="stack" onSubmit={submit}>
      <div className="card"><div className="card-b form">
        {err && <div className="form-error">{err}</div>}
        <div className="row"><Field label="Workflow name" req><input type="text" required value={f.name} onChange={set('name')} placeholder="e.g. Standard APEX Enhancement" /></Field>
          {user.role !== 'PM' ? <Field label="Applies to"><select value={f.scope} onChange={set('scope')}><option value="GLOBAL">Whole company</option><option value="CLIENT">A specific client</option><option value="PM">A specific project manager</option></select></Field>
            : <Field label="Applies to"><input type="text" disabled value="My projects (PM workflow)" /></Field>}</div>
        {user.role !== 'PM' && <div className="row">
          {f.scope === 'CLIENT' && <Field label="Client"><select value={f.client_id} onChange={set('client_id')}><option value="">Select…</option>{(clients || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
          {f.scope === 'PM' && <Field label="Project manager"><select value={f.pm_id} onChange={set('pm_id')}><option value="">Select…</option>{(people || []).filter((p) => p.role_code === 'PM').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
          {f.scope === 'GLOBAL' && <label className="check" style={{ marginTop: 8 }}><input type="checkbox" checked={!!Number(f.is_default)} onChange={(e) => setF({ ...f, is_default: e.target.checked ? 1 : 0 })} /> Make this the default workflow</label>}</div>}
        <div className="row"><Field label="Description"><input type="text" value={f.description} onChange={set('description')} /></Field>
          <Field label="Status"><select value={f.is_active} onChange={set('is_active')}><option value={1}>Active</option><option value={0}>Inactive</option></select></Field></div>
      </div></div>
      <div className="card"><div className="card-h"><h2><Icon n="flow" /> Stages (in order)</h2><small>Use the arrows to change the sequence</small></div>
        <div className="card-b"><StageEditor stages={stages} setStages={setStages} teams={teams || []} /></div>
        <div className="card-b" style={{ borderTop: '1px solid var(--line-2)' }}><div className="form-actions"><Link className="btn ghost" to="/workflows">Cancel</Link><button className="btn primary"><Icon n="check" sm /> Save workflow</button></div></div></div>
    </form>
  </>;
}
