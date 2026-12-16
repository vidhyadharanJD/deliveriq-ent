import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { Icon, Avatar, ago, useToast } from './ui';
import { THEMES, applyTheme, effectiveTheme } from '../themes';

export const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);
export const isExec = (u) => ['MD', 'AMD'].includes(u.role);

function ChatButton() {
  const [n, setN] = useState(0);
  const nav = useNavigate();
  const loc = useLocation();
  useEffect(() => {
    const load = () => api.get('/chat/unread').then((r) => setN(r.unread)).catch(() => {});
    load(); const t = setInterval(load, 20000); return () => clearInterval(t);
  }, [loc.pathname]);
  return <button className="iconbtn" type="button" title="Chat" onClick={() => nav('/chat')} style={{ position: 'relative' }}>
    <Icon n="chat" />{n > 0 && <span className="badge-dot">{n > 99 ? '99+' : n}</span>}</button>;
}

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

function ThemePicker({ user, onChanged }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const toast = useToast();
  useEffect(() => {
    const f = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('click', f); return () => document.removeEventListener('click', f);
  }, []);
  const cur = effectiveTheme(user);
  const canCompany = ['MD', 'AMD', 'HR'].includes(user.role);
  const nameOf = (k) => (THEMES.find((t) => t.key === k) || THEMES[0]).name;
  const pick = async (key) => {                       // key null = follow the company default
    const prev = user.theme;
    applyTheme(key || user.company_theme);           // instant, no reload
    try { await api.post('/auth/theme', { theme: key }); onChanged(); }
    catch (x) { applyTheme(prev || user.company_theme); toast(x.message, 'danger'); }
  };
  const setCompany = async () => {
    try {
      await api.post('/auth/company-theme', { theme: cur });
      toast(`Company default theme is now ${nameOf(cur)}. It applies to everyone who has not picked their own.`, 'success');
      onChanged();
    } catch (x) { toast(x.message, 'danger'); }
  };
  return <div style={{ position: 'relative' }} ref={ref}>
    <button className="iconbtn" type="button" title="Colour theme" onClick={() => setOpen(!open)}><Icon n="palette" /></button>
    {open && <div className="dropdown theme-menu open">
      <div className="hd">Colour theme</div>
      {THEMES.map((t) => <button type="button" key={t.key} className={`theme-opt ${user.theme === t.key ? 'on' : ''}`} onClick={() => pick(t.key)}>
        <span className="sw">{t.sw.map((c) => <i key={c} style={{ background: c }} />)}</span>
        <span className="tx"><b>{t.name}</b><small className="muted">{t.desc}</small></span>
        {user.theme === t.key && <span className="ok"><Icon n="check" sm /></span>}
      </button>)}
      <div className="sep" />
      <button type="button" className={`theme-opt ${!user.theme ? 'on' : ''}`} onClick={() => pick(null)}>
        <span className="tx"><b>Company default</b><small className="muted">Currently {nameOf(user.company_theme)}</small></span>
        {!user.theme && <span className="ok"><Icon n="check" sm /></span>}
      </button>
      {canCompany && <div className="co">
        <span>{user.company_theme === cur ? `${nameOf(cur)} is the company default` : `Make ${nameOf(cur)} the company default`}</span>
        {user.company_theme !== cur && <button type="button" onClick={setCompany}>Set</button>}
      </div>}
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

export default function Layout({ user, onLogout, onUserChanged }) {
  const [side, setSide] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => setSide(false), [loc.pathname]);
  useEffect(() => { if (user.must_change_pw && loc.pathname !== '/profile') nav('/profile'); }, [user, loc.pathname, nav]);
  const r = user.role;
  const toast = useToast();
  const openAttendance = async () => {            // AttendIQ (face attendance) with the same login
    const w = window.open('', '_blank');           // open first, inside the click, so popup blockers allow it
    if (w) w.opener = null;
    try {
      const r = await api.post('/sso/attendiq');
      if (w) w.location = r.url; else window.location.href = r.url;
    } catch (x) { if (w) w.close(); toast(x.message, 'danger'); }
  };
  const L = ({ to, icon, children, end }) => <NavLink to={to} end={end} className={({ isActive }) => (isActive ? 'active' : '')}><Icon n={icon} /> {children}</NavLink>;
  return <div className="shell">
    <aside className={`sidebar ${side ? 'open' : ''}`}>
      <div className="brand"><img src="/logo.png" alt="ProwessIQ Information Systems" />
        <div className="app"><span className="dot" />DeliverIQ <span className="tag">Enterprise</span></div></div>
      <nav className="nav">
        <div className="sec">Workspace</div>
        <L to="/" icon="home" end>Dashboard</L>
        <L to="/my-work" icon="list">My Work</L>
        <L to="/tasks" icon="board" end>All Tasks</L>
        <L to="/timesheet" icon="clock">Timesheet</L>
        <L to="/checklists" icon="checkCircle">Checklists</L>
        <L to="/support" icon="shield">Support Roster</L>
        <L to="/leave" icon="inbox">Leave &amp; WFH</L>
        <L to="/chat" icon="chat">Chat</L>
        <L to="/projects" icon="briefcase" end>Projects</L>
        {['PM', 'MD', 'AMD'].includes(r) && <L to="/projects/pool" icon="layers">Project Pool</L>}
        {['MD', 'AMD', 'HR', 'PM'].includes(r) && <L to="/sheets" icon="sheet">Follow-up Sheets</L>}
        {['MD', 'AMD', 'HR', 'PM'].includes(r) && <L to="/workload" icon="users">Workload</L>}
        <L to="/reports" icon="activity">{['MD', 'AMD', 'HR', 'PM'].includes(r) ? 'Reports' : 'My Hours'}</L>
        {user.attendiq && <a href="#attendance" onClick={(e) => { e.preventDefault(); openAttendance(); }} title="Opens AttendIQ in a new tab"><Icon n="target" /> Attendance</a>}
        <div className="sec">Organisation</div>
        <L to="/clients" icon="building">Clients</L>
        <L to="/teams" icon="users">Teams</L>
        <L to="/workflows" icon="flow">Workflows</L>
        {['MD', 'AMD', 'HR'].includes(r) && <L to="/people" icon="user">People</L>}
        <div className="sec">Being added (next steps)</div>
        {['AI Assistant'].map((x) =>
          <a key={x} className="soon" title="Being migrated from the current DeliverIQ">{x}</a>)}
      </nav>
      <div className="side-foot">© {new Date().getFullYear()} ProwessIQ Information Systems Pvt Ltd</div>
    </aside>
    <div className="main">
      <header className="topbar">
        <button className="iconbtn menu-toggle" type="button" onClick={() => setSide(!side)}><Icon n="menu" /></button>
        <div className="spacer" />
        {['MD', 'AMD', 'PM'].includes(r) && <Link className="btn primary" to="/projects/new"><Icon n="plus" sm /> New project</Link>}
        <ThemePicker user={user} onChanged={onUserChanged} />
        <ChatButton />
        <Bell />
        <UserMenu user={user} onLogout={onLogout} />
      </header>
      <main className="content"><Outlet /></main>
    </div>
  </div>;
}
