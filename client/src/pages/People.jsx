import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth, isExec } from '../components/Layout';
import { Icon, Field, Loading, ErrorBox, Role, Avatar, useApi, useToast, ago } from '../components/ui';

const LABELS = { MD: 'Managing Director', AMD: 'AMD', HR: 'Human Resources', PM: 'Project Manager', EMP: 'Employee' };

export function PeopleList() {
  const { user } = useAuth();
  const toast = useToast();
  const { data: rows, error } = useApi('/users');
  const [q, setQ] = useState('');
  const [temp, setTemp] = useState(null);
  if (error) return <ErrorBox error={error} />;
  const reset = async (u) => {
    if (!window.confirm(`Reset password for ${u.name}? A temporary password will be shown once.`)) return;
    try { const r = await api.post(`/users/${u.id}/reset`); setTemp({ name: u.name, pw: r.temp_password }); } catch (e) { toast(e.message, 'danger'); }
  };
  const list = (rows || []).filter((u) => !q || `${u.name} ${u.email} ${u.role_code} ${u.designation || ''} ${u.teams.join(' ')}`.toLowerCase().includes(q.toLowerCase()));
  return <>
    <div className="page-head"><div><h1>People</h1><div className="sub">{rows ? rows.filter((u) => u.is_active).length : '…'} active users · sign-in is by email</div></div>
      <div className="actions"><Link className="btn ghost" to="/people/bulk"><Icon n="upload" sm /> Bulk upload</Link><Link className="btn primary" to="/people/new"><Icon n="plus" sm /> Add person</Link></div></div>
    {temp && <div className="flash warning"><Icon n="key" sm /><div>Temporary password for <b>{temp.name}</b>: <code style={{ fontSize: 14 }}>{temp.pw}</code> — share it securely; they must change it at first sign-in. <a onClick={() => setTemp(null)}>Dismiss</a></div></div>}
    <div className="card"><div className="filters"><input type="search" style={{ minWidth: 320 }} placeholder="Filter by name, email, role, team…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="table-wrap"><table className="t"><thead><tr><th>Name</th><th>Role</th><th>Designation</th><th>Reports to</th><th>Teams</th><th>Active work</th><th>Last sign-in</th><th /></tr></thead><tbody>
        {!rows ? <tr><td colSpan={8}><Loading /></td></tr> : list.map((u) => <tr key={u.id} style={{ opacity: u.is_active ? 1 : 0.55 }}>
          <td><div className="prog-row" style={{ gap: 10 }}><Avatar name={u.name} sm /><div><b>{u.name}</b><br /><small>{u.email}</small></div></div></td>
          <td><Role r={u.role_code} />{!u.is_active && <span className="badge b-gray"> Inactive</span>}</td>
          <td>{u.designation || '—'}<br /><small>{u.department || ''}</small></td>
          <td><small>{u.rm_name || (u.role_code === 'MD' ? '—' : '⚠ not set')}</small></td>
          <td><small>{u.teams.join(', ') || '—'}</small></td><td>{u.active_tasks}</td><td><small>{u.last_login ? ago(u.last_login) : 'Never'}</small></td>
          <td className="tbl-actions">{(isExec(user) || !['MD', 'AMD'].includes(u.role_code)) && <>
            <Link className="btn sm" to={`/people/${u.id}/edit`}><Icon n="edit" sm /></Link>
            <button className="btn sm" title="Reset password" onClick={() => reset(u)}><Icon n="key" sm /></button></>}</td></tr>)}
      </tbody></table></div></div>
  </>;
}

export function PersonForm() {
  const { id } = useParams();
  const { user } = useAuth();
  const nav = useNavigate(); const toast = useToast();
  const { data: people } = useApi('/people');
  const { data: teams } = useApi('/teams');
  const roles = isExec(user) ? ['MD', 'AMD', 'HR', 'PM', 'EMP'] : ['HR', 'PM', 'EMP'];
  const [f, setF] = useState({ name: '', email: '', role_code: 'EMP', designation: '', department: '', phone: '', employee_code: '', date_of_joining: '', reporting_manager_id: '', is_active: 1, password: '', team_ids: [] });
  const [err, setErr] = useState(''); const [temp, setTemp] = useState(null);
  useEffect(() => { if (id) api.get(`/users/${id}`).then((u) => setF((x) => ({ ...x, ...Object.fromEntries(Object.entries(u).map(([k, v]) => [k, v ?? ''])) }))).catch((e) => setErr(e.message)); }, [id]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    try {
      const r = id ? await api.put(`/users/${id}`, f) : await api.post('/users', f);
      if (r.temp_password) setTemp(r.temp_password); else { toast('Saved.'); nav('/people'); }
    } catch (x) { setErr(x.message); }
  };
  if (temp) return <div className="card" style={{ maxWidth: 560, margin: '40px auto' }}><div className="card-b" style={{ padding: 30 }}>
    <h2>{f.name} can now sign in</h2><p className="muted">Email: <b>{f.email}</b></p>
    <p>Temporary password: <code style={{ fontSize: 18, background: 'var(--orange-soft)', padding: '4px 10px', borderRadius: 6 }}>{temp}</code></p>
    <p className="muted">Share it securely. They will be asked to set their own password at first sign-in.</p>
    <Link className="btn primary" to="/people">Back to people</Link></div></div>;
  return <>
    <div className="crumbs"><Link to="/people">People</Link> / {id ? f.name : 'New'}</div>
    <div className="page-head"><div><h1>{id ? `Edit ${f.name}` : 'Add a person'}</h1><div className="sub">Users sign in with their email address.</div></div></div>
    <form className="grid g-main" onSubmit={submit}>
      <div className="card"><div className="card-b form">
        {err && <div className="form-error">{err}</div>}
        <div className="row"><Field label="Full name" req><input type="text" required value={f.name} onChange={set('name')} /></Field>
          <Field label="Email (login)" req><input type="email" required value={f.email} onChange={set('email')} placeholder="name@prowessiq.com" /></Field></div>
        <div className="row r3"><Field label="Role" req><select value={f.role_code} onChange={set('role_code')}>{roles.map((r) => <option key={r} value={r}>{LABELS[r]}</option>)}</select></Field>
          <Field label="Designation"><input type="text" value={f.designation} onChange={set('designation')} placeholder="APEX Developer" /></Field>
          <Field label="Department"><input type="text" value={f.department} onChange={set('department')} /></Field></div>
        <div className="row r3"><Field label="Reporting manager" req={f.role_code !== 'MD'} hint="Approves their leave / WFH and sees them in reports.">
          <select value={f.reporting_manager_id} onChange={set('reporting_manager_id')}><option value="">— None (MD only) —</option>
            {(people || []).filter((p) => String(p.id) !== String(id)).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.role_code}{p.designation ? `, ${p.designation}` : ''})</option>)}</select></Field>
          <Field label="Employee code"><input type="text" value={f.employee_code} onChange={set('employee_code')} placeholder="PIQ0123" /></Field>
          <Field label="Date of joining"><input type="date" value={f.date_of_joining} onChange={set('date_of_joining')} /></Field></div>
        <div className="row"><Field label="Phone"><input type="text" value={f.phone} onChange={set('phone')} /></Field>
          {id ? <Field label="Status"><select value={f.is_active} onChange={set('is_active')}><option value={1}>Active</option><option value={0}>Inactive (cannot sign in)</option></select></Field>
            : <Field label="Initial password" hint="Leave blank to generate one. They must change it on first sign-in."><input type="text" value={f.password} onChange={set('password')} /></Field>}</div>
        <div className="note"><b>Role guide:</b> MD / AMD create projects and see everything · HR manages people, teams and workflows · Project Managers run projects and route tasks · Employees work on assigned and team-queue tasks.</div>
      </div></div>
      <div className="stack">
        <div className="card"><div className="card-h"><h3><Icon n="users" sm /> Team membership</h3></div><div className="card-b">
          <div className="checklist">{(teams || []).map((t) => <label key={t.id}><input type="checkbox" checked={f.team_ids.includes(t.id)}
            onChange={() => setF({ ...f, team_ids: f.team_ids.includes(t.id) ? f.team_ids.filter((x) => x !== t.id) : [...f.team_ids, t.id] })} /> {t.name} <small>{t.team_type}</small></label>)}
          {teams && !teams.length && <div className="muted" style={{ padding: 8 }}>No teams yet.</div>}</div>
          <div className="hint">A person can belong to several teams.</div></div></div>
        <div className="card"><div className="card-b"><button className="btn primary lg block"><Icon n="check" sm /> Save</button>
          <Link className="btn ghost block" style={{ marginTop: 8 }} to="/people">Cancel</Link></div></div>
      </div>
    </form>
  </>;
}
