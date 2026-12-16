/* Support roster: on duty now, 7-day grid per team and shift, and (for managers) shifts + assignments. */
import { useState } from 'react';
import { api } from '../api';
import { Icon, Empty, Field, Loading, ErrorBox, useApi, useToast, fmtDate, todayIso } from '../components/ui';

export default function Support() {
  const toast = useToast();
  const { data, error, reload } = useApi('/support');
  const [f, setF] = useState({ team_id: '', shift_id: '', user_id: '', backup_id: '', client_id: '', date_from: todayIso(), date_to: '', notes: '' });
  const [sh, setSh] = useState({ team_id: '', name: '', start_time: '09:00', end_time: '18:00' });
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const manage = data.manage_team_ids.length > 0;
  const myTeams = data.teams.filter((t) => data.manage_team_ids.includes(t.id));
  const run = async (fn, msg) => { try { await fn(); toast(msg); reload(); return true; } catch (x) { toast(x.message, 'danger'); return false; } };
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value, ...(k === 'team_id' ? { shift_id: '' } : {}) });
  const away = (uid) => (data.away[uid] || []);
  const assign = async (e) => { e.preventDefault(); if (await run(() => api.post('/support/roster', f), 'Support person assigned.')) setF({ ...f, user_id: '', backup_id: '', notes: '' }); };
  const addShift = async (e) => { e.preventDefault(); if (await run(() => api.post('/support/shifts', sh), 'Shift added.')) setSh({ ...sh, name: '' }); };
  return <>
    <div className="page-head"><div><h1>Support Roster</h1><div className="sub">Who to call, per team and shift (India time). Update your phone number in Profile so it shows here.</div></div></div>
    <div className="card" style={{ marginBottom: 16 }}><div className="card-h"><h2><Icon n="shield" /> On duty now</h2></div>
      {data.on_duty.length ? <table className="t"><thead><tr><th>Team</th><th>Shift</th><th>Client</th><th>Support person</th><th>Backup</th></tr></thead>
        <tbody>{data.on_duty.map((d, i) => <tr key={i}><td><b>{d.team_name}</b></td><td>{d.shift} <span className="muted small">{d.start_time}-{d.end_time}</span></td><td>{d.client_name || 'All clients'}</td>
          <td><b>{d.user_name}</b>{d.phone && <div><a href={`tel:${d.phone}`}>{d.phone}</a></div>}{d.notes && <div className="small muted">{d.notes}</div>}</td>
          <td>{d.backup_name ? <>{d.backup_name}{d.backup_phone && <div><a href={`tel:${d.backup_phone}`}>{d.backup_phone}</a></div>}</> : <span className="muted">—</span>}</td></tr>)}</tbody></table>
        : <div className="card-b"><Empty icon="shield">Nobody is rostered for the current time.</Empty></div>}</div>
    <div className="card" style={{ marginBottom: 16 }}><div className="card-h"><h2>Next 7 days</h2></div>
      {data.grid.length ? <div className="table-wrap"><table className="t roster"><thead><tr><th>Team · shift</th>{data.days.map((d) => <th key={d.date}>{d.label}</th>)}</tr></thead>
        <tbody>{data.grid.flatMap((g) => g.shifts.map((s, si) => <tr key={`${g.team_id}-${s.id}`}>
          <td>{si === 0 && <b>{g.team_name}</b>}<div className="small">{s.name} <span className="muted">{s.start_time}-{s.end_time}</span></div></td>
          {s.days.map((list, i) => <td key={i} className="small">{list.length ? list.map((r) => <div key={r.id}><b>{r.user_name}</b>{r.client_name ? <span className="muted"> · {r.client_name}</span> : ''}{r.backup_name && <div className="muted">backup {r.backup_name}</div>}</div>) : <span className="badge b-red nodot">Nobody</span>}</td>)}
        </tr>))}</tbody></table></div>
        : <div className="card-b"><Empty icon="clock">No shifts yet.{manage ? ' Add shifts for a team below.' : ''}</Empty></div>}</div>
    {manage && <div className="grid g-main">
      <div className="card"><div className="card-h"><h2>Assign support</h2></div><form className="card-b form" onSubmit={assign}>
        <div className="row"><Field label="Team" req><select required value={f.team_id} onChange={set('team_id')}><option value="">Choose…</option>{myTeams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
          <Field label="Shift" req><select required value={f.shift_id} onChange={set('shift_id')}><option value="">Choose…</option>{data.shifts.filter((s) => String(s.team_id) === f.team_id).map((s) => <option key={s.id} value={s.id}>{s.name} ({s.start_time}-{s.end_time})</option>)}</select></Field></div>
        <div className="row"><Field label="Support person" req><select required value={f.user_id} onChange={set('user_id')}><option value="">Choose…</option>{data.people.map((p) => <option key={p.id} value={p.id}>{p.name}{away(p.id).length ? ' (on leave this week)' : ''}</option>)}</select></Field>
          <Field label="Backup"><select value={f.backup_id} onChange={set('backup_id')}><option value="">—</option>{data.people.filter((p) => String(p.id) !== f.user_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field></div>
        <div className="row r3"><Field label="Client" hint="Empty = all clients"><select value={f.client_id} onChange={set('client_id')}><option value="">All clients</option>{data.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="From" req><input type="date" required value={f.date_from} onChange={set('date_from')} /></Field>
          <Field label="To" hint="Empty = until changed"><input type="date" min={f.date_from} value={f.date_to} onChange={set('date_to')} /></Field></div>
        <Field label="Notes"><input type="text" maxLength={500} value={f.notes} onChange={set('notes')} placeholder="e.g. escalate P1 to the DBA lead" /></Field>
        <div className="actions"><button className="btn primary"><Icon n="check" sm /> Assign</button></div></form>
        <div className="card-h"><h3>Current assignments</h3></div>
        {data.entries.length ? <table className="t"><tbody>{data.entries.filter((e) => data.manage_team_ids.includes(e.team_id)).map((e) => <tr key={e.id}>
          <td><b>{e.user_name}</b>{e.backup_name && <div className="small muted">backup {e.backup_name}</div>}</td><td className="small">{e.team_name} · {e.shift_name}{e.client_name ? ` · ${e.client_name}` : ''}</td>
          <td className="small">{fmtDate(e.date_from)} → {e.date_to ? fmtDate(e.date_to) : 'ongoing'}</td>
          <td><button type="button" className="btn ghost sm" onClick={() => run(() => api.post(`/support/roster/${e.id}/end`), 'Assignment ended.')}>End</button></td></tr>)}</tbody></table>
          : <div className="card-b muted small">No assignments.</div>}
      </div>
      <div className="card"><div className="card-h"><h2>Shifts</h2></div><div className="card-b">
        {myTeams.map((t) => { const ts = data.shifts.filter((s) => s.team_id === t.id); return <div key={t.id} className="shift-team">
          <b>{t.name}</b>{ts.length ? <ul className="div-list">{ts.map((s) => <li key={s.id}><span>{s.name} <span className="muted small">{s.start_time}-{s.end_time}</span></span>
            <button type="button" className="btn ghost sm" onClick={() => run(() => api.post('/support/shifts', { team_id: t.id, action: 'delete', shift_id: s.id }), 'Shift removed.')}><Icon n="trash" sm /></button></li>)}</ul>
            : <div><button type="button" className="btn ghost sm" onClick={() => run(() => api.post('/support/shifts', { team_id: t.id, action: 'defaults' }), 'Morning + Night shifts added.')}>Add Morning 08-20 + Night 20-08</button></div>}</div>; })}
        <form className="form" onSubmit={addShift} style={{ marginTop: 12 }}>
          <Field label="Add a shift to"><select required value={sh.team_id} onChange={(e) => setSh({ ...sh, team_id: e.target.value })}><option value="">Team…</option>{myTeams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
          <div className="row r3"><Field label="Name"><input type="text" required maxLength={40} value={sh.name} onChange={(e) => setSh({ ...sh, name: e.target.value })} placeholder="General" /></Field>
            <Field label="Start"><input type="time" required value={sh.start_time} onChange={(e) => setSh({ ...sh, start_time: e.target.value })} /></Field>
            <Field label="End"><input type="time" required value={sh.end_time} onChange={(e) => setSh({ ...sh, end_time: e.target.value })} /></Field></div>
          <button className="btn navy sm"><Icon n="plus" sm /> Add shift</button></form>
      </div></div>
    </div>}
  </>;
}
