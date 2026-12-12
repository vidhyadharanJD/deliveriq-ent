import { Divisions } from './Work';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth, isExec } from '../components/Layout';
import { Icon, Badge, Prio, Due, Code, Empty, Field, Loading, ErrorBox, PROJECT_STATUS, useApi, useToast } from '../components/ui';

export function ClientList() {
  const { user } = useAuth();
  const { data: rows, error } = useApi('/clients');
  const [q, setQ] = useState('');
  if (error) return <ErrorBox error={error} />;
  const list = (rows || []).filter((c) => !q || `${c.code} ${c.name} ${c.industry || ''} ${c.contact_name || ''}`.toLowerCase().includes(q.toLowerCase()));
  return <>
    <div className="page-head"><div><h1>Clients</h1><div className="sub">{rows ? rows.length : '…'} client(s)</div></div>
      <div className="actions">{isExec(user) && <Link className="btn primary" to="/clients/new"><Icon n="plus" sm /> New client</Link>}</div></div>
    <div className="card"><div className="filters"><input type="search" placeholder="Quick filter…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="table-wrap"><table className="t"><thead><tr><th>Client</th><th>Industry</th><th>Primary contact</th><th>Projects</th><th>Status</th><th /></tr></thead><tbody>
        {!rows ? <tr><td colSpan={6}><Loading /></td></tr> : list.length ? list.map((c) => <tr key={c.id}>
          <td><Code>{c.code}</Code><br /><Link className="title" to={`/clients/${c.id}`}>{c.name}</Link></td><td>{c.industry || '—'}</td>
          <td>{c.contact_name || '—'}<br /><small>{c.contact_email || ''}</small></td><td><b>{c.active_projects}</b> active · {c.projects} total</td>
          <td>{c.is_active ? <span className="badge b-green">Active</span> : <span className="badge b-gray">Inactive</span>}</td>
          <td>{isExec(user) && <Link className="btn sm" to={`/clients/${c.id}/edit`}><Icon n="edit" sm /></Link>}</td></tr>)
          : <tr><td colSpan={6}><Empty icon="building">No clients yet.</Empty></td></tr>}
      </tbody></table></div></div>
  </>;
}

export function ClientForm() {
  const { id } = useParams();
  const nav = useNavigate(); const toast = useToast();
  const [f, setF] = useState({ code: '', name: '', industry: '', contact_name: '', contact_email: '', contact_phone: '', address: '', description: '', is_active: 1 });
  const [err, setErr] = useState('');
  useEffect(() => { if (id) api.get(`/clients/${id}`).then((c) => setF(Object.fromEntries(Object.keys(f).map((k) => [k, c[k] ?? ''])))); }, [id]); // eslint-disable-line
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    try { const r = id ? await api.put(`/clients/${id}`, f) : await api.post('/clients', f); toast('Client saved.'); nav(`/clients/${id || r.id}`); } catch (x) { setErr(x.message); }
  };
  return <>
    <div className="crumbs"><Link to="/clients">Clients</Link> / {id ? f.name : 'New'}</div>
    <div className="page-head"><div><h1>{id ? `Edit ${f.name}` : 'Add a client'}</h1></div></div>
    <form className="card" style={{ maxWidth: 900 }} onSubmit={submit}><div className="card-b form">
      {err && <div className="form-error">{err}</div>}
      <div className="row r3"><Field label="Client code" req hint="Short code used to prefix project codes."><input type="text" required maxLength={12} value={f.code} onChange={set('code')} placeholder="e.g. TJD" /></Field>
        <Field label="Client name" req style={{ gridColumn: 'span 2' }}><input type="text" required value={f.name} onChange={set('name')} /></Field></div>
      <div className="row r3"><Field label="Industry"><input type="text" value={f.industry} onChange={set('industry')} /></Field>
        <Field label="Contact person"><input type="text" value={f.contact_name} onChange={set('contact_name')} /></Field>
        <Field label="Contact phone"><input type="text" value={f.contact_phone} onChange={set('contact_phone')} /></Field></div>
      <div className="row"><Field label="Contact email"><input type="email" value={f.contact_email} onChange={set('contact_email')} /></Field>
        <Field label="Status"><select value={f.is_active} onChange={set('is_active')}><option value={1}>Active</option><option value={0}>Inactive</option></select></Field></div>
      <Field label="Address"><textarea rows={2} value={f.address} onChange={set('address')} /></Field>
      <Field label="About the client / engagement notes"><textarea rows={4} value={f.description} onChange={set('description')} /></Field>
      <div className="form-actions"><Link className="btn ghost" to="/clients">Cancel</Link><button className="btn primary"><Icon n="check" sm /> Save client</button></div>
    </div></form>
  </>;
}

export function ClientView() {
  const { id } = useParams();
  const { user } = useAuth();
  const { data: c, error } = useApi(`/clients/${id}`);
  if (error) return <ErrorBox error={error} />;
  if (!c) return <Loading />;
  return <>
    <div className="crumbs"><Link to="/clients">Clients</Link> / {c.code}</div>
    <div className="page-head"><div><Code>{c.code}</Code><h1>{c.name}</h1><div className="sub">{c.industry || ''}</div></div>
      <div className="actions">{['MD', 'AMD', 'PM'].includes(user.role) && <Link className="btn primary" to={`/projects/new?client=${c.id}`}><Icon n="plus" sm /> New project</Link>}
        {isExec(user) && <Link className="btn" to={`/clients/${c.id}/edit`}><Icon n="edit" sm /> Edit</Link>}</div></div>
    <div className="grid g-main">
      <div className="card"><div className="card-h"><h2><Icon n="briefcase" /> Projects</h2></div>
        <table className="t"><thead><tr><th>Project</th><th>Manager</th><th>Status</th><th>Target</th></tr></thead><tbody>
          {c.projects.length ? c.projects.map((p) => <tr key={p.id}><td><Code>{p.code}</Code><br /><Link className="title" to={`/projects/${p.id}`}>{p.name}</Link> <Prio p={p.priority} /></td>
            <td>{p.pm_name || '—'}</td><td><Badge map={PROJECT_STATUS} v={p.status} /></td><td><Due d={p.target_date} /></td></tr>)
            : <tr><td colSpan={4}><Empty icon="briefcase">No projects for this client yet.</Empty></td></tr>}</tbody></table></div>
      <div className="stack">
        <Divisions clientId={c.id} canEdit={isExec(user)} />
        <div className="card"><div className="card-h"><h3>Contact</h3></div><div className="card-b"><dl className="kv" style={{ gridTemplateColumns: '80px 1fr' }}>
          <dt>Person</dt><dd>{c.contact_name || '—'}</dd><dt>Email</dt><dd>{c.contact_email || '—'}</dd><dt>Phone</dt><dd>{c.contact_phone || '—'}</dd>
          <dt>Address</dt><dd className="rich">{c.address || '—'}</dd></dl></div></div>
        <div className="card"><div className="card-h"><h3>Notes</h3></div><div className="card-b rich">{c.description || '—'}</div></div>
      </div>
    </div>
  </>;
}
