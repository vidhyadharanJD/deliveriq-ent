import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../components/Layout';
import { Icon, Empty, Field, Loading, ErrorBox, Role, Avatar, useApi, useToast } from '../components/ui';

const TEAM_TYPES = ['Development', 'Code Review', 'Testing', 'Cloud / DevOps', 'Database', 'Support', 'Business Analysis', 'Other'];

export function TeamList() {
  const { user } = useAuth();
  const { data: rows, error } = useApi('/teams');
  if (error) return <ErrorBox error={error} />;
  const canEdit = (t) => ['MD', 'AMD', 'HR'].includes(user.role) || (user.role === 'PM' && t.manager_id === user.id);
  return <>
    <div className="page-head"><div><h1>Teams</h1><div className="sub">A manager can lead several teams, and a person can be in several teams.</div></div>
      <div className="actions">{['MD', 'AMD', 'HR', 'PM'].includes(user.role) && <Link className="btn primary" to="/teams/new"><Icon n="plus" sm /> New team</Link>}</div></div>
    <div className="grid g3">
      {!rows ? <Loading /> : rows.length ? rows.map((t) => <div className="card team-card" key={t.id}><div className="card-b">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}><div><h2>{t.name}</h2><span className="code">{t.code || '—'}</span> <span className="chip">{t.team_type}</span></div>
          {canEdit(t) && <Link className="btn sm" to={`/teams/${t.id}/edit`}><Icon n="edit" sm /></Link>}</div>
        <p className="muted" style={{ marginTop: 10 }}>{t.description || ''}</p>
        <dl className="kv" style={{ gridTemplateColumns: '90px 1fr', fontSize: 12.5 }}><dt>Manager</dt><dd>{t.manager_name || '—'}</dd>
          <dt>Work</dt><dd>{t.queue} waiting · {t.wip} in progress</dd></dl>
        <div className="members">{t.members.length ? t.members.map((m) => <span className="chip" key={m.id} title={m.designation || ''}><Avatar name={m.name} sm />{m.name}</span>) : <span className="muted">No members</span>}</div>
      </div></div>) : <div className="card" style={{ gridColumn: '1/-1' }}><Empty icon="users">No teams yet. Create Development, Code Review, Testing and Cloud teams to get started.</Empty></div>}
    </div>
  </>;
}

export function TeamForm() {
  const { id } = useParams();
  const { user } = useAuth();
  const nav = useNavigate(); const toast = useToast();
  const { data: people } = useApi('/people');
  const [f, setF] = useState({ name: '', code: '', team_type: 'Development', description: '', manager_id: '', member_ids: [] });
  const [q, setQ] = useState(''); const [err, setErr] = useState('');
  useEffect(() => {
    if (id) api.get('/teams').then((all) => { const t = all.find((x) => String(x.id) === id); if (t) setF({ name: t.name, code: t.code || '', team_type: t.team_type, description: t.description || '', manager_id: t.manager_id || '', member_ids: t.members.map((m) => m.id) }); });
  }, [id]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const toggle = (uid) => setF({ ...f, member_ids: f.member_ids.includes(uid) ? f.member_ids.filter((x) => x !== uid) : [...f.member_ids, uid] });
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    try { await (id ? api.put(`/teams/${id}`, f) : api.post('/teams', f)); toast('Team saved.'); nav('/teams'); } catch (x) { setErr(x.message); }
  };
  const managers = (people || []).filter((p) => ['PM', 'MD', 'AMD'].includes(p.role_code));
  return <>
    <div className="crumbs"><Link to="/teams">Teams</Link> / {id ? f.name : 'New'}</div>
    <div className="page-head"><div><h1>{id ? `Edit ${f.name}` : 'Create a team'}</h1></div></div>
    <form className="grid g-main" onSubmit={submit}>
      <div className="card"><div className="card-b form">
        {err && <div className="form-error">{err}</div>}
        <div className="row"><Field label="Team name" req><input type="text" required value={f.name} onChange={set('name')} placeholder="e.g. APEX Development" /></Field>
          <Field label="Team code (3 letters, used in project codes)" hint="Blank = first 3 letters of the name."><input type="text" maxLength={3} style={{ textTransform: 'uppercase' }} value={f.code} onChange={set('code')} placeholder="APX" /></Field></div>
        <div className="row"><Field label="Team type"><select value={f.team_type} onChange={set('team_type')}>{TEAM_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
          {user.role !== 'PM' && <Field label="Team manager"><select value={f.manager_id} onChange={set('manager_id')}><option value="">—</option>{managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field>}</div>
        <Field label="Description / responsibilities"><textarea value={f.description} onChange={set('description')} /></Field>
        <Field label={`Members (${f.member_ids.length})`}>
          <input type="search" placeholder="Filter people…" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 8 }} />
          <div className="checklist" style={{ maxHeight: 360 }}>{(people || []).filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase())).map((p) =>
            <label key={p.id}><input type="checkbox" checked={f.member_ids.includes(p.id)} onChange={() => toggle(p.id)} /> {p.name} <Role r={p.role_code} /><small>{p.designation || ''}</small></label>)}</div></Field>
      </div></div>
      <div className="card" style={{ height: 'fit-content' }}><div className="card-b"><button className="btn primary lg block"><Icon n="check" sm /> Save team</button>
        <Link className="btn ghost block" style={{ marginTop: 8 }} to="/teams">Cancel</Link></div></div>
    </form>
  </>;
}
