/* AI assistant: answers questions from DeliverIQ data the signed-in person may see, using the local Ollama model
   (LLM_URL / LLM_MODEL in deliveriq.env - no data leaves the server). If the model is down or slow, the matching
   data is shown instead. Reply streams as plain text. */
const express = require('express');
const db = require('../db');
const config = require('../config');
const U = require('../util');
const W = require('../workdays');
const L = require('../leave');

const router = express.Router();
const { h, bad, EXEC } = U;
const TIMEOUT = Number(process.env.LLM_TIMEOUT || 180) * 1000;
const STATUS = { NEW: 'Open', AWAITING_PICKUP: 'In team queue', IN_PROGRESS: 'In progress', PENDING_PM: 'Awaiting PM', ON_HOLD: 'On hold', COMPLETED: 'Completed', CANCELLED: 'Cancelled' };
const OPEN = "('NEW','AWAITING_PICKUP','IN_PROGRESS','PENDING_PM','ON_HOLD')";

const GUIDE = `HOW-TO (DeliverIQ):
- Leave / WFH: sidebar Leave & WFH > Apply. Your reporting manager approves; HR also sees it. Cancel a pending request there.
- Team work: My Work > Team queue > Pick up (the first person becomes the owner). Release puts it back.
- Finish a stage: open the task > Complete stage, add a note and the hours you spent (they go into your timesheet); the PM routes the next stage.
- Simple tasks: change the status in My Work. Work with no task yet: Timesheet or My Work > Add my own task (pick your project).
- Timesheet: fill hours per task every working day (Mon-Fri); reminder at 5:30 PM, your manager is told the next morning if a day is empty.
- Project managers: project > Tasks > Add task (simple, one stage, or workflow stages; to a person or a team queue) or Quick add; Modules tab groups tasks.
- People on approved leave cannot be given new tasks or support shifts.
- Workload (PM/HR/MD): who is free, busy or overloaded. Reports: hours by person / project / client and timesheet compliance.
- Checklists: daily / weekly / monthly checks - Take & start, tick items, Complete.
- Support Roster: who is on duty now per team and shift, with phone numbers.
- Follow-up Sheets: import a client's Excel into a project; your rows appear in My Work > My follow-up items.
- Chat: one-to-one, groups and one group per project.`;

const SYSTEM = `You are "DeliverIQ Assistant" for ProwessIQ Information Systems - an internal project delivery, timesheet, leave and support tool.
Answer the user's question using ONLY the DATA block (live data this user is allowed to see) and the HOW-TO guide.
Rules:
- If the DATA does not contain the answer, say so briefly and point to the DeliverIQ page where they can find it. Never invent tasks, people, dates or numbers.
- Be short and practical. Use bullet points for lists. Mention task codes when referring to tasks.
- Dates like 12 Dec 2026. Today is given in NOW.
- Do not reveal leave reasons, phone numbers or other people's details unless they appear in the DATA.
- Reply in the language the user writes in (English, Tamil or mixed is fine).`;

/* ---------------------------------------------------------------- model discovery (cached 60 s) */
let cache = { at: 0, model: null };
async function llmModel() {
  if (Date.now() - cache.at < 60e3) return cache.model;
  let model = null;
  try {
    const r = await fetch(`${config.llm.url}/api/tags`, { signal: AbortSignal.timeout(4000) });
    const names = ((await r.json()).models || []).map((m) => m.name);
    model = names.includes(config.llm.model) || names.includes(`${config.llm.model}:latest`) ? config.llm.model : names.find((n) => !/embed/i.test(n)) || null;
  } catch (e) { model = null; }
  cache = { at: Date.now(), model };
  return model;
}

/* ---------------------------------------------------------------- context */
const fmtTask = (t) => `${t.code} | ${t.title} | project ${t.project_name}${t.module_code ? ` / ${t.module_code}` : ''}${Number(t.stage_count) ? ` | stage ${t.stage_name} (${t.current_seq}/${t.stage_count})` : ''}`
  + ` | ${STATUS[t.status] || t.status} | owner ${t.assignee_name || (t.team_name ? `${t.team_name} queue` : '-')} | priority ${t.priority} | due ${t.due_date || '-'}`;

async function visibleProjects(c, u) {
  const rows = await c.query(`SELECT p.id, p.code, p.name, p.status, p.target_date, p.pm_id, p.team_id, cl.name AS client_name, us.name AS pm_name
      FROM projects p JOIN clients cl ON cl.id = p.client_id LEFT JOIN users us ON us.id = p.pm_id ORDER BY p.name`);
  if ([...EXEC, 'HR'].includes(u.role_code)) return rows;
  const { canViewProject } = require('./tasks');
  const out = [];
  for (const p of rows) if (p.pm_id === u.id || (await canViewProject(c, u, p))) out.push(p);
  return out;
}
async function progress(c, pid) {
  const r = await c.one("SELECT COUNT(*) AS n, SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS d FROM tasks WHERE project_id = :p AND status <> 'CANCELLED'", { p: pid });
  const n = Number(r.n || 0); const d = Number(r.d || 0);
  return { total: n, done: d, pct: n ? Math.round((d * 100) / n) : 0 };
}
async function reportPeople(c, u) {
  if ([...EXEC, 'HR'].includes(u.role_code)) return c.query("SELECT id, name, designation, role_code, phone, reporting_manager_id FROM users WHERE is_active = 1 AND role_code IN ('EMP','PM') ORDER BY name");
  return c.query(`SELECT u.id, u.name, u.designation, u.role_code, u.phone, u.reporting_manager_id FROM users u WHERE u.is_active = 1 AND (u.id = :me OR u.reporting_manager_id = :me
      OR u.id IN (SELECT m.user_id FROM team_members m JOIN teams t ON t.id = m.team_id WHERE t.manager_id = :me)
      OR u.id IN (SELECT t.assignee_id FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.pm_id = :me AND t.assignee_id IS NOT NULL)) ORDER BY u.name`, { me: u.id });
}

async function buildContext(c, u, msg) {
  const { TASK_SELECT } = require('./tasks');
  const m = String(msg || '').toLowerCase();
  const out = [];
  const { date, minutes } = W.istNow();
  const teams = await c.query('SELECT t.name FROM teams t JOIN team_members x ON x.team_id = t.id WHERE x.user_id = :u', { u: u.id });
  const rm = u.reporting_manager_id ? await c.one('SELECT name FROM users WHERE id = :id', { id: u.reporting_manager_id }) : null;
  out.push(`NOW: ${W.label(date)} ${date.slice(0, 4)} ${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')} (India time)\n`
    + `USER: ${u.name} | role ${u.role_code} | ${u.designation || ''} | teams: ${teams.map((t) => t.name).join(', ') || '-'} | reporting manager: ${rm ? rm.name : '-'}`);
  const mine = await c.query(`${TASK_SELECT} WHERE t.assignee_id = :u AND t.status IN ('NEW','IN_PROGRESS','ON_HOLD') ORDER BY t.due_date, t.id FETCH FIRST 15 ROWS ONLY`, { u: u.id });
  out.push(`MY OPEN TASKS:\n${mine.map((t) => `- ${fmtTask(t)}`).join('\n') || '- none'}`);
  const tids = await U.myTeamIds(c, u.id);
  if (tids.length) {
    const il = db.inList('tm', tids);
    const q = await c.query(`${TASK_SELECT} WHERE t.team_id IN (${il.sql}) AND t.status = 'AWAITING_PICKUP' FETCH FIRST 10 ROWS ONLY`, il.binds);
    if (q.length) out.push(`MY TEAM QUEUE (anyone in the team can pick up):\n${q.map((t) => `- ${fmtTask(t)}`).join('\n')}`);
  }
  if (['PM', ...EXEC].includes(u.role_code)) {
    const inbox = await c.query(`${TASK_SELECT} WHERE p.pm_id = :u AND (t.status = 'PENDING_PM' OR (t.status = 'NEW' AND t.assignee_id IS NULL)) FETCH FIRST 15 ROWS ONLY`, { u: u.id });
    if (inbox.length) out.push(`WAITING FOR MY DECISION AS PM:\n${inbox.map((t) => `- ${fmtTask(t)}`).join('\n')}`);
  }
  const fu = await require('./sheets').myFollowups(c, u.id);
  if (fu.length) out.push(`MY FOLLOW-UP SHEET ITEMS:\n${fu.slice(0, 10).map((f) => `- ${f.title} | sheet ${f.sheet_name} | status ${f.status || '-'} | due ${f.due || '-'}`).join('\n')}`);
  const ck = await require('./checklists').myDue(c, u);
  if (ck.length) out.push(`MY CHECKLISTS DUE:\n${ck.map((d) => `- ${d.name} (${d.frequency.toLowerCase()}) | ${d.label} | ${d.state.toLowerCase().replace('_', ' ')} | due ${d.due.slice(11)}`).join('\n')}`);
  const base = out.length;

  if (/\b(timesheet|hours?|logged|fill)\b/.test(m)) {
    const rows = await c.query('SELECT work_date, SUM(hours) AS h FROM timesheet_entries WHERE user_id = :u AND work_date >= :f GROUP BY work_date', { u: u.id, f: W.addDays(date, -13) });
    const hol = await W.holidaySet(c); const by = Object.fromEntries(rows.map((r) => [r.work_date, Number(r.h)]));
    const days = []; for (let d = date; d >= W.addDays(date, -13); d = W.addDays(d, -1)) if (W.isWorkingDay(d, hol)) days.push(`${W.label(d)}: ${by[d] ? `${by[d]} h` : 'EMPTY'}`);
    out.push(`MY TIMESHEET (last 2 weeks, working days):\n- ${days.join('\n- ')}`);
  }
  if (/\b(leave|leaves|wfh|work from home|holidays?|vacation|off|absent|balance|approv\w*)\b/.test(m)) {
    const start = await L.yearStart(c); const yr = L.yearOf(date, start);
    const bal = await L.balances(c, u.id, yr);
    out.push(`MY LEAVE BALANCES (${L.yearLabel(yr, start)}):\n${bal.map((b) => `- ${b.name} (${b.code}): taken ${b.taken}, pending ${b.pending}, ${b.quota === null ? 'no limit' : `quota ${b.quota}, balance ${b.balance}${b.excess ? `, EXCESS ${b.excess}` : ''}`}`).join('\n')}`);
    const req = await c.query(`${L.LEAVE_SELECT} WHERE r.user_id = :u AND r.date_to >= :d ORDER BY r.date_from FETCH FIRST 6 ROWS ONLY`, { u: u.id, d: date });
    if (req.length) out.push(`MY UPCOMING / OPEN REQUESTS:\n${req.map((r) => `- ${r.type_name} ${r.date_from} → ${r.date_to} ${Number(r.days)}d: ${r.status}`).join('\n')}`);
    const hol = await c.query('SELECT hdate, name, optional FROM holidays WHERE hdate >= :d ORDER BY hdate FETCH FIRST 6 ROWS ONLY', { d: date });
    out.push(`UPCOMING HOLIDAYS:\n${hol.map((x) => `- ${x.hdate} ${x.name}${Number(x.optional) ? ' (optional)' : ''}`).join('\n') || '- none'}`);
    const admin = [...EXEC, 'HR'].includes(u.role_code);
    const pend = await c.query(`${L.LEAVE_SELECT} WHERE r.status = 'PENDING'${admin ? '' : ' AND r.approver_id = :u'} ORDER BY r.date_from FETCH FIRST 10 ROWS ONLY`, admin ? {} : { u: u.id });
    if (pend.length) out.push(`LEAVE REQUESTS WAITING FOR MY APPROVAL:\n${pend.map((r) => `- ${r.user_name}: ${r.type_name} ${r.date_from} → ${r.date_to} (${Number(r.days)}d)`).join('\n')}`);
  }
  if (/\b(leave|absent|wfh|out of office|on leave|away)\b|who('s| is) (out|off|in|away|available)/.test(m)) {
    const off = await c.query(`${L.LEAVE_SELECT} WHERE r.status = 'APPROVED' AND r.date_from <= :d AND r.date_to >= :d ORDER BY u.name`, { d: date });
    out.push(`OUT OF OFFICE / WFH TODAY:\n${off.map((r) => `- ${r.user_name}: ${r.kind === 'WFH' ? 'WFH' : r.type_name}${r.half_day ? ' (half day)' : ''} until ${r.date_to}`).join('\n') || '- everyone in'}`);
  }
  if (/support|on.?call|shift|duty|roster|contact|phone|escalat/.test(m)) {
    const duty = await require('./support').dutyNow(c);
    out.push(`ON SUPPORT DUTY NOW:\n${duty.map((d) => `- ${d.team_name} ${d.shift} (${d.start_time}-${d.end_time})${d.client_name ? ` for ${d.client_name}` : ''}: ${d.user_name} phone ${d.phone || '-'} email ${d.email}${d.backup_name ? `, backup ${d.backup_name} ${d.backup_phone || ''}` : ''}`).join('\n') || '- nobody rostered for the current shift'}`);
  }
  if (['PM', 'HR', ...EXEC].includes(u.role_code) && /load|busy|free|available|capacity|who can|assign|bandwidth|overload/.test(m)) {
    const lm = await require('./workload').loadMap(c);
    const ppl = (await reportPeople(c, u)).map((p) => ({ p, l: lm.get(p.id) })).sort((a, b) => b.l.active - a.l.active);
    out.push(`TEAM WORKLOAD NOW (Free < Available < Busy < Overloaded):\n${ppl.slice(0, 25).map(({ p, l }) => `- ${p.name} (${p.designation || p.role_code}): ${l.label}, ${l.active} open tasks, ~${l.est_hours}h open estimate, ${l.overdue} overdue${l.leave ? `, on ${l.leave.type} till ${l.leave.to}` : ''}`).join('\n')}`);
  }
  const vis = await visibleProjects(c, u);
  if (/\b(overdue|late|delay\w*|slipp\w*|due)\b/.test(m)) {
    const ids = new Set(vis.map((p) => p.id));
    const od = (await c.query(`${TASK_SELECT} WHERE t.due_date < :d AND t.status IN ${OPEN} ORDER BY t.due_date FETCH FIRST 60 ROWS ONLY`, { d: date })).filter((t) => ids.has(t.project_id) || t.assignee_id === u.id);
    out.push(`OVERDUE TASKS:\n${od.slice(0, 20).map((t) => `- ${fmtTask(t)}`).join('\n') || '- none'}`);
  }
  let hits = vis.filter((p) => {
    const words = (p.name.toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length > 2);
    return m.includes(p.code.toLowerCase()) || m.includes(p.name.toLowerCase()) || (words.length && words.filter((w) => m.includes(w)).length >= Math.max(1, Math.floor(words.length / 2)));
  });
  if (!hits.length && /project|portfolio|status of all|all projects/.test(m)) {
    const act = vis.filter((p) => ['ACTIVE', 'OPEN', 'ON_HOLD'].includes(p.status)).slice(0, 10);
    const lines = [];
    for (const p of act) { const pr = await progress(c, p.id); lines.push(`- ${p.code} ${p.name} | client ${p.client_name} | PM ${p.pm_name || 'none (pool)'} | ${p.status} | ${pr.done}/${pr.total} tasks done (${pr.pct}%) | target ${p.target_date || '-'}`); }
    out.push(`PROJECTS (overview):\n${lines.join('\n') || '- none'}`);
    hits = [];
  }
  for (const p of hits.slice(0, 2)) {
    const pr = await progress(c, p.id);
    const lines = [`PROJECT ${p.code} ${p.name}: client ${p.client_name}, PM ${p.pm_name || 'none (pool)'}, ${p.status}, ${pr.done}/${pr.total} tasks done (${pr.pct}%), target ${p.target_date || '-'}`];
    for (const md of await c.query(`SELECT m.code, m.name, m.kind, (SELECT COUNT(*) FROM tasks t WHERE t.module_id = m.id AND t.status <> 'CANCELLED') AS n,
        (SELECT COUNT(*) FROM tasks t WHERE t.module_id = m.id AND t.status = 'COMPLETED') AS d FROM modules m WHERE m.project_id = :p ORDER BY m.code`, { p: p.id })) lines.push(`  module ${md.code} ${md.name} (${md.kind}): ${md.d}/${md.n} done`);
    for (const t of await c.query(`${TASK_SELECT} WHERE t.project_id = :p AND t.status IN ${OPEN} ORDER BY t.due_date FETCH FIRST 25 ROWS ONLY`, { p: p.id })) lines.push(`  open: ${fmtTask(t)}`);
    out.push(lines.join('\n'));
  }
  if (['PM', 'HR', ...EXEC].includes(u.role_code)) {
    let lm = null;
    for (const p of await reportPeople(c, u)) {
      const first = p.name.toLowerCase().split(/\s+/)[0];
      if (!(m.includes(p.name.toLowerCase()) || (first.length > 2 && new RegExp(`\\b${first.replace(/[^a-z0-9]/g, '')}\\b`).test(m)))) continue;
      lm = lm || await require('./workload').loadMap(c);
      const l = lm.get(p.id);
      const ts = await c.query(`${TASK_SELECT} WHERE t.assignee_id = :u AND t.status IN ('NEW','IN_PROGRESS','ON_HOLD') FETCH FIRST 10 ROWS ONLY`, { u: p.id });
      const hrs = await c.one('SELECT SUM(hours) AS h FROM timesheet_entries WHERE user_id = :u AND work_date >= :f', { u: p.id, f: W.addDays(date, -30) });
      out.push(`PERSON ${p.name} (${p.designation || p.role_code}, phone ${p.phone || '-'}): load ${l.label}, ${l.active} open tasks, ~${l.est_hours}h open estimate, ${Number((hrs && hrs.h) || 0)} h logged in 30 days${l.leave ? `; on ${l.leave.type} until ${l.leave.to}` : ''}\n${ts.map((t) => `  - ${fmtTask(t)}`).join('\n')}`);
      if (out.length > 16) break;
    }
  }
  if (/\b(how|where|can i|steps|guide|help|explain|apply|raise|what is)\b/.test(m)) out.push(GUIDE);
  const text = out.join('\n\n');
  const focused = (out.length > base ? out.slice(base) : out.slice(1)).join('\n\n');
  return { ctx: text.slice(0, 14000), focused: focused.slice(0, 6000) };
}
function fallback(focused, reason) {
  return `_${reason === 'down' ? 'The AI model is offline' : 'The AI model took too long'} - showing the matching DeliverIQ data._\n\n${focused.replace(/^([A-Z][A-Z /&()'0-9,.-]+:)/gm, '**$1**')}`;
}

/* ---------------------------------------------------------------- routes */
router.get('/assistant/status', h(async (req, res) => {
  const model = await llmModel();
  res.json({ ok: !!model, model, url: [...EXEC, 'HR'].includes(req.user.role_code) ? config.llm.url : undefined });
}));

router.post('/assistant', h(async (req, res) => {
  const me = req.user;
  const msg = String(req.body.message || '').trim().slice(0, 1500);
  if (!msg) throw bad('Type a question.');
  const hist = (Array.isArray(req.body.history) ? req.body.history : []).filter((x) => x && ['user', 'assistant'].includes(x.role)).slice(-6);
  const { ctx, focused } = await db.read((c) => buildContext(c, me, `${msg} ${hist.filter((x) => x.role === 'user').map((x) => String(x.content || '')).join(' ').slice(-300)}`));
  const model = await llmModel();
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache'); res.setHeader('X-Accel-Buffering', 'no');
  if (!model) { res.end(fallback(focused, 'down')); return; }
  res.setHeader('X-Model', model);
  const messages = [{ role: 'system', content: SYSTEM }, ...hist.map((x) => ({ role: x.role, content: String(x.content || '').slice(0, 2000) })),
    { role: 'user', content: `DATA:\n${ctx}\n\nQUESTION: ${msg}` }];
  let sent = false;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT);
  req.on('close', () => { if (!res.writableEnded) ac.abort(); });
  try {
    const r = await fetch(`${config.llm.url}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ac.signal,
      body: JSON.stringify({ model, messages, stream: true, options: { temperature: 0.2, num_ctx: 6144 } }) });
    if (!r.ok || !r.body) throw new Error(`model answered ${r.status}`);
    const dec = new TextDecoder(); let buf = '';
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        const part = JSON.parse(line);
        const text = part.message && part.message.content;
        if (text) { sent = true; res.write(text); }
      }
    }
  } catch (e) {
    console.warn(new Date().toISOString(), 'assistant model error:', e.message);
    if (!sent) res.write(fallback(focused, e.name === 'AbortError' || /timeout/i.test(e.message) ? 'slow' : 'down'));
    else res.write('\n\n_(answer cut short - the AI model stopped responding)_');
  } finally { clearTimeout(timer); }
  console.log(new Date().toISOString(), `assistant ${me.name}: ${msg.slice(0, 120).replace(/\s+/g, ' ')}`);
  res.end();
}));

module.exports = { router, buildContext, llmModel, _reset: () => { cache = { at: 0, model: null }; } };
