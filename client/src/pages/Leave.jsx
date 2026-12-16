/* Leave & WFH: my leave (apply, balances, history), approvals, team calendar, balances report + quotas, setup. */
import { useState } from 'react';
import { Link, NavLink, useParams, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api';
import { useAuth } from '../components/Layout';
import { Icon, Badge, Empty, Field, Loading, ErrorBox, useApi, useToast, fmtDate, todayIso } from '../components/ui';
import { Modal } from './Tasks';

export const LSTATUS = { PENDING: ['Pending', 'amber'], APPROVED: ['Approved', 'green'], REJECTED: ['Rejected', 'red'], CANCELLED: ['Cancelled', 'gray'] };
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const span = (r) => `${fmtDate(r.date_from)}${r.date_to !== r.date_from ? ` – ${fmtDate(r.date_to)}` : ''}${r.half_day ? ` (${r.half_day === 'FIRST' ? '1st' : '2nd'} half)` : ''}`;
const dd = (n) => `${Number(n)} day${Number(n) === 1 ? '' : 's'}`;
const TypeChip = ({ r }) => <span className={`badge nodot b-${r.color || 'blue'}`}>{r.type_code || r.code}</span>;

function Tabs({ me }) {
  const { data } = useApi('/leave');
  const L = ({ to, children, end }) => <NavLink to={to} end={end} className={({ isActive }) => (isActive ? 'active' : '')}>{children}</NavLink>;
  return <div className="tabs">
    <L to="/leave" end>My leave</L>
    {data && data.can_approve && <L to="/leave/approvals">Approvals{data.pending_approvals ? <span className="badge b-orange nodot" style={{ marginLeft: 6 }}>{data.pending_approvals}</span> : null}</L>}
    <L to="/leave/calendar">Team calendar</L>
    {['MD', 'AMD', 'HR'].includes(me.role) && <><L to="/leave/report">Balances</L><L to="/leave/setup">Setup</L></>}
  </div>;
}

export default function Leave() {
  const { user } = useAuth();
  const { view } = useParams();
  const title = { approvals: 'Leave approvals', calendar: 'Team leave calendar', report: 'Leave balances', setup: 'Leave setup' }[view] || 'Leave & WFH';
  return <>
    <div className="page-head"><div><h1>{title}</h1><div className="sub">Apply for leave or work from home; your reporting manager approves. Weekly offs and holidays are not counted.</div></div></div>
    <Tabs me={user} />
    {!view && <MyLeave />}
    {view === 'approvals' && <Approvals />}
    {view === 'calendar' && <Calendar />}
    {view === 'report' && <Report />}
    {view === 'setup' && <Setup />}
  </>;
}

/* ------------------------------------------------------------------ my leave */
function MyLeave() {
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const year = sp.get('year') || '';
  const { data, error, reload } = useApi('/leave' + qs({ year }), [year]);
  const [f, setF] = useState({ leave_type_id: '', date_from: todayIso(), date_to: todayIso(), half_day: '', reason: '', contact: '' });
  const [busy, setBusy] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value, ...(k === 'date_from' && (!f.date_to || f.date_to < e.target.value) ? { date_to: e.target.value } : {}) });
  const type = data.types.find((t) => String(t.id) === f.leave_type_id);
  const single = f.date_from && f.date_from === f.date_to;
  const apply = async (e) => {
    e.preventDefault(); setBusy(true);
    try {
      const r = await api.post('/leave', { ...f, half_day: single && type && type.allow_half ? f.half_day : '' });
      toast(`Request for ${dd(r.days)} sent to ${r.approver}.${r.over ? ' It is more than your remaining quota - the extra is counted as excess.' : ''}`, r.over ? 'warning' : undefined);
      setF({ ...f, reason: '', contact: '', half_day: '' }); reload();
    } catch (x) { toast(x.message, 'danger'); } finally { setBusy(false); }
  };
  const cancel = async (r) => { try { await api.post(`/leave/${r.id}/cancel`); toast('Request cancelled.'); reload(); } catch (x) { toast(x.message, 'danger'); } };
  const today = todayIso();
  return <>
    <div className="grid g4" style={{ marginBottom: 16 }}>{data.balances.map((b) => <div key={b.leave_type_id} className="card kpi"><div className="card-b">
      <small><span className={`badge nodot b-${b.color}`}>{b.code}</span> {b.name}</small>
      <b>{b.balance === null ? `${b.taken}` : b.balance}</b>
      <div className="small muted">{b.balance === null ? 'days used (no limit)' : `left of ${b.quota}${b.custom ? ' (custom)' : ''}`} · used {b.taken}{b.pending ? ` · ${b.pending} pending` : ''}</div>
      {b.excess > 0 && <div className="small"><span className="badge b-red nodot">{b.excess} over quota</span></div>}</div></div>)}</div>
    <div className="grid g-main">
      <div>
        <div className="card"><div className="card-h"><h2><Icon n="plus" /> Apply</h2><span className="muted small">Goes to {data.approver || 'HR'}</span></div>
          <form className="card-b form" onSubmit={apply}>
            <div className="row r3">
              <Field label="Type" req><select required value={f.leave_type_id} onChange={set('leave_type_id')}><option value="">Choose…</option>
                {data.types.map((t) => <option key={t.id} value={t.id}>{t.name}{t.kind === 'WFH' ? ' (WFH)' : ''}</option>)}</select></Field>
              <Field label="From" req><input type="date" required value={f.date_from} onChange={set('date_from')} /></Field>
              <Field label="To" req><input type="date" required min={f.date_from} value={f.date_to} onChange={set('date_to')} /></Field>
            </div>
            {single && type && type.allow_half && <Field label="Half day?"><select value={f.half_day} onChange={set('half_day')}><option value="">Full day</option><option value="FIRST">First half</option><option value="SECOND">Second half</option></select></Field>}
            <Field label="Reason" req><textarea rows={2} required maxLength={1000} value={f.reason} onChange={set('reason')} /></Field>
            <Field label="Contact while away" hint="Phone or note (optional)"><input type="text" maxLength={200} value={f.contact} onChange={set('contact')} /></Field>
            {type && type.description && <div className="note"><Icon n="info" sm /> {type.description}</div>}
            <div className="actions"><button className="btn primary" disabled={busy}><Icon n="send" sm /> {busy ? 'Sending…' : 'Send request'}</button></div>
          </form></div>
        <div className="card" style={{ marginTop: 16 }}><div className="card-h"><h3>My requests</h3>
          <div className="seg-mini">{[data.year - 1, data.year].map((y) => <button key={y} type="button" className={`btn sm ${y === data.year ? 'navy' : 'ghost'}`} onClick={() => setSp({ year: y })}>{y}</button>)}</div></div>
          {data.mine.length ? <table className="t"><thead><tr><th>Type</th><th>Dates</th><th>Days</th><th>Status</th><th /></tr></thead>
            <tbody>{data.mine.map((r) => <tr key={r.id}><td><TypeChip r={r} /> {r.type_name}</td><td>{span(r)}<div className="small muted">{r.reason}</div></td><td>{r.days}</td>
              <td><Badge map={LSTATUS} v={r.status} />{r.decided_by_name && r.status !== 'PENDING' && <div className="small muted">{r.decided_by_name}{r.decision_note ? `: ${r.decision_note}` : ''}</div>}</td>
              <td>{(r.status === 'PENDING' || (r.status === 'APPROVED' && r.date_from > today)) && <button type="button" className="btn ghost sm" onClick={() => cancel(r)}>Cancel</button>}</td></tr>)}</tbody></table>
            : <div className="card-b"><Empty icon="clock">No requests yet.</Empty></div>}</div>
      </div>
      <div className="card"><div className="card-h"><h3>Upcoming holidays</h3></div>
        {data.holidays.length ? <table className="t"><tbody>{data.holidays.map((x) => <tr key={x.hdate}><td>{fmtDate(x.hdate)}</td><td>{x.name}{Number(x.optional) ? <span className="muted small"> (optional)</span> : ''}</td></tr>)}</tbody></table>
          : <div className="card-b muted small">No holidays entered yet.</div>}
        <div className="card-b small muted">Leave year: {data.year_label}</div></div>
    </div>
  </>;
}

/* ------------------------------------------------------------------ approvals */
function Approvals() {
  const toast = useToast();
  const { data, error, reload } = useApi('/leave/approvals');
  const [dlg, setDlg] = useState(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const decide = async (r, action, note = '') => {
    try { await api.post(`/leave/${r.id}/decide`, { action, note }); toast(`${r.user_name}: ${{ approve: 'approved', reject: 'rejected', revoke: 'revoked' }[action]}.`); setDlg(null); reload(); } catch (x) { toast(x.message, 'danger'); }
  };
  return <>
    <div className="card"><div className="card-h"><h2><Icon n="inbox" /> Waiting for you ({data.pending.length})</h2></div>
      {data.pending.length ? <table className="t"><thead><tr><th>Person</th><th>Request</th><th>Balance</th><th>Their work due then</th><th /></tr></thead>
        <tbody>{data.pending.map((r) => <tr key={r.id}>
          <td><b>{r.user_name}</b><div className="small muted">{r.designation || ''}</div></td>
          <td><TypeChip r={r} /> {r.type_name} · <b>{dd(r.days)}</b><div>{span(r)}</div><div className="small muted">{r.reason}{r.contact ? ` · ${r.contact}` : ''}</div></td>
          <td className="small">{r.balance ? (r.balance.quota === null ? `${r.balance.taken} used` : <>{r.balance.balance} left of {r.balance.quota}{r.balance.taken + r.balance.pending > r.balance.quota && <div><span className="badge b-red nodot">exceeds quota</span></div>}</>) : '—'}</td>
          <td className="small">{r.impact.length ? r.impact.map((t) => <div key={t.id} className="ellip"><Link to={`/tasks/${t.id}`} title={t.code}>{t.title}</Link>{t.due_date ? <span className="muted"> · due {fmtDate(t.due_date)}</span> : ''}</div>) : <span className="muted">Nothing due</span>}</td>
          <td style={{ whiteSpace: 'nowrap' }}>{r.can_decide ? <><button type="button" className="btn primary sm" onClick={() => decide(r, 'approve')}><Icon n="check" sm /> Approve</button>{' '}
            <button type="button" className="btn ghost sm" onClick={() => setDlg({ r, action: 'reject', note: '' })}>Reject</button></> : <span className="muted small">Your own</span>}</td></tr>)}</tbody></table>
        : <div className="card-b"><Empty icon="check">Nothing to approve.</Empty></div>}</div>
    <div className="card" style={{ marginTop: 16 }}><div className="card-h"><h3>Recently decided</h3></div>
      {data.recent.length ? <table className="t"><tbody>{data.recent.map((r) => <tr key={r.id}><td><b>{r.user_name}</b></td><td><TypeChip r={r} /> {span(r)} · {dd(r.days)}</td>
        <td><Badge map={LSTATUS} v={r.status} /><div className="small muted">{r.decided_by_name}{r.decision_note ? `: ${r.decision_note}` : ''}</div></td>
        <td>{r.status === 'APPROVED' && <button type="button" className="btn ghost sm" onClick={() => setDlg({ r, action: 'revoke', note: '' })}>Revoke</button>}</td></tr>)}</tbody></table>
        : <div className="card-b muted small">No decisions yet.</div>}</div>
    {dlg && <Modal title={`${dlg.action === 'reject' ? 'Reject' : 'Revoke'} - ${dlg.r.user_name}`} onClose={() => setDlg(null)}><form className="card-b form" onSubmit={(e) => { e.preventDefault(); decide(dlg.r, dlg.action, dlg.note); }}>
      <Field label="Reason" req={dlg.action === 'reject'}><textarea rows={3} required={dlg.action === 'reject'} value={dlg.note} onChange={(e) => setDlg({ ...dlg, note: e.target.value })} /></Field>
      <div className="actions"><button className="btn danger">{dlg.action === 'reject' ? 'Reject request' : 'Revoke leave'}</button><button type="button" className="btn ghost" onClick={() => setDlg(null)}>Back</button></div>
    </form></Modal>}
  </>;
}

/* ------------------------------------------------------------------ calendar */
function Calendar() {
  const [sp, setSp] = useSearchParams();
  const m = sp.get('m') || ''; const team = sp.get('team') || '';
  const { data, error } = useApi('/leave/calendar' + qs({ m, team }), [m, team]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const [y, mo] = data.month.split('-').map(Number);
  const shift = (n) => { const d = new Date(Date.UTC(y, mo - 1 + n, 1)); setSp({ m: d.toISOString().slice(0, 7), ...(team ? { team } : {}) }); };
  const first = new Date(Date.UTC(y, mo - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const cells = [];
  for (let i = 0; i < lead; i += 1) cells.push(null);
  for (let d = data.first; d <= data.last; d = new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10)) cells.push(d);
  while (cells.length % 7) cells.push(null);
  const hol = Object.fromEntries(data.holidays.map((x) => [x.hdate, x]));
  const off = new Set(data.weekly_off);
  return <>
    {data.away_today.length > 0 && <div className="card" style={{ marginBottom: 16 }}><div className="card-b"><b>Today - on leave / WFH:</b> {data.away_today.map((a, i) => <span key={i} className={`badge nodot b-${a.color}`} style={{ marginLeft: 6 }}>{a.user_name} · {a.kind === 'WFH' ? 'WFH' : a.type_name}{a.half_day ? ' (half)' : ''}</span>)}</div></div>}
    <div className="card"><div className="card-h"><h2><Icon n="clock" /> {MONTHS[mo - 1]} {y}</h2>
      <div className="actions"><select className="mini-select" style={{ width: 'auto' }} value={team} onChange={(e) => setSp({ ...(m ? { m } : {}), ...(e.target.value ? { team: e.target.value } : {}) })}><option value="">Everyone</option>{data.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        <button type="button" className="btn ghost sm" onClick={() => shift(-1)}>‹ Prev</button><button type="button" className="btn ghost sm" onClick={() => setSp({})}>This month</button><button type="button" className="btn ghost sm" onClick={() => shift(1)}>Next ›</button></div></div>
      <div className="lcal">{WEEKDAYS.map((w) => <div key={w} className="lcal-h">{w}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={i} className="lcal-c out" />;
          const wd = (new Date(d).getUTCDay() + 6) % 7;
          const items = data.rows.filter((r) => r.date_from <= d && r.date_to >= d);
          return <div key={i} className={`lcal-c${off.has(wd) ? ' off' : ''}${hol[d] ? ' hol' : ''}${d === data.today ? ' today' : ''}`}>
            <div className="lcal-d">{Number(d.slice(8))}</div>
            {hol[d] && <div className="lcal-hol">{hol[d].name}</div>}
            {!off.has(wd) && !hol[d] && items.map((r) => <div key={r.id} className={`lcal-e b-${r.color}${r.status === 'PENDING' ? ' pend' : ''}`} title={`${r.user_name} · ${r.type_name}${r.status === 'PENDING' ? ' (pending)' : ''}${r.reason ? ` · ${r.reason}` : ''}`}>
              {r.user_name.split(' ')[0]} · {r.type_code}{r.half_day ? ' ½' : ''}</div>)}
          </div>;
        })}</div>
      <div className="card-b small muted">Dashed = waiting for approval. Grey days are weekly offs; holidays are shown in orange.</div></div>
  </>;
}

/* ------------------------------------------------------------------ balances report (MD / AMD / HR) */
function Report() {
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const year = sp.get('year') || '';
  const { data, error, reload } = useApi('/leave/report' + qs({ year }), [year]);
  const [edit, setEdit] = useState(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const save = async (e) => {
    e.preventDefault();
    try { await api.put('/leave/quota', { user_id: edit.user.id, year: data.year, leave_type_id: edit.b.leave_type_id, quota: edit.quota }); toast('Quota saved.'); setEdit(null); reload(); } catch (x) { toast(x.message, 'danger'); }
  };
  return <div className="card"><div className="card-h"><h2>Leave year {data.year_label}{data.excess ? <span className="badge b-red nodot" style={{ marginLeft: 8 }}>{data.excess} over quota</span> : null}</h2>
    <div className="seg-mini">{[data.year - 1, data.year, data.year + 1].map((y) => <button key={y} type="button" className={`btn sm ${y === data.year ? 'navy' : 'ghost'}`} onClick={() => setSp({ year: y })}>{y}</button>)}</div></div>
    <div className="table-wrap"><table className="t"><thead><tr><th>Person</th>{data.types.map((t) => <th key={t.id}>{t.code}<div className="small muted">{t.annual_quota === null ? 'no limit' : `${Number(t.annual_quota)} / yr`}</div></th>)}</tr></thead>
      <tbody>{data.rows.map((u) => <tr key={u.id}><td><b>{u.name}</b><div className="small muted">{[u.employee_code, u.manager && `reports to ${u.manager}`].filter(Boolean).join(' · ')}</div></td>
        {u.balances.map((b) => <td key={b.leave_type_id} className="small">
          <a href="#q" onClick={(e) => { e.preventDefault(); setEdit({ user: u, b, quota: b.custom ? String(b.quota) : '' }); }} title="Change this person's quota">
            {b.quota === null ? `${b.taken} used` : <><b>{b.balance}</b> left</>}</a>
          {b.quota !== null && <div className="muted">{b.taken} / {b.quota}{b.custom ? '*' : ''}{b.pending ? ` · ${b.pending} pend.` : ''}</div>}
          {b.excess > 0 && <span className="badge b-red nodot">+{b.excess}</span>}</td>)}</tr>)}</tbody></table></div>
    <div className="card-b small muted">* custom quota for that person. Click a cell to change it.</div>
    {edit && <Modal title={`${edit.user.name} · ${edit.b.name} · ${data.year}`} onClose={() => setEdit(null)}><form className="card-b form" onSubmit={save}>
      <Field label="Quota (days)" hint="Leave empty to use the default for this leave type."><input type="number" min="0" max="366" step="0.5" value={edit.quota} onChange={(e) => setEdit({ ...edit, quota: e.target.value })} autoFocus /></Field>
      <div className="actions"><button className="btn primary"><Icon n="check" sm /> Save</button><button type="button" className="btn ghost" onClick={() => setEdit(null)}>Cancel</button></div>
    </form></Modal>}
  </div>;
}

/* ------------------------------------------------------------------ setup (MD / AMD / HR) */
function Setup() {
  const toast = useToast();
  const [hy, setHy] = useState('');
  const { data, error, reload } = useApi('/leave/setup' + qs({ year: hy }), [hy]);
  const [t, setT] = useState(null);
  const [hol, setHol] = useState({ hdate: '', name: '', optional: false });
  const [st, setSt] = useState(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const s = st || { leave_year_start: data.leave_year_start, weekly_off: data.weekly_off };
  const run = async (fn, msg) => { try { await fn(); toast(msg); reload(); return true; } catch (x) { toast(x.message, 'danger'); return false; } };
  const saveType = async (e) => { e.preventDefault(); if (await run(() => api.post('/leave/types', t), 'Leave type saved.')) setT(null); };
  const addHol = async (e) => { e.preventDefault(); if (await run(() => api.post('/holidays', hol), 'Holiday saved.')) setHol({ hdate: '', name: '', optional: false }); };
  const year = Number(data.holiday_year);
  return <div className="grid g2">
    <div>
      <div className="card"><div className="card-h"><h2>Leave types</h2><button type="button" className="btn primary sm" onClick={() => setT({ code: '', name: '', kind: 'LEAVE', annual_quota: '', paid: true, allow_half: true, color: 'blue', description: '', is_active: true })}><Icon n="plus" sm /> Add</button></div>
        <table className="t"><tbody>{data.types.map((x) => <tr key={x.id} className={Number(x.is_active) ? '' : 'muted'}>
          <td><span className={`badge nodot b-${x.color}`}>{x.code}</span> <b>{x.name}</b><div className="small muted">{x.kind === 'WFH' ? 'Work from home' : Number(x.paid) ? 'Paid' : 'Unpaid'}{Number(x.allow_half) ? ' · half days' : ''}{Number(x.is_active) ? '' : ' · inactive'}</div></td>
          <td>{x.annual_quota === null ? 'No limit' : `${Number(x.annual_quota)} days / year`}</td>
          <td><button type="button" className="btn ghost sm" onClick={() => setT({ ...x, annual_quota: x.annual_quota ?? '', paid: !!Number(x.paid), allow_half: !!Number(x.allow_half), is_active: !!Number(x.is_active), description: x.description || '' })}><Icon n="edit" sm /></button></td></tr>)}</tbody></table></div>
      <div className="card" style={{ marginTop: 16 }}><div className="card-h"><h2>Leave year &amp; weekly off</h2></div><div className="card-b form">
        <Field label="Leave year starts in"><select value={s.leave_year_start} onChange={(e) => setSt({ ...s, leave_year_start: Number(e.target.value) })}>{MONTHS.map((n, i) => <option key={n} value={i + 1}>{n}</option>)}</select></Field>
        <Field label="Weekly off (not counted as leave)"><div className="chk-row">{WEEKDAYS.map((w, i) => <label key={w} className="chk"><input type="checkbox" checked={s.weekly_off.includes(i)}
          onChange={(e) => setSt({ ...s, weekly_off: e.target.checked ? [...s.weekly_off, i] : s.weekly_off.filter((x) => x !== i) })} /> {w}</label>)}</div></Field>
        <div className="actions"><button type="button" className="btn primary" onClick={() => run(() => api.put('/leave/settings', s), 'Settings saved.').then(() => setSt(null))}><Icon n="check" sm /> Save</button></div>
        <div className="small muted">Timesheet reminders stay Monday-Friday; people on approved full-day leave are not reminded or reported.</div></div></div>
    </div>
    <div className="card"><div className="card-h"><h2>Holidays {year}</h2><div className="seg-mini">{[year - 1, year + 1].map((y) => <button key={y} type="button" className="btn ghost sm" onClick={() => setHy(String(y))}>{y}</button>)}</div></div>
      <form className="card-b form" onSubmit={addHol}><div className="row r3">
        <Field label="Date" req><input type="date" required value={hol.hdate} onChange={(e) => setHol({ ...hol, hdate: e.target.value })} /></Field>
        <Field label="Name" req><input type="text" required maxLength={100} value={hol.name} onChange={(e) => setHol({ ...hol, name: e.target.value })} /></Field>
        <Field label="Optional?"><label className="chk"><input type="checkbox" checked={hol.optional} onChange={(e) => setHol({ ...hol, optional: e.target.checked })} /> Optional holiday</label></Field></div>
        <div className="actions"><button className="btn navy sm"><Icon n="plus" sm /> Add holiday</button></div></form>
      {data.holidays.length ? <table className="t"><tbody>{data.holidays.map((x) => <tr key={x.id}><td>{fmtDate(x.hdate)}</td><td>{x.name}{Number(x.optional) ? <span className="muted small"> (optional - still a working day)</span> : ''}</td>
        <td><button type="button" className="btn ghost sm" onClick={() => run(() => api.del(`/holidays/${x.id}`), 'Holiday removed.')}><Icon n="trash" sm /></button></td></tr>)}</tbody></table>
        : <div className="card-b muted small">No holidays for {year}.</div>}</div>
    {t && <Modal title={t.id ? `Edit ${t.code}` : 'New leave type'} onClose={() => setT(null)}><form className="card-b form" onSubmit={saveType}>
      <div className="row"><Field label="Code" req><input type="text" required maxLength={8} value={t.code} onChange={(e) => setT({ ...t, code: e.target.value.toUpperCase() })} placeholder="CL" /></Field>
        <Field label="Name" req><input type="text" required maxLength={100} value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} placeholder="Casual Leave" /></Field></div>
      <div className="row r3"><Field label="Kind"><select value={t.kind} onChange={(e) => setT({ ...t, kind: e.target.value })}><option value="LEAVE">Leave (away)</option><option value="WFH">Work from home</option></select></Field>
        <Field label="Days per year" hint="Empty = no limit"><input type="number" min="0" max="366" step="0.5" value={t.annual_quota} onChange={(e) => setT({ ...t, annual_quota: e.target.value })} /></Field>
        <Field label="Colour"><select value={t.color} onChange={(e) => setT({ ...t, color: e.target.value })}>{data.colors.map((c) => <option key={c}>{c}</option>)}</select></Field></div>
      <div className="chk-row"><label className="chk"><input type="checkbox" checked={t.paid} onChange={(e) => setT({ ...t, paid: e.target.checked })} /> Paid</label>
        <label className="chk"><input type="checkbox" checked={t.allow_half} onChange={(e) => setT({ ...t, allow_half: e.target.checked })} /> Half days allowed</label>
        <label className="chk"><input type="checkbox" checked={t.is_active} onChange={(e) => setT({ ...t, is_active: e.target.checked })} /> Active</label></div>
      <Field label="Note for employees"><input type="text" maxLength={500} value={t.description} onChange={(e) => setT({ ...t, description: e.target.value })} /></Field>
      <div className="actions"><button className="btn primary"><Icon n="check" sm /> Save</button><button type="button" className="btn ghost" onClick={() => setT(null)}>Cancel</button></div>
    </form></Modal>}
  </div>;
}
