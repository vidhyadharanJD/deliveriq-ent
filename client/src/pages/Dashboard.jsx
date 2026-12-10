import { Link } from 'react-router-dom';
import { useAuth, isExec } from '../components/Layout';
import { Icon, Badge, Prio, Progress, Due, Code, Empty, Loading, ErrorBox, PROJECT_STATUS, TASK_STATUS, useApi, ago, Avatar } from '../components/ui';

export default function Dashboard() {
  const { user } = useAuth();
  const { data: d, error } = useApi('/dashboard');
  if (error) return <ErrorBox error={error} />;
  if (!d) return <Loading />;
  const lead = ['MD', 'AMD', 'HR'].includes(user.role);
  return <>
    <div className="welcome">
      <div><h1>Welcome back, {user.name.split(' ')[0]}</h1>
        <p>{user.role_label}{user.designation && user.designation !== user.role_label ? ` · ${user.designation}` : ''} — here is what needs your attention today.</p></div>
      <div className="actions">
        {['MD', 'AMD', 'PM'].includes(user.role) && <Link className="btn light" to="/projects/new"><Icon n="plus" sm /> New project</Link>}
        {['MD', 'AMD', 'HR'].includes(user.role) && <Link className="btn light" to="/people/new"><Icon n="user" sm /> Add person</Link>}
      </div>
    </div>

    {lead ? <div className="grid g4" style={{ marginBottom: 18 }}>
      <Kpi icon="briefcase" c="n" v={d.proj_stats.ACTIVE || 0} l="Active projects" />
      <Kpi icon="layers" c="o" v={d.proj_stats.OPEN || 0} l="In PM pool (unassigned)" />
      <Kpi icon="list" c="b" v={d.task_stats.open} l={<>Open tasks · <span style={{ color: 'var(--red)' }}>{d.task_stats.overdue} overdue</span></>} />
      <Kpi icon="checkCircle" c="g" v={d.task_stats.done30} l="Tasks delivered (30 days)" />
    </div> : <div className="grid g4" style={{ marginBottom: 18 }}>
      <Kpi icon="inbox" c="b" v={d.my_tasks.length} l="Assigned to me" />
      <Kpi icon="users" c="o" v={d.queue.length} l="Waiting in my team queues" />
      {d.pm_inbox ? <Kpi icon="hand" c="p" v={d.pm_inbox.length} l="Awaiting my decision (PM)" /> : <Kpi icon="clock" c="r" v={d.my_tasks.filter((t) => t.due_date && t.due_date < new Date().toISOString().slice(0, 10)).length} l="Overdue" />}
      <Kpi icon="briefcase" c="g" v={(d.pm_projects || []).length} l="Projects I manage" />
    </div>}

    <div className="grid g-main">
      <div className="stack">
        {d.pm_inbox && d.pm_inbox.length > 0 && <div className="card action-card">
          <div className="card-h"><h2><Icon n="hand" /> Awaiting your decision</h2><span className="badge b-purple">{d.pm_inbox.length}</span></div>
          <table className="t"><tbody>{d.pm_inbox.map((t) => <tr key={t.id}><td><Code>{t.code}</Code><br /><b>{t.title}</b></td><td>{t.project_name}</td><td><Badge map={TASK_STATUS} v={t.status} /></td></tr>)}</tbody></table>
        </div>}

        {(d.my_tasks.length > 0 || !lead) && <div className="card">
          <div className="card-h"><h2><Icon n="inbox" /> My assigned work</h2></div>
          {d.my_tasks.length ? <table className="t"><thead><tr><th>Task</th><th>Priority</th><th>Due</th></tr></thead><tbody>
            {d.my_tasks.map((t) => <tr key={t.id}><td><Code>{t.code}</Code> · <small>{t.project_name}</small><br /><b>{t.title}</b></td><td><Prio p={t.priority} /></td><td><Due d={t.due_date} /></td></tr>)}
          </tbody></table> : <Empty icon="checkCircle">Nothing assigned to you right now.</Empty>}
        </div>}

        {d.portfolio ? <div className="card">
          <div className="card-h"><h2><Icon n="briefcase" /> Company portfolio</h2><Link className="btn sm" to="/projects">All projects</Link></div>
          <div className="table-wrap"><table className="t"><thead><tr><th>Project</th><th>Client</th><th>Manager</th><th>Status</th><th style={{ width: 170 }}>Progress</th><th>Target</th></tr></thead><tbody>
            {d.portfolio.map((p) => <tr key={p.id}><td><Code>{p.code}</Code><br /><Link className="title" to={`/projects/${p.id}`}>{p.name}</Link> <Prio p={p.priority} /></td>
              <td>{p.client_name}</td><td>{p.pm_name || '—'}</td><td><Badge map={PROJECT_STATUS} v={p.status} /></td>
              <td><Progress p={d.progress[p.id]} /></td><td><Due d={p.target_date} /></td></tr>)}
            {!d.portfolio.length && <tr><td colSpan={6}><Empty icon="briefcase">No projects yet.</Empty></td></tr>}
          </tbody></table></div>
        </div> : d.pm_projects && <div className="card">
          <div className="card-h"><h2><Icon n="briefcase" /> My projects</h2><Link className="btn sm" to="/projects">All</Link></div>
          <table className="t"><tbody>{d.pm_projects.map((p) => <tr key={p.id}><td><Code>{p.code}</Code><br /><Link className="title" to={`/projects/${p.id}`}>{p.name}</Link></td>
            <td>{p.client_name}</td><td style={{ width: 170 }}><Progress p={d.progress[p.id]} /></td><td><Due d={p.target_date} /></td></tr>)}
          {!d.pm_projects.length && <tr><td><Empty icon="briefcase">You don&apos;t manage any projects yet. Create one or check the <Link to="/projects/pool">Project Pool</Link>.</Empty></td></tr>}</tbody></table>
        </div>}
      </div>

      <div className="stack">
        {d.pool && d.pool.length > 0 && <div className="card action-card">
          <div className="card-h"><h3><Icon n="layers" /> Open in project pool</h3><Link className="btn sm" to="/projects/pool">View</Link></div>
          <div className="card-b"><ul className="list-plain">{d.pool.slice(0, 5).map((p) => <li key={p.id}><div><Link className="title" to={`/projects/${p.id}`}>{p.name}</Link><br /><small>{p.client_name} · {ago(p.created_at)}</small></div><Prio p={p.priority} /></li>)}</ul></div>
        </div>}
        {d.pm_load && <div className="card"><div className="card-h"><h3><Icon n="users" /> Project manager load</h3></div>
          <div className="card-b"><ul className="list-plain">{d.pm_load.map((r) => <li key={r.id}><span className="prog-row" style={{ gap: 8 }}><Avatar name={r.name} sm />{r.name}</span><small>{r.projects} active projects</small></li>)}</ul></div></div>}
        <div className="card"><div className="card-h"><h3><Icon n="activity" /> Recent activity</h3></div>
          <div className="card-b"><Timeline rows={d.activity} /></div></div>
      </div>
    </div>
  </>;
}

export function Kpi({ icon, c, v, l }) {
  return <div className="card kpi"><div className={`ico ${c}`}><Icon n={icon} /></div><div><div className="v">{v}</div><div className="l">{l}</div></div></div>;
}

export function Timeline({ rows }) {
  if (!rows || !rows.length) return <div className="empty">No activity yet.</div>;
  return <ul className="timeline">{rows.map((a, i) => <li key={a.id}><Avatar name={a.user_name || 'System'} sm o={i % 3 === 0} />
    <div><div className="what"><b>{a.user_name || 'System'}</b> · {a.action}</div>{a.details && <div className="det">{a.details}</div>}<div className="when">{ago(a.created_at)}</div></div></li>)}</ul>;
}
