/**
 * DeliverIQ data model — single source of truth.
 * scripts/gen-ddl.js turns this into Oracle 23ai DDL (db/02_tables.sql); tests use it to build a local SQLite copy.
 *
 * Column type shorthands:
 *   id        identity primary key            int     NUMBER(10)          num   NUMBER(12,2)
 *   s:N       VARCHAR2(N CHAR)                text    CLOB                bool  NUMBER(1) 0/1
 *   ts        TIMESTAMP (local server time)   day     VARCHAR2(10) 'YYYY-MM-DD' (calendar date, no time zone issues)
 *   fk:table  NUMBER(10) referencing table(id)
 * Options after '|':  nn (not null)  uq (unique)  d=<default>  del=cascade|null  ck=<check sql>
 */
const T = {};

T.users = {
  id: 'id', name: 's:150|nn', email: 's:200|nn uq', password_hash: 's:200|nn',
  role_code: "s:5|nn ck=role_code IN ('MD','AMD','HR','PM','EMP')",
  designation: 's:150', department: 's:150', phone: 's:40', employee_code: 's:30', date_of_joining: 'day',
  reporting_manager_id: 'fk:users|del=null', is_active: 'bool|nn d=1', must_change_pw: 'bool|nn d=1',
  last_login: 'ts', created_by: 'int', created_at: 'ts|nn',
  theme: 's:20',                 // personal colour theme; NULL = company default
  zoho_id: 's:64',               // Zoho user id (OIDC sub), bound on first "Sign in with Zoho"
};
T.clients = {
  id: 'id', code: 's:12|nn uq', name: 's:200|nn', industry: 's:100', contact_name: 's:150', contact_email: 's:200',
  contact_phone: 's:40', address: 's:1000', description: 'text', is_active: 'bool|nn d=1', created_by: 'int', created_at: 'ts|nn',
};
/* Divisions of a client (e.g. Titan: Jewellery, Watches). Reports work per division or for the whole client. */
T.client_divisions = {
  id: 'id', client_id: 'fk:clients|nn del=cascade', name: 's:120|nn', code: 's:12', is_active: 'bool|nn d=1', created_at: 'ts|nn',
  _uq: [['client_id', 'name']],
};
T.teams = {
  id: 'id', name: 's:150|nn uq', code: 's:3', team_type: 's:50|nn d=Development', description: 's:2000',
  manager_id: 'fk:users|del=null', is_active: 'bool|nn d=1', created_by: 'int', created_at: 'ts|nn',
};
T.team_members = {
  team_id: 'fk:teams|nn del=cascade', user_id: 'fk:users|nn del=cascade', added_at: 'ts|nn',
  _pk: ['team_id', 'user_id'],
};
T.workflows = {
  id: 'id', name: 's:150|nn', description: 's:1000', scope: "s:10|nn d=GLOBAL ck=scope IN ('GLOBAL','CLIENT','PM')",
  client_id: 'fk:clients|del=null', pm_id: 'fk:users|del=null', is_default: 'bool|nn d=0', is_active: 'bool|nn d=1',
  created_by: 'int', created_at: 'ts|nn',
};
T.workflow_stages = {
  id: 'id', workflow_id: 'fk:workflows|nn del=cascade', seq: 'int|nn', name: 's:120|nn', description: 's:1000',
  default_team_id: 'fk:teams|del=null', require_doc: 'bool|nn d=0',
};
T.projects = {
  id: 'id', code: 's:40|nn uq', name: 's:200|nn', client_id: 'fk:clients|nn', team_id: 'fk:teams|del=null',
  description: 'text', objectives: 'text', scope_notes: 'text', priority: 's:10|nn d=Medium',
  start_date: 'day', target_date: 'day',
  status: "s:12|nn d=OPEN ck=status IN ('OPEN','ACTIVE','ON_HOLD','COMPLETED','CANCELLED')",
  pm_id: 'fk:users|del=null', workflow_id: 'fk:workflows|del=null', created_by: 'int', created_at: 'ts|nn', updated_at: 'ts|nn',
  division_id: 'fk:client_divisions|del=null',      // optional division of the client
};
T.project_stages = {
  id: 'id', project_id: 'fk:projects|nn del=cascade', seq: 'int|nn', name: 's:120|nn', description: 's:1000',
  default_team_id: 'fk:teams|del=null', require_doc: 'bool|nn d=0',
};
T.modules = {
  id: 'id', project_id: 'fk:projects|nn del=cascade', code: 's:10|nn', name: 's:150|nn', kind: 's:30|nn d=Implementation',
  description: 's:2000', start_date: 'day', target_date: 'day', status: 's:12|nn d=ACTIVE', created_by: 'int', created_at: 'ts|nn',
};
T.tasks = {
  id: 'id', project_id: 'fk:projects|nn del=cascade', module_id: 'fk:modules|del=null', code: 's:60|nn uq', title: 's:200|nn',
  description: 'text', acceptance: 'text', task_type: 's:40|nn d=Enhancement', priority: 's:10|nn d=Medium', flow: 's:150',
  due_date: 'day', est_hours: 'num', current_seq: 'int|nn d=1',
  status: "s:16|nn d=NEW ck=status IN ('NEW','AWAITING_PICKUP','IN_PROGRESS','PENDING_PM','ON_HOLD','COMPLETED','CANCELLED')",
  assignee_id: 'fk:users|del=null', team_id: 'fk:teams|del=null', created_by: 'int', created_at: 'ts|nn', updated_at: 'ts|nn',
  completed_at: 'ts',
  self_added: 'bool|nn d=0', workflow_id: 'int',       // created by the employee from the timesheet (PM is notified)
};
T.task_stages = {
  id: 'id', task_id: 'fk:tasks|nn del=cascade', seq: 'int|nn', name: 's:120|nn', description: 's:1000',
  default_team_id: 'fk:teams|del=null', require_doc: 'bool|nn d=0',
};
T.task_stage_log = {
  id: 'id', task_id: 'fk:tasks|nn del=cascade', seq: 'int|nn', stage_name: 's:120|nn', assignee_id: 'fk:users|del=null',
  team_id: 'fk:teams|del=null', assigned_by: 'fk:users|del=null', assigned_at: 'ts|nn', picked_at: 'ts', completed_at: 'ts',
  outcome: 's:12', note: 's:4000', hours_spent: 'num',
};
T.comments = {
  id: 'id', entity_type: 's:20|nn', entity_id: 'int|nn', user_id: 'fk:users|nn', body: 'text|nn', created_at: 'ts|nn',
};
T.documents = {
  id: 'id', entity_type: 's:20|nn', entity_id: 'int|nn', stage_seq: 'int', filename: 's:255|nn', stored_name: 's:100|nn',
  size_bytes: 'int', description: 's:500', uploaded_by: 'fk:users|del=null', created_at: 'ts|nn',
};
T.activity = {
  id: 'id', entity_type: 's:20|nn', entity_id: 'int|nn', user_id: 'fk:users|del=null', action: 's:200|nn', details: 's:4000',
  created_at: 'ts|nn',
};
T.notifications = {
  id: 'id', user_id: 'fk:users|nn del=cascade', message: 's:1000|nn', link: 's:300', is_read: 'bool|nn d=0', created_at: 'ts|nn',
};
// ---- follow-up sheets
T.sheets = {
  id: 'id', project_id: 'fk:projects|nn del=cascade', name: 's:120|nn', description: 's:1000', source_file: 's:255',
  document_id: 'int', columns_json: 'text|nn', statuses_json: 'text|nn', created_by: 'int', created_at: 'ts|nn', updated_at: 'ts|nn',
};
T.sheet_rows = {
  id: 'id', sheet_id: 'fk:sheets|nn del=cascade', seq: 'int|nn', data_json: 'text', status: 's:60',
  assignee_id: 'fk:users|del=null', task_id: 'fk:tasks|del=null', updated_by: 'int', updated_at: 'ts|nn',
};
// ---- recurring checklists
T.checklists = {
  id: 'id', name: 's:200|nn', description: 's:2000', frequency: "s:8|nn ck=frequency IN ('DAILY','WEEKLY','MONTHLY')",
  team_id: 'fk:teams|del=null', client_id: 'fk:clients|del=null', project_id: 'fk:projects|del=null',
  owner_id: 'fk:users|del=null', assignee_id: 'fk:users|del=null', due_time: 's:5|nn d=10:00', weekday: 'int|nn d=0',
  month_day: 'int|nn d=1', expected_minutes: 'int', is_active: 'bool|nn d=1', created_by: 'int', created_at: 'ts|nn',
};
T.checklist_items = {
  id: 'id', checklist_id: 'fk:checklists|nn del=cascade', seq: 'int|nn', item_text: 's:300|nn', required: 'bool|nn d=1',
  is_active: 'bool|nn d=1',
};
T.checklist_runs = {
  id: 'id', checklist_id: 'fk:checklists|nn del=cascade', period_key: 's:10|nn', period_start: 'day|nn',
  status: 's:12|nn d=PENDING', started_at: 'ts', completed_at: 'ts', minutes: 'int', done_by: 'fk:users|del=null', note: 's:4000',
  _uq: [['checklist_id', 'period_key']],
};
T.checklist_run_items = {
  run_id: 'fk:checklist_runs|nn del=cascade', item_id: 'fk:checklist_items|nn del=cascade', checked: 'bool|nn d=0',
  note: 's:1000', checked_by: 'fk:users|del=null', checked_at: 'ts', _pk: ['run_id', 'item_id'],
};
// ---- support roster
T.support_shifts = {
  id: 'id', team_id: 'fk:teams|nn del=cascade', name: 's:40|nn', start_time: 's:5|nn', end_time: 's:5|nn', seq: 'int|nn d=1',
};
T.support_roster = {
  id: 'id', team_id: 'fk:teams|nn del=cascade', shift_id: 'fk:support_shifts|nn del=cascade', client_id: 'fk:clients|del=null',
  user_id: 'fk:users|nn del=cascade', backup_id: 'fk:users|del=null', date_from: 'day|nn', date_to: 'day', notes: 's:500',
  created_by: 'int', created_at: 'ts|nn',
};
// ---- leave & WFH
T.app_settings = { setting_key: 's:60|nn', setting_value: 's:500', _pk: ['setting_key'] };
T.leave_types = {
  id: 'id', code: 's:8|nn uq', name: 's:100|nn', kind: "s:5|nn d=LEAVE ck=kind IN ('LEAVE','WFH')", annual_quota: 'num',
  paid: 'bool|nn d=1', allow_half: 'bool|nn d=1', color: 's:10|nn d=blue', description: 's:500', is_active: 'bool|nn d=1',
  sort_order: 'int|nn d=1',
};
T.holidays = { id: 'id', hdate: 'day|nn uq', name: 's:100|nn', optional: 'bool|nn d=0' };
T.leave_quota = {
  user_id: 'fk:users|nn del=cascade', leave_year: 'int|nn', leave_type_id: 'fk:leave_types|nn del=cascade', quota: 'num|nn',
  _pk: ['user_id', 'leave_year', 'leave_type_id'],
};
T.leave_requests = {
  id: 'id', user_id: 'fk:users|nn del=cascade', leave_type_id: 'fk:leave_types|nn', date_from: 'day|nn', date_to: 'day|nn',
  half_day: 's:6', days: 'num|nn', reason: 's:1000', contact: 's:200',
  status: "s:10|nn d=PENDING ck=status IN ('PENDING','APPROVED','REJECTED','CANCELLED')",
  approver_id: 'fk:users|del=null', decided_by: 'fk:users|del=null', decided_at: 'ts', decision_note: 's:1000', created_at: 'ts|nn',
};

/* Daily timesheet: hours per task per day (today / yesterday / last working day are editable). */
T.timesheet_entries = {
  id: 'id', user_id: 'fk:users|nn del=cascade', work_date: 'day|nn', project_id: 'fk:projects|nn del=cascade',
  task_id: 'fk:tasks|del=null', hours: 'num|nn', note: 's:1000', created_at: 'ts|nn', updated_at: 'ts|nn',
};
/* One row per reminder / escalation sent - the unique key stops duplicates (2 app processes, re-runs). */
T.timesheet_alerts = {
  id: 'id', user_id: 'fk:users|nn del=cascade', work_date: 'day|nn', kind: 's:10|nn', sent_at: 'ts|nn',
  _uq: [['user_id', 'work_date', 'kind']],
};

/* Chat: one-to-one (DM), groups (created by MD / AMD / PM) and one PROJECT group per project (kept in step automatically). */
T.chat_rooms = {
  id: 'id', kind: "s:8|nn ck=kind IN ('DM','GROUP','PROJECT')", name: 's:150', project_id: 'fk:projects|del=cascade',
  dm_key: 's:40|uq', created_by: 'int', created_at: 'ts|nn', last_msg_at: 'ts',
};
T.chat_members = {
  room_id: 'fk:chat_rooms|nn del=cascade', user_id: 'fk:users|nn del=cascade', member_role: 's:8|nn d=MEMBER',
  joined_at: 'ts|nn', last_read_id: 'int|nn d=0',
  _pk: ['room_id', 'user_id'],
};
T.chat_messages = {
  id: 'id', room_id: 'fk:chat_rooms|nn del=cascade', user_id: 'fk:users|del=null', body: 's:4000|nn',
  created_at: 'ts|nn', edited_at: 'ts', is_deleted: 'bool|nn d=0',
};

const INDEXES = [
  ['chat_messages', ['room_id', 'id']], ['chat_members', ['user_id']], ['chat_rooms', ['project_id']],
  ['timesheet_entries', ['user_id', 'work_date']], ['timesheet_entries', ['project_id', 'work_date']], ['timesheet_entries', ['task_id']],
  ['client_divisions', ['client_id']], ['projects', ['division_id']],
  ['tasks', ['project_id']], ['tasks', ['assignee_id', 'status']], ['tasks', ['team_id', 'status']], ['tasks', ['module_id']],
  ['task_stages', ['task_id', 'seq']], ['task_stage_log', ['task_id']], ['task_stage_log', ['assignee_id', 'completed_at']],
  ['activity', ['entity_type', 'entity_id']], ['comments', ['entity_type', 'entity_id']], ['documents', ['entity_type', 'entity_id']],
  ['notifications', ['user_id', 'is_read']], ['projects', ['pm_id', 'status']], ['projects', ['client_id']],
  ['project_stages', ['project_id', 'seq']], ['modules', ['project_id']], ['sheet_rows', ['sheet_id', 'seq']],
  ['sheet_rows', ['assignee_id']], ['checklist_runs', ['checklist_id', 'period_start']],
  ['support_roster', ['team_id', 'shift_id', 'date_from']], ['leave_requests', ['user_id', 'date_from']],
  ['leave_requests', ['date_from', 'date_to', 'status']], ['users', ['reporting_manager_id']], ['team_members', ['user_id']],
];

function parseCol(spec) {
  const [type, opts = ''] = spec.split('|');
  const o = { type, nn: false, uq: false, def: undefined, del: undefined, ck: undefined };
  // check constraint may contain spaces: take everything after 'ck='
  let rest = opts;
  const ckAt = rest.indexOf('ck=');
  if (ckAt >= 0) { o.ck = rest.slice(ckAt + 3).trim(); rest = rest.slice(0, ckAt); }
  for (const t of rest.split(/\s+/).filter(Boolean)) {
    if (t === 'nn') o.nn = true;
    else if (t === 'uq') o.uq = true;
    else if (t.startsWith('d=')) o.def = t.slice(2);
    else if (t.startsWith('del=')) o.del = t.slice(4);
  }
  return o;
}

module.exports = { TABLES: T, INDEXES, parseCol };
