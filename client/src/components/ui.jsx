/* Shared UI pieces: icons, badges, progress, fields, toasts, hooks. */
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from '../api';

const P = {
  home: <><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V20h14V9.5" /><path d="M10 20v-6h4v6" /></>,
  briefcase: <><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /><path d="M3 13h18" /></>,
  inbox: <><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z" /></>,
  list: <><path d="M9 6h12M9 12h12M9 18h12" /><path d="m3 6 1 1 2-2M3 12l1 1 2-2M3 18l1 1 2-2" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2 20a7 7 0 0 1 14 0" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 13.5a7 7 0 0 1 4 6.5" /></>,
  building: <><rect x="4" y="3" width="16" height="18" rx="1.5" /><path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1M10 21v-3h4v3" /></>,
  flow: <><circle cx="6" cy="5" r="2.5" /><circle cx="18" cy="12" r="2.5" /><circle cx="6" cy="19" r="2.5" /><path d="M8.5 5H13a3 3 0 0 1 3 3v1.5M8.5 19H13a3 3 0 0 0 3-3v-1.5" /></>,
  bell: <><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0" /></>,
  logout: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5M21 12H9" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
  check: <path d="M20 6 9 17l-5-5" />,
  chat: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" />,
  send: <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></>,
  upload: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m17 8-5-5-5 5" /><path d="M12 3v12" /></>,
  download: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5" /><path d="M12 15V3" /></>,
  sheet: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9h18M3 15h18M9 3v18" /></>,
  palette: <><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.7-.8 1.7-1.7 0-.5-.2-.8-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.8-1.7 1.7-1.7H16a5 5 0 0 0 5-5c0-4-4-7.2-9-7.2Z" /><circle cx="7.5" cy="11" r="1.2" /><circle cx="10.5" cy="7" r="1.2" /><circle cx="15" cy="7.5" r="1.2" /></>,
  checkCircle: <><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  alert: <><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4M12 17h.01" /></>,
  edit: <><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></>,
  x: <path d="M18 6 6 18M6 6l12 12" />,
  key: <><circle cx="7.5" cy="15.5" r="4.5" /><path d="m10.7 12.3 9.3-9.3M17 6l3 3M15 8l2 2" /></>,
  layers: <><path d="m12 2 10 5-10 5L2 7z" /><path d="m2 17 10 5 10-5M2 12l10 5 10-5" /></>,
  menu: <path d="M3 6h18M3 12h18M3 18h18" />,
  hand: <><path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8" /><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.4l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15" /></>,
  activity: <path d="M22 12h-4l-3 9L9 3l-3 9H2" />,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 16v-4M12 8h.01" /></>,
  target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
  shield: <><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><path d="m9 12 2 2 4-4" /></>,
  up: <path d="m18 15-6-6-6 6" />, down: <path d="m6 9 6 6 6-6" />,
  trash: <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />,
  board: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18M15 3v18" /></>,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
};
export function Icon({ n, sm, style }) {
  return <svg className={'icon' + (sm ? ' sm' : '')} viewBox="0 0 24 24" style={style} aria-hidden="true">{P[n] || null}</svg>;
}

export const PROJECT_STATUS = { OPEN: ['Open pool', 'amber'], ACTIVE: ['Active', 'blue'], ON_HOLD: ['On hold', 'gray'], COMPLETED: ['Completed', 'green'], CANCELLED: ['Cancelled', 'red'] };
export const TASK_STATUS = { NEW: ['Not assigned', 'gray'], AWAITING_PICKUP: ['In team queue', 'amber'], IN_PROGRESS: ['In progress', 'blue'], PENDING_PM: ['Awaiting PM', 'purple'], ON_HOLD: ['On hold', 'gray'], COMPLETED: ['Completed', 'green'], CANCELLED: ['Cancelled', 'red'] };
export const ROLE_COLORS = { MD: 'b-navy', AMD: 'b-navy', HR: 'b-purple', PM: 'b-orange', EMP: 'b-gray' };

export const Badge = ({ map, v }) => { const x = map[v] || [v, 'gray']; return <span className={`badge b-${x[1]}`}>{x[0]}</span>; };
export const Role = ({ r }) => <span className={`badge nodot ${ROLE_COLORS[r] || 'b-gray'}`}>{r}</span>;
export const Prio = ({ p }) => <span className={`prio ${p}`}><i />{p}</span>;
export const Avatar = ({ name, o, sm }) => <span className={`avatar${sm ? ' sm' : ''}${o ? ' o' : ''}`}>{initials(name)}</span>;
export function Progress({ p }) {
  const pct = (p && p.pct) || 0;
  return <div className="prog-row"><div className={`progress ${pct === 100 ? 'green' : ''}`} style={{ flex: 1 }}><span style={{ width: pct + '%' }} /></div><small>{pct}%</small></div>;
}
export const Empty = ({ icon = 'info', children }) => <div className="empty"><Icon n={icon} /><div>{children}</div></div>;
export const Code = ({ children }) => <span className="code">{children}</span>;
export function Field({ label, req, hint, children, style }) {
  return <div className="field" style={style}>{label && <label>{label}{req && <span className="req"> *</span>}</label>}{children}{hint && <div className="hint">{hint}</div>}</div>;
}
export function Loading() { return <div className="empty"><div className="spinner" />Loading…</div>; }

export function initials(name) {
  const p = String(name || '').trim().split(/\s+/).filter(Boolean);
  return ((p[0] || '?')[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}
const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDate(v, withTime) {
  if (!v) return '—';
  const [d, t] = String(v).split(/[ T]/);
  const [y, m, dd] = d.split('-');
  if (!m) return v;
  let s = `${dd} ${M[Number(m) - 1]} ${y}`;
  if (withTime && t) { const [hh, mi] = t.split(':'); const H = Number(hh); s += `, ${((H + 11) % 12) + 1}:${mi} ${H < 12 ? 'AM' : 'PM'}`; }
  return s;
}
export function ago(v) {
  if (!v) return '';
  const d = new Date(String(v).replace(' ', 'T'));
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 604800) return `${Math.floor(s / 86400)} d ago`;
  return fmtDate(v);
}
export const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export function Due({ d, done }) {
  if (!d) return <span className="muted">—</span>;
  if (!done && d < todayIso()) return <span className="badge b-red nodot" title="Overdue">{fmtDate(d)}</span>;
  return <span className="muted">{fmtDate(d)}</span>;
}

/* ---------- data hook ---------- */
export function useApi(path, deps = []) {
  const [state, set] = useState({ data: null, error: null, loading: true });
  const load = useCallback(() => {
    if (!path) return;
    set((s) => ({ ...s, loading: true }));
    api.get(path).then((data) => set({ data, error: null, loading: false })).catch((error) => set({ data: null, error, loading: false }));
  }, [path]);
  useEffect(load, [load, ...deps]);
  return { ...state, reload: load };
}

/* ---------- toasts ---------- */
const ToastCtx = createContext(() => {});
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((msg, kind = 'success', ms = 6000) => {
    const id = Math.random();
    setItems((x) => [...x, { id, msg, kind }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), ms);
  }, []);
  return <ToastCtx.Provider value={push}>{children}
    <div className="toasts">{items.map((t) => <div key={t.id} className={`flash ${t.kind}`}><Icon n={t.kind === 'success' ? 'checkCircle' : t.kind === 'info' ? 'info' : 'alert'} sm /><div>{t.msg}</div></div>)}</div>
  </ToastCtx.Provider>;
}
export const useToast = () => useContext(ToastCtx);

export function ErrorBox({ error }) {
  if (!error) return null;
  return <div className="card" style={{ maxWidth: 560, margin: '40px auto', textAlign: 'center' }}><div className="card-b" style={{ padding: 36 }}>
    <div style={{ fontSize: 46, fontWeight: 800, color: 'var(--orange)' }}>{error.status || '!'}</div>
    <h2 style={{ margin: '6px 0' }}>{error.status === 403 ? 'Access restricted' : error.status === 404 ? 'Not found' : 'Something went wrong'}</h2>
    <p className="muted">{error.message}</p></div></div>;
}
