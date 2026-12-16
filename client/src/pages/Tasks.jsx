/* Tasks: project Modules + Tasks tabs (module-wise or standalone, quick add, staged workflow), the task page,
   All Tasks, and the "add my own task" dialog used by the timesheet. */
import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api';
import { Icon, Badge, Prio, Due, Empty, Field, Loading, ErrorBox, useApi, useToast, fmtDate } from '../components/ui';
import { Timeline } from './Dashboard';
import { Chain } from '../components/StageEditor';

export const TSTATUS = { NEW: ['Open', 'gray'], AWAITING_PICKUP: ['In team queue', 'amber'], IN_PROGRESS: ['In progress', 'blue'], PENDING_PM: ['Awaiting PM', 'purple'],
  ON_HOLD: ['On hold', 'gray'], COMPLETED: ['Completed', 'green'], CANCELLED: ['Cancelled', 'red'] };
const MOD_STATUS = { ACTIVE: ['Active', 'blue'], ON_HOLD: ['On hold', 'gray'], COMPLETED: ['Completed', 'green'], CANCELLED: ['Cancelled', 'red'] };
const PRIOS = ['Low', 'Medium', 'High', 'Critical'];
const h2 = (n) => (Math.round(Number(n || 0) * 100) / 100).toString();
const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function Modal({ title, onClose, children, wide }) {
  return <div className="modal open" onClick={(e) => e.target === e.currentTarget && onClose()}><div className="modal-card" style={wide ? { width: 'min(720px,94vw)' } : null}>
    <div className="card-h"><h3>{title}</h3><button type="button" className="iconbtn" onClick={onClose}><Icon n="x" sm /></button></div>{children}</div></div>;
}
const who = (t) => t.assignee_name || (t.team_name ? <span className="chip"><Icon n="users" sm /> {t.team_name} queue</span> : <span className="muted">Not assigned</span>);
const stageCell = (t) => (t.stage_count ? <span className="small">{t.status === 'COMPLETED' ? 'All stages done' : <>{t.current_seq}/{t.stage_count} · <b>{t.stage_name}</b></>}</span> : <span className="muted small">Simple</span>);
const TaskTitle = ({ t }) => <><Link to={`/tasks/${t.id}`}><b>{t.title}</b></Link>
  <div className="small muted">{t.code}{t.module_code ? ` · ${t.module_code} ${t.module_name}` : ''}{t.self_added ? <span className="chip" style={{ marginLeft: 6 }}>self-added</span> : null}</div></>;

/* Simple-task status dropdown (assignee or PM). */
function StatusSelect({ task, manager, onDone }) {
  const toast = useToast();
  const opts = manager ? ['NEW', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED'] : ['NEW', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED'];
  const change = async (e) => {
    try { await api.post(`/tasks/${task.id}/status`, { status: e.target.value }); toast(`${task.code}: ${TSTATUS[e.target.value][0]}`); onDone(); } catch (x) { toast(x.message, 'danger'); }
  };
  return <select className="mini-select" value={task.status} onChange={change}>{opts.includes(task.status) ? null : <option value={task.status}>{TSTATUS[task.status][0]}</option>}
    {opts.map((s) => <option key={s} value={s}>{TSTATUS[s][0]}</option>)}</select>;
}
export function TaskStatus({ t, manager, mine, onDone }) {
  if (!t.stage_count && (manager || mine) && t.status !== 'AWAITING_PICKUP') return <StatusSelect task={t} manager={manager} onDone={onDone} />;
  return <Badge map={TSTATUS} v={t.status} />;
}

/* Assign to: nobody / a person / a team queue. */
function AssignPicker({ value, onChange, people, teams, allowNone = true }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  return <div className="row">
    <Field label="Assign to" req={!allowNone}><select value={value.assign_type} onChange={set('assign_type')}>{allowNone && <option value="">— Assign later —</option>}
      <option value="user">A person</option><option value="team">A team queue (anyone in the team picks it up)</option></select></Field>
    {value.assign_type === 'user' && <Field label="Person" req><select required value={value.user_id} onChange={set('user_id')}><option value="">Choose…</option>{(people || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
    {value.assign_type === 'team' && <Field label="Team" req><select required value={value.team_id} onChange={set('team_id')}><option value="">Choose…</option>{(teams || []).filter((t) => Number(t.is_active ?? 1)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>}
    {!value.assign_type && <div />}
  </div>;
}

/* ------------------------------------------------------------------ project: Modules tab */
export function ProjectModules({ project }) {
  const toast = useToast();
  const { data, error, reload } = useApi(`/projects/${project.id}/modules`);
  const [form, setForm] = useState(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const save = async (e) => {
    e.preventDefault();
    try { if (form.id) await api.put(`/modules/${form.id}`, form); else await api.post(`/projects/${project.id}/modules`, form); toast(form.id ? 'Module saved.' : 'Module added.'); setForm(null); reload(); } catch (x) { toast(x.message, 'danger'); }
  };
  return <div className="card">
    <div className="card-h"><h2><Icon n="layers" /> Modules <span className="muted small">({data.modules.length})</span></h2>
      {data.can_manage && <button type="button" className="btn primary sm" onClick={() => setForm({ name: '', kind: 'Implementation', description: '', start_date: '', target_date: '' })}><Icon n="plus" sm /> Add module</button>}</div>
    {data.modules.length ? <table className="t"><thead><tr><th>Module</th><th>Type</th><th>Target</th><th>Tasks</th><th>Hours</th><th>Status</th>{data.can_manage && <th />}</tr></thead>
      <tbody>{data.modules.map((m) => <tr key={m.id}>
        <td><b>{m.code} · {m.name}</b>{m.description && <div className="small muted">{m.description}</div>}</td><td>{m.kind}</td><td><Due d={m.target_date} done={m.status === 'COMPLETED'} /></td>
        <td>{m.done}/{m.tasks} done<div className="progress" style={{ marginTop: 4 }}><span style={{ width: `${m.tasks ? Math.round((m.done / m.tasks) * 100) : 0}%` }} /></div></td>
        <td className="num">{h2(m.hours)} h</td><td><Badge map={MOD_STATUS} v={m.status} /></td>
        {data.can_manage && <td><button type="button" className="btn ghost sm" onClick={() => setForm({ ...m, start_date: m.start_date || '', target_date: m.target_date || '', description: m.description || '' })}><Icon n="edit" sm /></button></td>}
      </tr>)}</tbody></table>
      : <div className="card-b"><Empty icon="layers">No modules. Modules group the tasks of a project (e.g. "Rate Engine", "Admin Screens"). Tasks can also be added without a module.</Empty></div>}
    {form && <Modal title={form.id ? `Edit ${form.code}` : 'New module'} onClose={() => setForm(null)}><form className="card-b form" onSubmit={save}>
      <Field label="Module name" req><input type="text" required maxLength={150} value={form.name} onChange={set('name')} placeholder="e.g. Rate Engine" /></Field>
      <div className="row"><Field label="Type"><select value={form.kind} onChange={set('kind')}>{data.kinds.map((k) => <option key={k}>{k}</option>)}</select></Field>
        {form.id && <Field label="Status"><select value={form.status} onChange={set('status')}>{Object.entries(MOD_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>}</div>
      <div className="row"><Field label="Start"><input type="date" value={form.start_date} onChange={set('start_date')} /></Field><Field label="Target"><input type="date" value={form.target_date} onChange={set('target_date')} /></Field></div>
      <Field label="Description"><textarea rows={3} value={form.description} onChange={set('description')} /></Field>
      <div className="actions"><button className="btn primary"><Icon n="check" sm /> Save</button><button type="button" className="btn ghost" onClick={() => setForm(null)}>Cancel</button></div>
    </form></Modal>}
  </div>;
}

/* ------------------------------------------------------------------ project: Tasks tab */
const NEW_TASK = { title: '', module_id: '', task_type: 'Enhancement', priority: 'Medium', due_date: '', est_hours: '', description: '', acceptance: '', flow: 'simple', single_name: '', assign_type: 'user', user_id: '', team_id: '' };
/* "How is it done?" - the workflow is chosen per task. Shows the stage chain and who gets stage 1. */
export function FlowPicker({ value, onChange, workflows, single = true, hint }) {
  const wf = String(value || '').startsWith('wf:') ? (workflows || []).find((w) => `wf:${w.id}` === value) : null;
  return <>
    <Field label="How is it done? (workflow)" hint={hint || 'Simple = one person does it and marks it complete. A workflow moves the task through stages (e.g. Analyse → Build → Test); the PM routes each next stage.'}>
      <select value={value} onChange={(e) => onChange(e.target.value, (workflows || []).find((w) => `wf:${w.id}` === e.target.value))}>
        <option value="simple">Simple task (no stages)</option>{single && <option value="single">One stage (can need a document)</option>}
        {(workflows || []).map((w) => <option key={w.id} value={`wf:${w.id}`}>Workflow: {w.name}{w.is_default ? ' (default)' : ''} · {w.stages.length} stages</option>)}
      </select></Field>
    {wf && <div className="flow-preview"><Chain names={wf.stages.map((x) => x.name)} />
      <div className="small muted">The person or team you assign below gets stage 1, <b>{wf.stages[0].name}</b>{wf.stages[0].team_name ? ` (usually ${wf.stages[0].team_name})` : ''}.</div></div>}
  </>;
}
export function ProjectTasks({ project }) {
  const toast = useToast();
  const { data, error, reload } = useApi(`/projects/${project.id}/tasks`);
  const { data: people } = useApi(data && data.can_manage ? '/people' : null, [data && data.can_manage]);
  const { data: teams } = useApi(data && data.can_manage ? '/teams' : null, [data && data.can_manage]);
  const [show, setShow] = useState('open');
  const [form, setForm] = useState(null);
  const [quick, setQuick] = useState(null);
  const groups = useMemo(() => {
    if (!data) return [];
    const ts = data.tasks.filter((t) => show === 'all' || !['COMPLETED', 'CANCELLED'].includes(t.status));
    const g = data.modules.map((m) => ({ key: m.id, title: `${m.code} · ${m.name}`, status: m.status, tasks: ts.filter((t) => t.module_id === m.id) }));
    g.push({ key: 0, title: 'Not in a module', tasks: ts.filter((t) => !t.module_id) });
    return g.filter((x) => x.tasks.length);
  }, [data, show]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const save = async (e) => {
    e.preventDefault();
    try { const r = await api.post(`/projects/${project.id}/tasks`, form); toast(`Task ${r.code} added.`); setForm(null); reload(); } catch (x) { toast(x.message, 'danger'); }
  };
  const saveQuick = async (e) => {
    e.preventDefault();
    try { const r = await api.post(`/projects/${project.id}/tasks/quick`, quick); toast(`${r.created} task${r.created === 1 ? '' : 's'} added.`); setQuick(null); reload(); } catch (x) { toast(x.message, 'danger'); }
  };
  const open = data.tasks.filter((t) => !['COMPLETED', 'CANCELLED'].includes(t.status)).length;
  return <>
    <div className="card">
      <div className="card-h"><h2><Icon n="list" /> Tasks <span className="muted small">({open} open of {data.tasks.length})</span></h2>
        <div className="actions">
          <div className="seg-mini">{[['open', 'Open'], ['all', 'All']].map(([k, l]) => <button key={k} type="button" className={`btn sm ${show === k ? 'navy' : 'ghost'}`} onClick={() => setShow(k)}>{l}</button>)}</div>
          {data.can_manage && <><button type="button" className="btn ghost sm" onClick={() => setQuick({ lines: '', module_id: '', assignee_id: '', due_date: '', priority: 'Medium' })}><Icon n="list" sm /> Quick add</button>
            <button type="button" className="btn primary sm" onClick={() => setForm({ ...NEW_TASK })}><Icon n="plus" sm /> Add task</button></>}
        </div></div>
      {!groups.length && <div className="card-b"><Empty icon="list">{data.tasks.length ? 'No open tasks.' : `No tasks yet.${data.can_manage ? ' Add tasks module-wise or on their own - people record their hours against them every day.' : ''}`}</Empty></div>}
      {groups.map((g) => <div key={g.key}>
        <div className="card-b mod-head"><b>{g.title}</b>{g.status && g.status !== 'ACTIVE' ? <Badge map={MOD_STATUS} v={g.status} /> : null}<span className="muted small">{g.tasks.length} task{g.tasks.length === 1 ? '' : 's'}</span></div>
        <table className="t"><thead><tr><th>Task</th><th>Stage</th><th>Assigned to</th><th>Priority</th><th>Due</th><th>Hours</th><th>Status</th></tr></thead>
          <tbody>{g.tasks.map((t) => <tr key={t.id}>
            <td><TaskTitle t={t} /></td><td>{stageCell(t)}</td><td>{who(t)}</td><td><Prio p={t.priority} /></td><td><Due d={t.due_date} done={t.status === 'COMPLETED'} /></td>
            <td className="num">{h2(t.hours_logged)}{t.est_hours ? <span className="muted"> / {h2(t.est_hours)}</span> : null} h</td>
            <td><TaskStatus t={t} manager={data.can_manage} onDone={reload} /></td></tr>)}</tbody></table></div>)}
    </div>
    {form && <Modal wide title="New task" onClose={() => setForm(null)}><form className="card-b form" onSubmit={save}>
      <Field label="Task" req><input type="text" required maxLength={200} value={form.title} onChange={set('title')} placeholder="e.g. Rate API integration" autoFocus /></Field>
      <div className="row r3"><Field label="Module"><select value={form.module_id} onChange={set('module_id')}><option value="">— No module —</option>{data.modules.filter((m) => m.status === 'ACTIVE').map((m) => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}</select></Field>
        <Field label="Type"><select value={form.task_type} onChange={set('task_type')}>{data.task_types.map((x) => <option key={x}>{x}</option>)}</select></Field>
        <Field label="Priority"><select value={form.priority} onChange={set('priority')}>{PRIOS.map((p) => <option key={p}>{p}</option>)}</select></Field></div>
      <div className="row"><Field label="Due date"><input type="date" value={form.due_date} onChange={set('due_date')} /></Field>
        <Field label="Estimated hours"><input type="number" min="0" step="0.5" value={form.est_hours} onChange={set('est_hours')} /></Field></div>
      <FlowPicker value={form.flow} workflows={data.workflows} onChange={(flow, wf) => setForm({ ...form, flow, ...(wf && wf.stages[0].default_team_id && !form.user_id ? { assign_type: 'team', team_id: String(wf.stages[0].default_team_id) } : {}) })} />
      {form.flow === 'single' && <Field label="Stage name"><input type="text" maxLength={120} value={form.single_name} onChange={set('single_name')} placeholder="Complete the work" /></Field>}
      <AssignPicker value={form} onChange={setForm} people={people} teams={teams} allowNone={false} />
      <Field label="Details"><textarea rows={3} value={form.description} onChange={set('description')} /></Field>
      <Field label="Acceptance criteria"><textarea rows={2} value={form.acceptance} onChange={set('acceptance')} /></Field>
      <div className="actions"><button className="btn primary"><Icon n="check" sm /> Add task</button><button type="button" className="btn ghost" onClick={() => setForm(null)}>Cancel</button></div>
    </form></Modal>}
    {quick && <Modal title="Quick add - one task per line" onClose={() => setQuick(null)}><form className="card-b form" onSubmit={saveQuick}>
      <Field label="Tasks" req hint="Each line becomes a simple task. Bullets and numbers at the start are removed."><textarea rows={8} required value={quick.lines} onChange={(e) => setQuick({ ...quick, lines: e.target.value })} placeholder={'Login page\nRate screen\nDaily report'} autoFocus /></Field>
      <div className="row"><Field label="Module"><select value={quick.module_id} onChange={(e) => setQuick({ ...quick, module_id: e.target.value })}><option value="">— No module —</option>{data.modules.filter((m) => m.status === 'ACTIVE').map((m) => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}</select></Field>
        <Field label="Assign all to" req><select required value={quick.assignee_id} onChange={(e) => setQuick({ ...quick, assignee_id: e.target.value })}><option value="">Choose…</option>{(people || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field></div>
      <div className="row"><Field label="Due date"><input type="date" value={quick.due_date} onChange={(e) => setQuick({ ...quick, due_date: e.target.value })} /></Field>
        <Field label="Priority"><select value={quick.priority} onChange={(e) => setQuick({ ...quick, priority: e.target.value })}>{PRIOS.map((p) => <option key={p}>{p}</option>)}</select></Field></div>
      <div className="actions"><button className="btn primary"><Icon n="check" sm /> Add {quick.lines.split('\n').filter((l) => l.trim()).length || ''} tasks</button><button type="button" className="btn ghost" onClick={() => setQuick(null)}>Cancel</button></div>
    </form></Modal>}
  </>;
}

/* ------------------------------------------------------------------ task page */
export function TaskView() {
  const { id } = useParams();
  const toast = useToast();
  const { data, error, reload } = useApi(`/tasks/${id}`, [id]);
  const manage = !!(data && data.can.manage);
  const { data: people } = useApi(manage ? '/people' : null, [manage]);
  const { data: teams } = useApi(manage ? '/teams' : null, [manage]);
  const [dlg, setDlg] = useState(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const { task: t, can } = data;
  const act = async (path, body, msg) => {
    setBusy(true);
    try { await api.post(`/tasks/${t.id}/${path}`, body); toast(msg); setDlg(null); reload(); } catch (x) { toast(x.message, 'danger'); } finally { setBusy(false); }
  };
  const upload = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    if (f.size > 25 * 1024 * 1024) { toast('Files up to 25 MB.', 'danger'); return; }
    setBusy(true);
    try {
      const r = await fetch(`/api/tasks/${t.id}/documents`, { method: 'POST', body: f, credentials: 'same-origin', headers: { 'X-DIQ': '1', 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(f.name) } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Upload failed.');
      toast(`${f.name} uploaded.`); reload();
    } catch (x) { toast(x.message, 'danger'); } finally { setBusy(false); }
  };
  const sendComment = async (e) => {
    e.preventDefault();
    try { await api.post(`/tasks/${t.id}/comments`, { body: comment }); setComment(''); reload(); } catch (x) { toast(x.message, 'danger'); }
  };
  const nextSeq = t.status === 'PENDING_PM' && t.current_seq < t.stage_count ? t.current_seq + 1 : t.current_seq;
  const doneSeqs = new Set(data.runs.filter((r) => r.outcome === 'COMPLETED').map((r) => r.seq));
  return <>
    <div className="page-head"><div>
      <div className="small muted"><Link to={`/projects/${t.project_id}`}>{t.project_code} · {t.project_name}</Link>{t.module_code ? ` › ${t.module_code} ${t.module_name}` : ''}</div>
      <h1>{t.title}</h1>
      <div className="sub"><b>{t.code}</b> · <Badge map={TSTATUS} v={t.status} /> <Prio p={t.priority} /> {t.task_type}{t.self_added ? <span className="chip" style={{ marginLeft: 6 }}>self-added</span> : null}</div></div>
      <div className="actions">
        {can.pickup && <button type="button" className="btn primary" disabled={busy} onClick={() => act('pickup', {}, 'Picked up - it is yours now.')}><Icon n="hand" sm /> Pick up</button>}
        {can.complete && <button type="button" className="btn primary" onClick={() => setDlg({ k: 'complete', note: '', hours: '' })}><Icon n="check" sm /> Complete "{t.stage_name}"</button>}
        {can.release && <button type="button" className="btn ghost" disabled={busy} onClick={() => act('release', {}, 'Released to the team queue.')}>Release to team</button>}
        {can.route && t.stage_count > 0 && <button type="button" className="btn navy" onClick={() => setDlg({ k: 'route', seq: String(nextSeq), assign_type: 'user', user_id: '', team_id: '', note: '' })}><Icon n="arrow" sm /> {t.status === 'NEW' ? 'Assign' : t.status === 'PENDING_PM' ? 'Route next stage' : 'Reassign'}</button>}
        {can.route && !t.stage_count && <button type="button" className="btn navy" onClick={() => setDlg({ k: 'route', assign_type: 'user', user_id: '', team_id: '', note: '' })}><Icon n="arrow" sm /> Assign</button>}
        {can.close && <button type="button" className="btn primary" disabled={busy} onClick={() => act('close', {}, 'Task closed.')}><Icon n="checkCircle" sm /> Close task</button>}
        {can.status && <TaskStatus t={t} manager={can.manage} mine onDone={reload} />}
        {can.edit && <button type="button" className="btn ghost" onClick={() => setDlg({ k: 'edit', ...t, module_id: t.module_id || '', due_date: t.due_date || '', est_hours: t.est_hours ?? '', description: t.description || '', acceptance: data.task.acceptance || '' })}><Icon n="edit" sm /> Edit</button>}
        {can.hold && <button type="button" className="btn ghost" onClick={() => setDlg({ k: 'hold', action: 'hold', note: '' })}>Hold</button>}
        {can.resume && <button type="button" className="btn ghost" disabled={busy} onClick={() => act('hold', { action: 'resume' }, 'Resumed.')}>Resume</button>}
        {can.cancel && <button type="button" className="btn ghost" onClick={() => setDlg({ k: 'hold', action: 'cancel', note: '' })}>Cancel task</button>}
      </div></div>

    {t.stage_count > 0 && <div className="card" style={{ marginBottom: 16 }}><div className="card-b"><div className="stepper">{data.stages.map((s) => {
      const done = doneSeqs.has(s.seq) && (s.seq < t.current_seq || t.status === 'COMPLETED' || (s.seq === t.current_seq && t.status === 'PENDING_PM'));
      const cur = s.seq === t.current_seq && !['COMPLETED', 'CANCELLED'].includes(t.status) && !done;
      return <div key={s.seq} className={`step ${done ? 'done' : ''} ${cur ? 'current' : ''}`}><div className="dot">{done ? '✓' : s.seq}</div><div className="nm">{s.name}</div>
        <div className="meta">{s.team_name || ''}{s.require_doc ? ' · doc needed' : ''}</div></div>;
    })}</div></div></div>}

    <div className="grid g-main">
      <div>
        <div className="card"><div className="card-h"><h3>Details</h3></div><div className="card-b">
          <dl className="kv">
            <dt>Assigned to</dt><dd>{who(t)}</dd>
            {t.stage_count > 0 && <><dt>Current stage</dt><dd>{t.status === 'COMPLETED' ? 'All stages done' : `${t.current_seq}/${t.stage_count} · ${t.stage_name}`}{t.flow ? <span className="muted small"> ({t.flow})</span> : null}</dd></>}
            <dt>Client</dt><dd>{t.client_name}{t.division_name ? ` · ${t.division_name}` : ''}</dd>
            <dt>Due</dt><dd><Due d={t.due_date} done={t.status === 'COMPLETED'} /></dd>
            <dt>Hours</dt><dd>{h2(t.hours_logged)} h logged{t.est_hours ? ` of ${h2(t.est_hours)} h estimated` : ''}</dd>
            <dt>Created</dt><dd>{fmtDate(t.created_at, true)}</dd>
            {t.completed_at && <><dt>Completed</dt><dd>{fmtDate(t.completed_at, true)}</dd></>}
          </dl>
          {t.description && <><h4 style={{ marginTop: 16 }}>Description</h4><p className="pre">{t.description}</p></>}
          {data.task.acceptance && <><h4>Acceptance criteria</h4><p className="pre">{data.task.acceptance}</p></>}
        </div></div>

        {data.runs.length > 0 && <div className="card" style={{ marginTop: 16 }}><div className="card-h"><h3><Icon n="flow" /> Stage history</h3></div>
          <table className="t"><thead><tr><th>Stage</th><th>Who</th><th>Assigned</th><th>Finished</th><th>Hours</th><th>Note</th></tr></thead>
            <tbody>{data.runs.map((r) => <tr key={r.id}><td><b>{r.seq}. {r.stage_name}</b></td>
              <td>{r.assignee_name || (r.team_name ? `${r.team_name} queue` : '—')}<div className="small muted">by {r.assigned_by_name}</div></td>
              <td className="small">{fmtDate(r.assigned_at, true)}</td>
              <td className="small">{r.completed_at ? <>{fmtDate(r.completed_at, true)}<div><span className={`badge nodot ${r.outcome === 'COMPLETED' ? 'b-green' : 'b-gray'}`}>{(r.outcome || '').replace('_', ' ').toLowerCase()}</span></div></> : <span className="badge b-blue">open</span>}</td>
              <td className="num">{r.hours_spent ? `${h2(r.hours_spent)} h` : ''}</td><td className="small pre">{r.note}</td></tr>)}</tbody></table></div>}

        <div className="card" style={{ marginTop: 16 }}><div className="card-h"><h3><Icon n="chat" /> Comments ({data.comments.length})</h3></div><div className="card-b">
          {data.comments.length ? <ul className="timeline">{data.comments.map((c) => <li key={c.id}><div><div className="what"><b>{c.user_name}</b> <span className="when">{fmtDate(c.created_at, true)}</span></div><div className="det pre">{c.body}</div></div></li>)}</ul>
            : <p className="muted small">No comments yet.</p>}
          <form className="div-add" onSubmit={sendComment}><input type="text" maxLength={8000} required placeholder="Write a comment…" value={comment} onChange={(e) => setComment(e.target.value)} />
            <button className="btn navy sm"><Icon n="send" sm /> Post</button></form>
        </div></div>
      </div>
      <div>
        <div className="card"><div className="card-h"><h3><Icon n="sheet" /> Documents</h3>
          {can.upload && <><button type="button" className="btn ghost sm" disabled={busy} onClick={() => fileRef.current.click()}><Icon n="upload" sm /> Upload</button>
            <input ref={fileRef} type="file" hidden onChange={upload} /></>}</div>
          {data.documents.length ? <table className="t"><tbody>{data.documents.map((d) => <tr key={d.id}>
            <td><a href={`/api/documents/${d.id}`}><Icon n="download" sm /> {d.filename}</a><div className="small muted">{d.uploader} · {fmtDate(d.created_at)}{d.stage_seq ? ` · stage ${d.stage_seq}` : ''} · {kb(Number(d.size_bytes))}</div></td></tr>)}</tbody></table>
            : <div className="card-b"><p className="muted small">No documents. Upload test evidence, specs or sign-offs here (up to 25 MB).</p></div>}</div>
        <div className="card" style={{ marginTop: 16 }}><div className="card-h"><h3><Icon n="activity" /> Activity</h3></div><div className="card-b"><Timeline rows={data.activity} /></div></div>
      </div>
    </div>

    {dlg && dlg.k === 'complete' && <Modal title={`Complete "${t.stage_name}"`} onClose={() => setDlg(null)}><form className="card-b form" onSubmit={(e) => { e.preventDefault(); act('complete', { note: dlg.note, hours: Number(dlg.hours) }, 'Stage completed - the PM has been told.'); }}>
      {data.stages.find((s) => s.seq === t.current_seq)?.require_doc && <div className="note o"><Icon n="info" sm /> This stage needs a supporting document - upload it first.</div>}
      <Field label="What did you do?" req><textarea rows={4} required value={dlg.note} onChange={(e) => setDlg({ ...dlg, note: e.target.value })} /></Field>
      <Field label="Hours spent today" req hint="Added to today's timesheet for this task."><input type="number" required min="0.25" max="16" step="0.25" value={dlg.hours} onChange={(e) => setDlg({ ...dlg, hours: e.target.value })} /></Field>
      <div className="actions"><button className="btn primary" disabled={busy}><Icon n="check" sm /> Complete stage</button><button type="button" className="btn ghost" onClick={() => setDlg(null)}>Cancel</button></div>
    </form></Modal>}
    {dlg && dlg.k === 'route' && <Modal title={t.stage_count ? 'Route a stage' : 'Assign task'} onClose={() => setDlg(null)}><form className="card-b form" onSubmit={(e) => { e.preventDefault(); act('route', dlg, 'Assigned - they have been notified.'); }}>
      {t.stage_count > 0 && <Field label="Stage"><select value={dlg.seq} onChange={(e) => setDlg({ ...dlg, seq: e.target.value })}>{data.stages.map((s) => <option key={s.seq} value={s.seq}>{s.seq}. {s.name}{s.seq < t.current_seq ? ' (send back)' : ''}</option>)}</select></Field>}
      <AssignPicker value={dlg} onChange={setDlg} people={people} teams={teams} allowNone={false} />
      <Field label="Note for them"><textarea rows={3} value={dlg.note} onChange={(e) => setDlg({ ...dlg, note: e.target.value })} /></Field>
      <div className="actions"><button className="btn primary" disabled={busy}><Icon n="arrow" sm /> Assign</button><button type="button" className="btn ghost" onClick={() => setDlg(null)}>Cancel</button></div>
    </form></Modal>}
    {dlg && dlg.k === 'hold' && <Modal title={dlg.action === 'hold' ? 'Put on hold' : 'Cancel this task'} onClose={() => setDlg(null)}><form className="card-b form" onSubmit={(e) => { e.preventDefault(); act('hold', dlg, dlg.action === 'hold' ? 'On hold.' : 'Task cancelled.'); }}>
      <Field label="Reason"><textarea rows={3} value={dlg.note} onChange={(e) => setDlg({ ...dlg, note: e.target.value })} /></Field>
      <div className="actions"><button className={`btn ${dlg.action === 'cancel' ? 'danger' : 'primary'}`} disabled={busy}>{dlg.action === 'hold' ? 'Put on hold' : 'Cancel task'}</button><button type="button" className="btn ghost" onClick={() => setDlg(null)}>Back</button></div>
    </form></Modal>}
    {dlg && dlg.k === 'edit' && <EditTask t={dlg} data={data} people={people} onClose={() => setDlg(null)} onSaved={() => { setDlg(null); reload(); }} />}
  </>;
}

function EditTask({ t, data, people, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ ...t, assignee_id: t.assignee_id || '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async (e) => {
    e.preventDefault();
    const body = { ...f }; if (t.stage_count) delete body.assignee_id;
    try { await api.put(`/tasks/${t.id}`, body); toast('Task saved.'); onSaved(); } catch (x) { toast(x.message, 'danger'); }
  };
  return <Modal wide title={`Edit ${t.code}`} onClose={onClose}><form className="card-b form" onSubmit={save}>
    <Field label="Task" req><input type="text" required maxLength={200} value={f.title} onChange={set('title')} /></Field>
    <div className="row r3"><Field label="Module"><select value={f.module_id} onChange={set('module_id')}><option value="">— No module —</option>{data.modules.map((m) => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}</select></Field>
      <Field label="Type"><select value={f.task_type || 'Enhancement'} onChange={set('task_type')}>{data.task_types.map((x) => <option key={x}>{x}</option>)}</select></Field>
      <Field label="Priority"><select value={f.priority} onChange={set('priority')}>{PRIOS.map((p) => <option key={p}>{p}</option>)}</select></Field></div>
    <div className="row r3"><Field label="Due date"><input type="date" value={f.due_date} onChange={set('due_date')} /></Field>
      <Field label="Estimated hours"><input type="number" min="0" step="0.5" value={f.est_hours} onChange={set('est_hours')} /></Field>
      {!t.stage_count && <Field label="Assigned to"><select value={f.assignee_id} onChange={set('assignee_id')}><option value="">— Not assigned —</option>{(people || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}</div>
    <Field label="Details"><textarea rows={4} value={f.description} onChange={set('description')} /></Field>
    <Field label="Acceptance criteria"><textarea rows={2} value={f.acceptance} onChange={set('acceptance')} /></Field>
    <div className="actions"><button className="btn primary"><Icon n="check" sm /> Save</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
  </form></Modal>;
}

/* ------------------------------------------------------------------ All Tasks */
export function AllTasks() {
  const [sp, setSp] = useSearchParams();
  const f = Object.fromEntries(['q', 'status', 'project_id', 'module_id', 'assignee_id', 'team_id', 'due', 'self'].map((k) => [k, sp.get(k) || (k === 'status' ? 'open' : '')]));
  const q = qs(f);
  const { data, error, reload } = useApi('/tasks' + q, [q]);
  const { data: projects } = useApi('/projects');
  const { data: people } = useApi('/people');
  const { data: teams } = useApi('/teams');
  const { data: mods } = useApi(f.project_id ? `/projects/${f.project_id}/modules` : null, [f.project_id]);
  const set = (k) => (e) => { const n = { ...f, [k]: e.target.value, ...(k === 'project_id' ? { module_id: '' } : {}) }; setSp(Object.fromEntries(Object.entries(n).filter(([, v]) => v))); };
  if (error) return <ErrorBox error={error} />;
  return <>
    <div className="page-head"><div><h1>All Tasks</h1><div className="sub">Every task you can see across projects{data ? ` · ${data.length}${data.length === 500 ? '+' : ''} found` : ''}</div></div></div>
    <div className="card"><div className="card-b form filters">
      <div className="row r4">
        <Field label="Search"><input type="search" placeholder="Title or code" value={f.q} onChange={set('q')} /></Field>
        <Field label="Status"><select value={f.status} onChange={set('status')}><option value="open">All open</option><option value="any">Any status</option>{Object.entries(TSTATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Project"><select value={f.project_id} onChange={set('project_id')}><option value="">All projects</option>{(projects || []).map((p) => <option key={p.id} value={p.id}>{p.code}</option>)}</select></Field>
        <Field label="Module"><select value={f.module_id} onChange={set('module_id')} disabled={!f.project_id}><option value="">{f.project_id ? 'All modules' : '—'}</option>{((mods && mods.modules) || []).map((m) => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}</select></Field>
      </div>
      <div className="row r4">
        <Field label="Assigned to"><select value={f.assignee_id} onChange={set('assignee_id')}><option value="">Anyone</option>{(people || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Team queue"><select value={f.team_id} onChange={set('team_id')}><option value="">Any</option>{(teams || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        <Field label="Due"><select value={f.due} onChange={set('due')}><option value="">Any time</option><option value="overdue">Overdue</option><option value="week">Next 7 days</option></select></Field>
        <Field label="Added by"><select value={f.self} onChange={set('self')}><option value="">Anyone</option><option value="1">Employees themselves</option></select></Field>
      </div></div></div>
    <div className="card" style={{ marginTop: 16 }}>{!data ? <Loading /> : data.length ? <div className="table-wrap"><table className="t">
      <thead><tr><th>Task</th><th>Project</th><th>Stage</th><th>Assigned to</th><th>Priority</th><th>Due</th><th>Hours</th><th>Status</th></tr></thead>
      <tbody>{data.map((t) => <tr key={t.id}><td><TaskTitle t={t} /></td>
        <td><Link to={`/projects/${t.project_id}`}>{t.project_code}</Link><div className="small muted">{t.client_name}</div></td>
        <td>{stageCell(t)}</td><td>{who(t)}</td><td><Prio p={t.priority} /></td><td><Due d={t.due_date} done={t.status === 'COMPLETED'} /></td>
        <td className="num">{h2(t.hours_logged)} h</td><td><Badge map={TSTATUS} v={t.status} /></td></tr>)}</tbody></table></div>
      : <div className="card-b"><Empty icon="list">No tasks match these filters.</Empty></div>}</div>
    <span hidden onClick={reload} />
  </>;
}

/* ------------------------------------------------------------------ add my own task (timesheet / My Work) */
export function AddOwnTask({ onClose, onAdded }) {
  const toast = useToast();
  const { data } = useApi('/my/projects');
  const [f, setF] = useState({ project_id: '', module_id: '', title: '', description: '', flow: 'simple' });
  const proj = (data || []).find((p) => String(p.id) === f.project_id);
  const save = async (e) => {
    e.preventDefault();
    try { const r = await api.post('/my/tasks', f); toast(`${r.code} added - your project manager has been told.`); onAdded(r); } catch (x) { toast(x.message, 'danger'); }
  };
  return <Modal title="Add my own task" onClose={onClose}><form className="card-b form" onSubmit={save}>
    <div className="note"><Icon n="info" sm /> For work you are doing that has no task yet. It is assigned to you, marked "self-added", and your project manager is notified.</div>
    {!data ? <Loading /> : !data.length ? <Empty icon="briefcase">You are not on any active project yet.</Empty> : <>
      <Field label="Project" req><select required value={f.project_id} onChange={(e) => setF({ ...f, project_id: e.target.value, module_id: '', flow: 'simple' })}><option value="">Choose…</option>{data.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name} ({p.client_name})</option>)}</select></Field>
      {proj && proj.modules.length > 0 && <Field label="Module"><select value={f.module_id} onChange={(e) => setF({ ...f, module_id: e.target.value })}><option value="">— No module —</option>{proj.modules.map((m) => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}</select></Field>}
      <Field label="Task" req><input type="text" required maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Fixed rounding issue reported in UAT" /></Field>
      {proj && <FlowPicker value={f.flow} workflows={proj.workflows} single={false} onChange={(flow) => setF({ ...f, flow })}
        hint="Simple for a quick piece of work; or follow a workflow - you do stage 1, then your PM routes the next stages." />}
      <Field label="Details"><textarea rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <div className="actions"><button className="btn primary"><Icon n="plus" sm /> Add task</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div></>}
  </form></Modal>;
}

export function useGoTask() { const nav = useNavigate(); return (id) => nav(`/tasks/${id}`); }
