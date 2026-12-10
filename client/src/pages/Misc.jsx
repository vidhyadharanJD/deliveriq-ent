import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../components/Layout';
import { Icon, Field, Role, Avatar, useApi, useToast, fmtDate, ago, Empty, Loading } from '../components/ui';

export function Profile() {
  const { user, refresh } = useAuth();
  const toast = useToast();
  const [pw, setPw] = useState({ current: '', new: '', confirm: '' });
  const [phone, setPhone] = useState(user.phone || '');
  const [err, setErr] = useState('');
  const changePw = async (e) => {
    e.preventDefault(); setErr('');
    try { await api.post('/auth/password', pw); toast('Password updated.'); setPw({ current: '', new: '', confirm: '' }); refresh(); } catch (x) { setErr(x.message); }
  };
  const saveContact = async () => { await api.post('/auth/contact', { phone }); toast('Contact number updated.'); refresh(); };
  return <>
    <div className="page-head"><div><h1>My profile</h1></div></div>
    <div className="grid g2" style={{ maxWidth: 1000 }}>
      <div className="card"><div className="card-b">
        <div className="prog-row" style={{ gap: 14, marginBottom: 16 }}><span className="avatar o" style={{ width: 54, height: 54, fontSize: 18 }}>{user.name.split(' ').map((x) => x[0]).slice(0, 2).join('').toUpperCase()}</span>
          <div><h2>{user.name}</h2><Role r={user.role} /> <small>{user.role_label}</small></div></div>
        <dl className="kv" style={{ gridTemplateColumns: '120px 1fr' }}>
          <dt>Email</dt><dd>{user.email}</dd><dt>Designation</dt><dd>{user.designation || '—'}</dd><dt>Reports to</dt><dd>{user.reporting_manager ? user.reporting_manager.name : '—'}</dd>
          <dt>Teams</dt><dd>{user.teams.length ? user.teams.map((t) => <span key={t.id} className="chip" style={{ marginRight: 4 }}>{t.name}</span>) : '—'}</dd>
          <dt>Phone</dt><dd className="prog-row" style={{ gap: 6 }}><input type="text" value={phone} onChange={(e) => setPhone(e.target.value)} style={{ maxWidth: 180 }} placeholder="+91 …" /><button className="btn sm" onClick={saveContact}>Save</button></dd>
          <dt>Last sign-in</dt><dd>{fmtDate(user.last_login, true)}</dd></dl>
      </div></div>
      <form className="card" onSubmit={changePw}><div className="card-h"><h2><Icon n="key" /> Change password</h2></div>
        <div className="card-b form">
          {user.must_change_pw && <div className="note o">You are using a temporary password. Set your own password to continue.</div>}
          {err && <div className="form-error">{err}</div>}
          <Field label="Current password"><input type="password" required value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
          <Field label="New password" hint="At least 8 characters, with letters and numbers."><input type="password" required minLength={8} value={pw.new} onChange={(e) => setPw({ ...pw, new: e.target.value })} /></Field>
          <Field label="Confirm new password"><input type="password" required value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></Field>
          <button className="btn primary">Update password</button>
        </div></form>
    </div>
  </>;
}

export function Notifications() {
  const nav = useNavigate();
  const { data, reload } = useApi('/notifications?all=1');
  const open = async (n) => { await api.post(`/notifications/${n.id}/read`); if (n.link) nav(n.link); else reload(); };
  return <>
    <div className="page-head"><div><h1>Notifications</h1></div>
      <button className="btn" onClick={async () => { await api.post('/notifications/read-all'); reload(); }}><Icon n="check" sm /> Mark all as read</button></div>
    <div className="card" style={{ maxWidth: 900 }}>
      {!data ? <Loading /> : data.items.length ? data.items.map((n) => <a key={n.id} onClick={() => open(n)} style={{ display: 'flex', gap: 12, padding: '14px 18px', borderBottom: '1px solid var(--line-2)', color: 'var(--ink)', background: n.is_read ? '' : '#fffaf3' }}>
        <Avatar name="!" sm o={!n.is_read} /><div style={{ flex: 1 }}><div style={{ fontWeight: n.is_read ? 400 : 600 }}>{n.message}</div><small>{fmtDate(n.created_at, true)} · {ago(n.created_at)}</small></div></a>)
        : <Empty icon="bell">No notifications.</Empty>}
    </div>
  </>;
}

export function NotFound() {
  return <div className="card" style={{ maxWidth: 560, margin: '60px auto', textAlign: 'center' }}><div className="card-b" style={{ padding: 40 }}>
    <div style={{ fontSize: 54, fontWeight: 800, color: 'var(--orange)' }}>404</div><h1>Page not found</h1>
    <p className="muted">This page doesn&apos;t exist yet — some modules are still being moved to the enterprise version.</p>
    <Link className="btn navy" to="/">Back to dashboard</Link></div></div>;
}
