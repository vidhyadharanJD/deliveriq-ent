# DeliverIQ Enterprise — guide for Claude

Internal project-delivery tracker for ProwessIQ Information Systems Pvt Ltd.
React (Vite) frontend + Node.js/Express API + Oracle Autonomous Database 26ai (ATP, schema DELIVERIQ, wallet/mTLS).

## Layout
```
server/                 Node API (CommonJS, Node 22)
  src/index.js          app setup, error handler, mounts routes under /api
  src/config.js         all settings come from env (deliveriq.env)
  src/db.js             Oracle pool (node-oracledb thin, wallet) + SQLite emulation for tests
  src/schema.js         SINGLE SOURCE of the data model (all 29 tables)
  src/auth.js           JWT cookie, roles(), csrf (X-DIQ header), passwords
  src/util.js           h() wrapper, HttpError/bad/forbidden, log(), notify(), codes, validators
  src/routes/*.js       auth.js, people.js (users/clients/teams), projects.js (workflows/projects/dashboard/notifications)
  scripts/gen-ddl.js    schema.js -> db/02_tables.sql (Oracle) and SQLite DDL for tests
  scripts/setup.js      check | ddl | seed | create-md | create-user | reset-password
  test/api.test.js      API tests (node:test) against in-memory SQLite
client/                 React 18 + react-router 6, plain CSS (src/app.css = design system, src/extra.css)
  src/api.js            fetch wrapper (adds X-DIQ header, JSON errors)
  src/components/ui.jsx Icon, Badge, Prio, Progress, Field, useApi, toasts, date helpers
  src/components/Layout.jsx  sidebar, topbar, auth context (useAuth, isExec)
  src/pages/*.jsx       one file per area
db/                     01_create_schema.sql (DBCS only), 02_tables.sql (GENERATED - never edit by hand)
scripts/                00_prereqs.sh, 01_mkdir.sh, 02_install.sh (install/upgrade), ecosystem.config.js (pm2)
nginx/deliveriq.conf    template, __PORT__ replaced by NGINX_PORT (default 8085)
```
Installed copy runs from `/u01/reactJS/deliveriq` (pm2 app `deliveriq`, port 7010 behind Nginx :8085).
The old Python DeliverIQ in `/u01/python` must never be touched.

## Roles & rules (business)
MD, AMD (exec: everything) · HR (people, teams, workflows) · PM (own projects, can create projects -> becomes PM)
· EMP. Every non-MD user needs a reporting manager. Project code = CLIENT(3)-TEAM(3)-NAME(3)-FY(Apr-Mar)-SEQ.
All changes write to `activity` (audit) via `U.log()`; people affected get `U.notify()`.

## Coding rules
- SQL must work on Oracle 23ai/26ai AND the SQLite test emulation: named binds `:name`, `COALESCE`,
  `FETCH FIRST n ROWS ONLY`, no vendor date functions (bind JS Dates / 'YYYY-MM-DD' strings), no LISTAGG
  (aggregate in JS), avoid Oracle reserved words as column names. Result keys are lower-case.
- Inserts: `await c.insert(table, {...})` returns the new id. Writes go inside `db.tx(async c => ...)`; reads `db.read`.
- IN-lists: `db.inList('p', ids)` -> `{sql, binds}`.
- Dates without time are `day` columns ('YYYY-MM-DD' strings). Timestamps are bound as JS `Date`.
- Route handlers: wrap with `h()`, guard with `A.roles(...)`, throw `bad()/forbidden()/notFound()`.
- New table/column: edit `server/src/schema.js`, run `npm run ddl` (regenerates db/02_tables.sql). The installer
  runs `setup.js ddl`, which only CREATEs missing tables/indexes. For a NEW COLUMN on an existing table also add an
  idempotent `ALTER TABLE ... ADD` step (see "Schema changes" below) — CREATE TABLE IF NOT EXISTS won't add it.
- UI: reuse classes from app.css (card, card-h, card-b, grid g2/g3/g4/g-main, table.t, badge b-*, btn primary/navy/ghost,
  form/row/field, tabs, kpi). Keep ProwessIQ colours (navy #17365d, orange #f28c28).
- Never put secrets, wallet files or deliveriq.env in the repo.

## Schema changes (columns on existing tables)
Automatic: `setup.js ddl` runs `addMissingColumns()`, which compares schema.js with `user_tab_columns` and runs
`ALTER TABLE x ADD (...)` for anything missing (never drops). A new NOT NULL column needs a default (`d=`).
Renames / type changes / data fixes still need an explicit, re-runnable step in setup.js.
Theming: colours only through CSS variables (app.css :root, overridden in themes.css). No hard-coded #fff surfaces.

## Commands
```
cd server && npm test                 # must pass before delivering
cd server && npm run ddl              # after schema.js changes
cd client && npm install && npm run build   # produces client/dist (served by Node)
cd scripts && bash 02_install.sh      # deploy/upgrade the installed copy (keeps env, wallet, uploads, data)
git push origin main                  # = deploy: GitHub Actions runner on jd-app runs tests + 02_install.sh --upgrade
                                      #   (auto-rollback on failed health check; see Actions tab for the log)
pm2 logs deliveriq --lines 100        # runtime errors
```
Local run against SQLite: `cd server && DB_DRIVER=sqlite SQLITE_FILE=/tmp/diq.db PORT=7010 node src/index.js`

## Definition of done for an enhancement
1. Backend route + permission checks + audit log + notifications where people are affected.
2. Frontend page/section using existing components and styles.
3. Tests added to server/test for the new API behaviour; `npm test` passes; client builds without errors.
4. README "What is in" section updated. Deploy = push to `main` (only after the user said "go ahead").

## Links to other apps (do not break)
AttendIQ depends on ATTENDIQ_EMPLOYEES_V and /api/sso/attendiq - do not rename.
- Views live in `server/src/views.js` (ATTENDIQ_EMPLOYEES_V); `setup.js ddl` creates/replaces them on every
  deploy. AttendIQ's installer grants SELECT on it to its schema ATTENDIQ. Keep the column names and meanings.
- `server/src/routes/sso.js` builds the one-time `aiq1.` HMAC-SHA256 token (60 s) from `ATTENDIQ_SSO_SECRET`; the URL is
  `ATTENDIQ_URL + "/sso#t=" + token`. Role EMP is sent as EMPLOYEE. Both env values empty = menu hidden, endpoint 404.
- AttendIQ: repo vidhyadharanJD/attendiq, Node 7030, Nginx HTTPS 8087, schema ATTENDIQ.

## Bulk user upload
`server/src/routes/bulk.js` (exceljs): template / preview / import, raw .xlsx body (6 MB, 1000 rows). Same rules as saveUser in
people.js (creatableRoles, manager required except MD, unique email) - keep both in step. Managers inside the file are created first.

## Sign in with Zoho
`server/src/routes/zoho.js` (OIDC: state+nonce+PKCE cookie `diq_zoho`, RS256 ID token checked against `{accounts-server}/oauth/v2/keys`,
only accounts.zoho.* servers trusted). Access rule: verified email in ZOHO_ALLOWED_DOMAINS + existing active user; `users.zoho_id`
bound on first login. Zoho sessions carry `via:'zoho'` and skip the forced password change. Secret only in deliveriq.env /
GitHub Actions secret ZOHO_CLIENT_SECRET - never in Git or chat.

## Sign in with face (AttendIQ)
`server/src/routes/face.js`: /api/auth/face/start (state cookie `diq_face`, redirect to ATTENDIQ_URL/face-login?state=) and
/api/auth/face/complete (verifies `diqf1.` HMAC pass: aud 'deliveriq', sub = users.id, state = cookie, 60 s, nonce once).
Client page /face-callback reads `#t=`. Button needs ATTENDIQ_FACE_LOGIN=1. AttendIQ contract: docs/ATTENDIQ_FACE_LOGIN_PROMPT.md.

## Tasks, timesheet, divisions, reports
`server/src/routes/work.js` (+ `workdays.js` India-time working days, `jobs.js` reminders). Tables client_divisions, timesheet_entries,
timesheet_alerts (unique user+day+kind = never sent twice; jobs run in pm2 instance 0 only). Who must fill: app_settings
`timesheet_roles` (default PM,EMP). Report scope: MD/AMD/HR all, PM own projects (+ own entries), EMP own entries.

## Modules & tasks
`server/src/routes/tasks.js` (TASK_SELECT is shared with work.js). Simple task = no task_stages rows (status via /tasks/:id/status).
Staged task = task_stages copied at creation (flow simple | single | project | wf:<id>); runs in task_stage_log (one open run =
completed_at NULL). route/pickup/release/complete/close/hold endpoints; complete adds hours to today's timesheet_entries.
Workflow is chosen PER TASK (projects have none; project_stages only for older tasks with flow 'project'): workflowsFor(p) = active
GLOBAL + the project's client's + the project's PM's workflows; tasks.workflow_id records it. needAssign(): every new task is assigned at
creation (person or team) - task create, quick add, sheet rows -> tasks (rows need an owner).
Self-added tasks: POST /my/tasks {flow simple | wf:<id>}, only projects from myProjects(); assigned to the creator (stage 1), IN_PROGRESS;
tasks.self_added = 1; PM notified.
Documents: raw body + X-Filename header -> UPLOAD_DIR/tasks/<random>, download /api/documents/:id (permission-checked).

## Leave & WFH
`server/src/leave.js` (helpers: settings leave_year_start / weekly_off with 0 = Monday, countDays, balances, fullLeaveDays, blockReason)
+ `routes/leave.js`. Approver = reporting manager (stored on the request); HR/MD/AMD decide any. Used by jobs.due (no reminder),
compliance (leave days not missed), timesheet day list, and tasks assign (blockReason). Holidays table is shared with timesheets.

## Checklists & support roster
`routes/checklists.js`: periods = DAILY 'YYYY-MM-DD', WEEKLY ISO 'YYYY-Www' (Monday start), MONTHLY 'YYYY-MM'; one checklist_runs row
per period (unique), created on first open; team take = UPDATE ... WHERE started_at IS NULL. States DONE/LATE/IN_PROGRESS/PENDING/
OVERDUE/MISSED computed from due time (IST). Removed items are is_active=0 (old runs keep them).
`routes/support.js`: support_shifts per team, support_roster entries (newest per client scope wins), on duty uses IST clock.

## Follow-up sheets & workload
`routes/sheets.js`: sheets.columns_json [{key c1.., label, type}] + statuses_json; sheet_rows.data_json {key: value}; person values are
'u:<id>' or free text; the FIRST status/person column is mirrored to sheet_rows.status / assignee_id (syncRow - always go through it).
Import = preview (nothing stored) then import with ?cfg= JSON, same file re-sent. isDone() decides "done" statuses.
`routes/workload.js`: loadMap() levels; route param is :person (":uid" is an Oracle reserved bind - the safety test catches it).

## AI assistant
`routes/assistant.js`: buildContext(c, user, msg) = live data the user may see (always: own tasks, team queue, PM inbox, follow-ups, checklists;
by keyword: timesheet, leave, away today, support duty, workload/people (PM/HR/exec only), overdue, projects). Streams Ollama /api/chat
(plain text); no model / error -> fallback() with the data. Model list cached 60 s. Nginx: proxy_buffering off, 300 s read timeout.
Client: pages/Assistant.jsx has one shared chat store (sessionStorage 'diq_ai') used by the page and AssistantWidget (floating button in Layout).

## Chat
`server/src/routes/chat.js`: chat_rooms (DM with dm_key 'minId-maxId', GROUP, PROJECT), chat_members (last_read_id = unread),
chat_messages. Group create: MD/AMD/PM. Project rooms synced by syncAll() at most once a minute (on /chat/rooms and /chat/unread).
Client polls /chat/rooms/:id/messages?after= every 3 s (no websockets - works with both pm2 processes).

## Roadmap (merge of the Python DeliverIQ, one deploy per step)
Done: 1 modules, tasks with stages, team queues, comments, documents, All Tasks, own tasks · 2 leave & WFH · 3 checklists + support roster ·
4 follow-up sheets + workload · 5 AI assistant. Not done: importing data from the Python DeliverIQ (needs the user's OK).
The Python version (`/u01/python/deliveriq/app/app.py`) is the functional reference for these.
