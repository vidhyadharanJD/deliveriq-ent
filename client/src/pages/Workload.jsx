/* Workload: free / available / busy / overloaded / on leave, open work and what was delivered recently. */
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { qs } from '../api';
import { Icon, Badge, Prio, Due, Empty, Loading, ErrorBox, useApi } from '../components/ui';
import { Modal, TSTATUS } from './Tasks';

export default function Workload() {
  const [sp, setSp] = useSearchParams();
  const team = sp.get('team') || ''; const days = sp.get('days') || '30';
  const { data, error } = useApi('/workload' + qs({ team, days }), [team, days]);
  const [open, setOpen] = useState(null);
  const [lvl, setLvl] = useState('');
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const rows = data.rows.filter((r) => !lvl || r.level === lvl);
  const set = (k) => (e) => setSp({ team, days, [k]: e.target.value });
  return <>
    <div className="page-head"><div><h1>Workload</h1><div className="sub">Busy at {data.thresholds.busy}+ open tasks, overloaded at {data.thresholds.over}+ (or {data.thresholds.hours}+ open estimated hours). Five open follow-up rows count as one task.</div></div>
      <div className="actions"><select className="mini-select" style={{ width: 'auto' }} value={team} onChange={set('team')}><option value="">All teams</option>{data.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        <select className="mini-select" style={{ width: 'auto' }} value={days} onChange={set('days')}>{[7, 30, 90].map((d) => <option key={d} value={d}>Last {d} days</option>)}</select></div></div>
    <div className="grid g4" style={{ gridTemplateColumns: 'repeat(5,minmax(0,1fr))', marginBottom: 16 }}>{Object.entries(data.levels).map(([k, [l, c]]) => <a key={k} href="#l" className={`card kpi lv ${lvl === k ? 'sel' : ''}`} onClick={(e) => { e.preventDefault(); setLvl(lvl === k ? '' : k); }}>
      <div className="card-b"><small><span className={`badge nodot b-${c}`}>{l}</span></small><b>{data.counts[k]}</b></div></a>)}</div>
    <div className="card">{rows.length ? <div className="table-wrap"><table className="t"><thead><tr><th>Person</th><th>Load</th><th>Open tasks</th><th>Est. hours</th><th>Overdue</th><th>High / Critical</th><th>On hold</th><th>Follow-ups</th>
      <th title={`Last ${data.days} days`}>Stages done</th><th title={`Last ${data.days} days`}>Tasks done</th><th title={`Last ${data.days} days`}>Hours logged</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.id}><td><a href="#p" onClick={(e) => { e.preventDefault(); setOpen(r); }}><b>{r.name}</b></a><div className="small muted">{[r.designation, r.teams.join(', ')].filter(Boolean).join(' · ')}</div></td>
        <td><span className={`badge nodot b-${r.color}`}>{r.label}</span>{r.leave && <div className="small muted">{r.leave.type}{r.leave.half ? ' (half)' : ''} to {r.leave.to}</div>}</td>
        <td className="num">{r.active}</td><td className="num">{r.est_hours || ''}</td><td className="num">{r.overdue ? <span className="badge b-red nodot">{r.overdue}</span> : ''}</td>
        <td className="num">{r.high || ''}</td><td className="num">{r.hold || ''}</td><td className="num">{r.followups || ''}</td>
        <td className="num">{r.stages_done || ''}</td><td className="num">{r.tasks_done || ''}</td><td className="num">{r.hours_logged || ''}</td></tr>)}</tbody></table></div>
      : <div className="card-b"><Empty icon="users">Nobody here.</Empty></div>}</div>
    {open && <Person p={open} onClose={() => setOpen(null)} />}
  </>;
}

function Person({ p, onClose }) {
  const { data } = useApi(`/workload/${p.id}`, [p.id]);
  return <Modal wide title={`${p.name} - open work`} onClose={onClose}>{!data ? <Loading /> : <>
    {data.tasks.length ? <table className="t"><tbody>{data.tasks.map((t) => <tr key={t.id}><td><Link to={`/tasks/${t.id}`}><b>{t.title}</b></Link><div className="small muted">{t.code} · {t.project_name}</div></td>
      <td><Prio p={t.priority} /></td><td><Due d={t.due_date} /></td><td><Badge map={TSTATUS} v={t.status} /></td></tr>)}</tbody></table> : <div className="card-b"><Empty icon="check">No open tasks.</Empty></div>}
    {data.followups.length > 0 && <><div className="card-h"><h3><Icon n="sheet" /> Follow-up items</h3></div>
      <table className="t"><tbody>{data.followups.map((r) => <tr key={r.id}><td>{r.title}</td><td className="small">{r.sheet_name}</td><td>{r.status}</td></tr>)}</tbody></table></>}
  </>}</Modal>;
}
