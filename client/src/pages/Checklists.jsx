/* Recurring checklists: list, create / edit, history, and doing one period's run. */
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api';
import { Icon, Badge, Empty, Field, Loading, ErrorBox, useApi, useToast, fmtDate } from '../components/ui';

export const RUN = { DONE: ['Done', 'green'], LATE: ['Done late', 'amber'], IN_PROGRESS: ['In progress', 'blue'], PENDING: ['Not started', 'gray'], OVERDUE: ['Overdue', 'red'], MISSED: ['Missed', 'red'] };
const FREQ = { DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly' };
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const when = (c) => (c.frequency === 'DAILY' ? `every day by ${c.due_time}` : c.frequency === 'WEEKLY' ? `every ${WEEKDAYS[c.weekday]} by ${c.due_time}` : `day ${c.month_day} of each month by ${c.due_time}`);
const who = (c) => c.assignee_name || (c.team_name ? `${c.team_name} (anyone)` : '—');

/* ------------------------------------------------------------------ list */
export function ChecklistList() {
  const [sp, setSp] = useSearchParams();
  const freq = sp.get('freq') || '';
  const { data, error } = useApi('/checklists' + qs({ freq }), [freq]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return <>
    <div className="page-head"><div><h1>Checklists</h1><div className="sub">Recurring checks (backups, health checks, month-end) - ticked every day, week or month.</div></div>
      {data.can_create && <div className="actions"><Link className="btn primary" to="/checklists/new"><Icon n="plus" sm /> New checklist</Link></div>}</div>
    {data.mine.length > 0 && <div className="card" style={{ marginBottom: 16 }}><div className="card-h"><h2><Icon n="checkCircle" /> To do now ({data.mine.length})</h2></div>
      <table className="t"><tbody>{data.mine.map((m) => <tr key={m.id}><td><b>{m.name}</b><div className="small muted">{m.label} · due {m.due.slice(11)}{m.team ? ` · ${m.team_name} - anyone can take it` : ''}</div></td>
        <td><Badge map={RUN} v={m.state} /></td><td><Link className="btn primary sm" to={`/checklists/${m.id}/run?period=${m.period}`}>Open</Link></td></tr>)}</tbody></table></div>}
    <div className="tabs">{[['', 'All'], ['DAILY', 'Daily'], ['WEEKLY', 'Weekly'], ['MONTHLY', 'Monthly']].map(([k, l]) => <a key={k} className={freq === k ? 'active' : ''} onClick={() => setSp(k ? { freq: k } : {})}>{l}</a>)}</div>
    <div className="card">{data.rows.length ? <table className="t"><thead><tr><th>Checklist</th><th>Who</th><th>When</th><th>This period</th><th>On time %</th></tr></thead>
      <tbody>{data.rows.map((c) => <tr key={c.id}><td><Link to={`/checklists/${c.id}`}><b>{c.name}</b></Link><div className="small muted">{[c.client_name, c.project_code].filter(Boolean).join(' · ')}</div></td>
        <td>{who(c)}</td><td className="small">{FREQ[c.frequency]} · {when(c)}</td>
        <td>{c.current ? <><Badge map={RUN} v={c.current.state} />{c.current.run && c.current.run.done_by_name && <div className="small muted">{c.current.run.done_by_name}</div>}</> : '—'}</td>
        <td>{c.compliance === null ? <span className="muted">—</span> : <span className={`badge nodot ${c.compliance >= 90 ? 'b-green' : c.compliance >= 70 ? 'b-amber' : 'b-red'}`}>{c.compliance}%</span>}</td></tr>)}</tbody></table>
      : <div className="card-b"><Empty icon="checkCircle">No checklists{freq ? ' for this frequency' : ''}.{data.can_create ? ' Create one - e.g. "Daily DB health check" for the cloud team.' : ''}</Empty></div>}</div>
  </>;
}

/* ------------------------------------------------------------------ create / edit */
const BLANK = { name: '', description: '', frequency: 'DAILY', due_time: '10:00', weekday: 0, month_day: 1, team_id: '', assignee_id: '', client_id: '', project_id: '', expected_minutes: '', is_active: true, items: [{ item_text: '', required: true }] };
export function ChecklistForm() {
  const { id } = useParams();
  const nav = useNavigate(); const toast = useToast();
  const { data } = useApi(id ? `/checklists/${id}` : null, [id]);
  const { data: teams } = useApi('/teams'); const { data: people } = useApi('/people');
  const { data: clients } = useApi('/clients'); const { data: projects } = useApi('/projects');
  const [f, setF] = useState(id ? null : BLANK);
  useEffect(() => {
    if (data) { const c = data.checklist; setF({ ...BLANK, ...Object.fromEntries(Object.keys(BLANK).map((k) => [k, c[k] ?? BLANK[k]])), is_active: !!Number(c.is_active), items: data.items.map((i) => ({ id: i.id, item_text: i.item_text, required: i.required })) }); }
  }, [data]);
  if (!f) return <Loading />;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const setItem = (i, k, v) => setF({ ...f, items: f.items.map((x, j) => (j === i ? { ...x, [k]: v } : x)) });
  const move = (i, d) => { const it = [...f.items]; const [x] = it.splice(i, 1); it.splice(i + d, 0, x); setF({ ...f, items: it }); };
  const save = async (e) => {
    e.preventDefault();
    try {
      if (id) { await api.put(`/checklists/${id}`, f); toast('Checklist saved.'); nav(`/checklists/${id}`); }
      else { const r = await api.post('/checklists', f); toast('Checklist created.'); nav(`/checklists/${r.id}`); }
    } catch (x) { toast(x.message, 'danger'); }
  };
  return <>
    <div className="page-head"><div><h1>{id ? 'Edit checklist' : 'New checklist'}</h1><div className="sub">Assign it to one person, or to a team - then anyone in the team takes it each period.</div></div></div>
    <form className="grid g-main" onSubmit={save}>
      <div className="card"><div className="card-b form">
        <Field label="Name" req><input type="text" required maxLength={200} value={f.name} onChange={set('name')} placeholder="e.g. Daily DB backup & health check" /></Field>
        <Field label="Instructions"><textarea rows={2} value={f.description || ''} onChange={set('description')} /></Field>
        <h3 style={{ margin: '12px 0 6px' }}>Items to tick</h3>
        {f.items.map((it, i) => <div key={i} className="cl-item">
          <span className="muted small">{i + 1}.</span>
          <input type="text" maxLength={300} value={it.item_text} onChange={(e) => setItem(i, 'item_text', e.target.value)} placeholder="What to check" />
          <label className="chk small"><input type="checkbox" checked={it.required} onChange={(e) => setItem(i, 'required', e.target.checked)} /> Required</label>
          <button type="button" className="iconbtn" disabled={i === 0} onClick={() => move(i, -1)}><Icon n="up" sm /></button>
          <button type="button" className="iconbtn" disabled={i === f.items.length - 1} onClick={() => move(i, 1)}><Icon n="down" sm /></button>
          <button type="button" className="iconbtn" onClick={() => setF({ ...f, items: f.items.filter((_, j) => j !== i) })}><Icon n="trash" sm /></button></div>)}
        <button type="button" className="btn ghost sm" onClick={() => setF({ ...f, items: [...f.items, { item_text: '', required: true }] })}><Icon n="plus" sm /> Add item</button>
      </div></div>
      <div className="card"><div className="card-b form">
        <div className="row"><Field label="How often"><select value={f.frequency} onChange={set('frequency')}>{Object.entries(FREQ).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="Due by (time)"><input type="time" value={f.due_time} onChange={set('due_time')} /></Field></div>
        {f.frequency === 'WEEKLY' && <Field label="Day of the week"><select value={f.weekday} onChange={set('weekday')}>{WEEKDAYS.map((w, i) => <option key={w} value={i}>{w}</option>)}</select></Field>}
        {f.frequency === 'MONTHLY' && <Field label="Day of the month" hint="1-28"><input type="number" min="1" max="28" value={f.month_day} onChange={set('month_day')} /></Field>}
        <Field label="Person"><select value={f.assignee_id || ''} onChange={set('assignee_id')}><option value="">— Anyone in the team —</option>{(people || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Team"><select value={f.team_id || ''} onChange={set('team_id')}><option value="">—</option>{(teams || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        <div className="row"><Field label="Client"><select value={f.client_id || ''} onChange={set('client_id')}><option value="">—</option>{(clients || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Project"><select value={f.project_id || ''} onChange={set('project_id')}><option value="">—</option>{(projects || []).map((p) => <option key={p.id} value={p.id}>{p.code}</option>)}</select></Field></div>
        <Field label="Expected minutes"><input type="number" min="1" value={f.expected_minutes || ''} onChange={set('expected_minutes')} /></Field>
        {id && <label className="chk"><input type="checkbox" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} /> Active</label>}
        <div className="actions" style={{ marginTop: 12 }}><button className="btn primary"><Icon n="check" sm /> Save</button><button type="button" className="btn ghost" onClick={() => nav(-1)}>Cancel</button></div>
      </div></div>
    </form>
  </>;
}

/* ------------------------------------------------------------------ detail + history */
export function ChecklistView() {
  const { id } = useParams();
  const { data, error } = useApi(`/checklists/${id}`, [id]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const c = data.checklist;
  return <>
    <div className="page-head"><div><h1>{c.name}</h1><div className="sub">{FREQ[c.frequency]} · {when(c)} · {who(c)}{c.owner_name ? ` · owner ${c.owner_name}` : ''}{Number(c.is_active) ? '' : ' · inactive'}</div></div>
      <div className="actions">{data.history[0] && (data.can_perform || data.can_manage) && <Link className="btn primary" to={`/checklists/${c.id}/run?period=${data.history[0].key}`}><Icon n="checkCircle" sm /> Open {data.history[0].label}</Link>}
        {data.can_manage && <Link className="btn ghost" to={`/checklists/${c.id}/edit`}><Icon n="edit" sm /> Edit</Link>}</div></div>
    <div className="grid g4" style={{ marginBottom: 16 }}>
      <div className="card kpi"><div className="card-b"><small>On time / done</small><b>{data.compliance === null ? '—' : `${data.compliance}%`}</b></div></div>
      <div className="card kpi"><div className="card-b"><small>Average time</small><b>{data.avg_minutes ? `${data.avg_minutes} min` : '—'}</b>{c.expected_minutes ? <div className="small muted">expected {c.expected_minutes} min</div> : null}</div></div>
      <div className="card kpi"><div className="card-b"><small>Items</small><b>{data.items.length}</b></div></div>
      <div className="card kpi"><div className="card-b"><small>Periods so far</small><b>{data.history.length}</b></div></div></div>
    <div className="grid g-main">
      <div className="card"><div className="card-h"><h3>History</h3></div>
        <table className="t"><thead><tr><th>Period</th><th>Status</th><th>Done by</th><th>Time</th><th>Note</th><th /></tr></thead>
          <tbody>{data.history.map((x) => <tr key={x.key}><td>{x.label}</td><td><Badge map={RUN} v={x.state} /></td><td>{x.run ? x.run.done_by_name || '—' : '—'}</td>
            <td>{x.run && x.run.minutes ? `${x.run.minutes} min` : ''}</td><td className="small">{x.run ? x.run.note : ''}</td>
            <td>{(data.can_perform || data.can_manage) && <Link className="btn ghost sm" to={`/checklists/${c.id}/run?period=${x.key}`}>Open</Link>}</td></tr>)}</tbody></table></div>
      <div className="card"><div className="card-h"><h3>Items</h3></div><div className="card-b">
        <ol className="cl-list">{data.items.map((i) => <li key={i.id}>{i.item_text}{!i.required && <span className="muted small"> (optional)</span>}</li>)}</ol>
        {c.description && <p className="small muted pre">{c.description}</p>}</div></div>
    </div>
  </>;
}

/* ------------------------------------------------------------------ do a run */
export function ChecklistRun() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const toast = useToast();
  const period = sp.get('period') || '';
  const { data, error, reload } = useApi(`/checklists/${id}/run` + qs({ period }), [id, period]);
  const [vals, setVals] = useState({});
  const [note, setNote] = useState('');
  const [mins, setMins] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!data) return;
    setVals(Object.fromEntries(data.items.map((i) => [i.id, { checked: i.checked, note: i.note || '' }])));
    setNote((data.run && data.run.note) || '');
  }, [data]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const c = data.checklist; const run = data.run;
  const started = run && run.started_at && run.status !== 'PENDING';
  const act = async (action) => {
    setBusy(true);
    try {
      const r = await api.post(`/checklists/${id}/run`, { action, period: data.period.key, note, minutes: mins, items: Object.entries(vals).map(([k, v]) => ({ item_id: Number(k), checked: v.checked ? 1 : 0, note: v.note })) });
      toast({ start: 'Started - it is yours for this period.', save: 'Progress saved.', complete: `Completed${r.minutes ? ` in ${r.minutes} min` : ''}${r.late ? ' (late)' : ''}.`, release: 'Released to the team.', reopen: 'Reopened.' }[action]); reload();
    } catch (x) { toast(x.message, 'danger'); } finally { setBusy(false); }
  };
  const ticked = Object.values(vals).filter((v) => v.checked).length;
  return <>
    <div className="page-head"><div><div className="small muted"><Link to={`/checklists/${id}`}>{c.name}</Link></div><h1>{data.period.label}</h1>
      <div className="sub"><Badge map={RUN} v={data.state} /> due {fmtDate(data.period.due.slice(0, 10))} {data.period.due.slice(11)}{run && run.done_by_name ? ` · ${run.status === 'DONE' ? 'done' : 'taken'} by ${run.done_by_name}` : ''}{run && run.minutes ? ` · ${run.minutes} min` : ''}</div></div>
      <div className="actions">
        {data.can_release && <button type="button" className="btn ghost" disabled={busy} onClick={() => act('release')}>Release to team</button>}
        {data.can_manage && run && run.status === 'DONE' && <button type="button" className="btn ghost" disabled={busy} onClick={() => act('reopen')}>Reopen</button>}
      </div></div>
    {data.taken_by_other && <div className="note o" style={{ marginBottom: 16 }}><Icon n="info" sm /> {run.done_by_name} is doing this one for {data.period.label}.</div>}
    <div className="card"><div className="card-h"><h2><Icon n="checkCircle" /> {ticked} of {data.items.length} ticked</h2></div>
      <table className="t cl-run"><tbody>{data.items.map((i) => {
        const v = vals[i.id] || { checked: false, note: '' };
        return <tr key={i.id} className={v.checked ? 'done' : ''}>
          <td style={{ width: 36 }}><input type="checkbox" disabled={!data.can_edit} checked={v.checked} onChange={(e) => setVals({ ...vals, [i.id]: { ...v, checked: e.target.checked } })} /></td>
          <td><b>{i.item_text}</b>{!i.required && <span className="muted small"> (optional)</span>}{Number(i.is_active) === 0 && <span className="muted small"> (removed item)</span>}
            {i.checked_by_name && <div className="small muted">{i.checked_by_name}</div>}</td>
          <td><input type="text" maxLength={1000} disabled={!data.can_edit} placeholder="Note (optional)" value={v.note} onChange={(e) => setVals({ ...vals, [i.id]: { ...v, note: e.target.value } })} /></td></tr>;
      })}</tbody></table>
      <div className="card-b form">
        <Field label="Overall note"><textarea rows={2} disabled={!data.can_edit} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {data.can_edit && <div className="actions">
          {!started ? <button type="button" className="btn primary" disabled={busy} onClick={() => act('start')}><Icon n="hand" sm /> {data.team_mode ? 'Take & start' : 'Start'}</button> : <>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => act('save')}>Save progress</button>
            <input type="number" min="1" max="1440" className="mini-num" style={{ width: 120 }} placeholder="minutes" title="Minutes taken (empty = time since you started)" value={mins} onChange={(e) => setMins(e.target.value)} />
            <button type="button" className="btn primary" disabled={busy} onClick={() => act('complete')}><Icon n="check" sm /> Complete</button></>}
        </div>}
      </div></div>
  </>;
}
