import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { Icon, Avatar, ago } from './ui';

export const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);
export const isExec = (u) => ['MD', 'AMD'].includes(u.role);

function Bell() {
  const [open, setOpen] = useState(false);
  const [n, setN] = useState({ unread: 0, items: [] });
  const nav = useNavigate();
  const load = () => api.get('/notifications').then(setN).catch(() => {});
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, []);
  const go = async (it) => { setOpen(false); await api.post(`/notifications/${it.id}/read`).catch(() => {}); load(); if (it.link) nav(it.link); };
  return <div style={{ position: 'relative' }}>
    <button className="iconbtn" type="button" title="Notifications" onClick={() => { setOpen(!open); load(); }}>
      <Icon n="bell" />{n.unread > 0 && <span className="badge-dot">{n.unread}</span>}
    </button>
    {open && <div className="dropdown notif-panel open" onMouseLeave={() => setOpen(false)}>
      <div className="hd"><b>Notifications</b><Link to="/notifications" onClick={() => setOpen(false)}>View all</Link></div>
      {n.items.length ? n.items.map((it) => <a key={it.id} className={`item ${it.is_read ? '' : 'unread'}`} onClick={() => go(it)} style={{ cursor: 'pointer' }}>
        {it.message}<small className="muted">{ago(it.created_at)}</small></a>) : <div className="empty">You are all caught up.</div>}
    </div>}
  </div>;
}

function UserMenu({ user, onLogout }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const f = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('click', f); return () => document.removeEventListener('click', f);
  }, []);
  return <div className="userchip" ref={ref} onClick={() => setOpen(!open)}>
    <Avatar name={user.name} o />
    <div className="who"><b>{user.name}</b><small>{user.role_label}</small></div>
    {open && <div className="dropdown open">
      <Link to="/profile"><Icon n="key" sm /> Profile &amp; password</Link>
      <a onClick={onLogout} style={{ cursor: 'pointer' }}><Icon n="logout" sm /> Sign out</a>
    </div>}
  </div>;
}

export default function Layout({ user, onLogout }) {
  const [side, setSide] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => setSide(false), [loc.pathname]);
  useEffect(() => { if (user.must_change_pw && loc.pathname !== '/profile') nav('/profile'); }, [user, loc.pathname, nav]);
  const r = user.role;
  const L = ({ to, icon, children, end }) => <NavLink to={to} end={end} className={({ isActive }) => (isActive ? 'active' : '')}><Icon n={icon} /> {children}</NavLink>;
  return <div className="shell">
    <aside className={`sidebar ${side ? 'open' : ''}`}>
      <div className="brand"><img src="/logo.png" alt="ProwessIQ Information Systems" />
        <div className="app"><span className="dot" />DeliverIQ <span className="tag">Enterprise</span></div></div>
      <nav className="nav">
        <div className="sec">Workspace</div>
        <L to="/" icon="home" end>Dashboard</L>
        <L to="/projects" icon="briefcase" end>Projects</L>
        {['PM', 'MD', 'AMD'].includes(r) && <L to="/projects/pool" icon="layers">Project Pool</L>}
        <div className="sec">Organisation</div>
        <L to="/clients" icon="building">Clients</L>
        <L to="/teams" icon="users">Teams</L>
        <L to="/workflows" icon="flow">Workflows</L>
        {['MD', 'AMD', 'HR'].includes(r) && <L to="/people" icon="user">People</L>}
        <div className="sec">Coming in next phases</div>
        {['My Work & Tasks', 'Checklists', 'Leave & WFH', 'Support Roster', 'Workload', 'Follow-up Sheets', 'AI Assistant'].map((x) =>
          <a key={x} className="soon" title="Being migrated from the current DeliverIQ">{x}</a>)}
      </nav>
      <div className="side-foot">© {new Date().getFullYear()} ProwessIQ Information Systems Pvt Ltd</div>
    </aside>
    <div className="main">
      <header className="topbar">
        <button className="iconbtn menu-toggle" type="button" onClick={() => setSide(!side)}><Icon n="menu" /></button>
        <div className="spacer" />
        {['MD', 'AMD', 'PM'].includes(r) && <Link className="btn primary" to="/projects/new"><Icon n="plus" sm /> New project</Link>}
        <Bell />
        <UserMenu user={user} onLogout={onLogout} />
      </header>
      <main className="content"><Outlet /></main>
    </div>
  </div>;
}
