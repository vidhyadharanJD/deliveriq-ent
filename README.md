# DeliverIQ Enterprise (Phase 1)
React + Node.js + Oracle Database 23ai · ProwessIQ Information Systems Pvt Ltd

```
Browser ─▶ Nginx :8085 (HTTPS later) ─▶ Node.js API :7010 (pm2, 2 processes) ─▶ Oracle 23ai PDB JARVIS, schema DELIVERIQ
                                        └─ also serves the built React app
```
Installed at `/u01/reactJS/deliveriq` on the application server (the Python DeliverIQ on :7005 keeps running).

## Install — step by step

### Option 1: Oracle Autonomous Database (ATP)  — nothing to run on the database side
1. Copy the wallet zip (e.g. `Wallet_OCTANE.zip`) to the application server, e.g. `/home/oracle/Wallet_OCTANE.zip`.
2. On the application server:
```
mkdir -p /tmp/diq_ent && unzip -q deliveriq-ent.zip -d /tmp/diq_ent && cd /tmp/diq_ent/deliveriq-ent/scripts
sudo bash 00_prereqs.sh     # Node.js 22, pm2, Nginx, SELinux + firewall (once)
sudo bash 01_mkdir.sh       # /u01/reactJS/deliveriq folders (once)
bash 02_install.sh          # choose 1 (ATP): wallet path, service (octane_tp), wallet password,
                            # new DELIVERIQ password, ADMIN password (once, not saved) -> creates user + tables,
                            # seeds data, creates the first MD login, starts the app behind Nginx
pm2 startup systemd         # run the sudo command it prints, so the app starts on boot
```
The wallet is copied to `/u01/reactJS/deliveriq/wallet` (readable only by the app user).
Recommended: in the ATP console set an **Access Control List** with the application server's public / NAT IP.

### Option 2: Oracle Base Database (DBCS, PDB JARVIS)
On the DB server as `oracle`: `sqlplus / as sysdba @01_create_schema.sql` (creates tablespace + DELIVERIQ user,
prints the PDB service name). Then run the same three scripts above on the application server and choose 2.
Tables are created by the installer (or manually with `02_tables.sql`).

OCI: allow TCP 8085 (later 443) inbound to the application server; DBCS also needs TCP 1521 from the app subnet,
ATP needs outbound TCP 1522 from the app server (internet or NAT gateway).

Open `http://<app-server-ip>:8085/` and sign in with the MD account.

## Upgrades
Unzip the new package to /tmp (never inside /u01/reactJS/deliveriq) and run `bash 02_install.sh` again.
`db/02_tables.sql` is safe to re-run (CREATE … IF NOT EXISTS) when new tables arrive.

## Admin
```
cd /u01/reactJS/deliveriq/app/server && set -a && . ../../deliveriq.env && set +a
node scripts/setup.js check                       # DB connection + tables
node scripts/setup.js reset-password user@prowessiq.com
pm2 status | pm2 logs deliveriq | pm2 restart deliveriq
```

## HTTPS later
Put the certificate + key in `/etc/nginx/ssl/`, use the HTTPS block at the bottom of `/etc/nginx/conf.d/deliveriq.conf`,
set `COOKIE_SECURE=1` in `/u01/reactJS/deliveriq/deliveriq.env`, then `sudo systemctl reload nginx && pm2 restart deliveriq`.

## What is in Phase 1
Login (email), forced first-login password change, People (roles, reporting manager, teams), Clients, Teams (codes),
Workflows (stage templates), Projects (MD pool / PM self-assign, automatic codes CLIENT-TEAM-PRJ-FY-SEQ, stages,
status, PM reassignment, audit trail), Dashboard, Notifications. The full schema for every module is already created.

**Chat** (top bar / sidebar): one-to-one chats, groups (created by MD, AMD and PMs; the creator is admin and adds/removes
people) and one group per project, kept in step automatically (PM + delivery team + everyone with a task). Unread counts,
search, delete own messages. The browser checks for new messages every 3 seconds.

**Tasks, daily timesheet, divisions, reports**: the PM adds tasks on a project's Tasks tab and assigns them; people see them in
My Work and record hours per task in Timesheet (today, yesterday and the last working day; 0.25-16 h per task). Monday-Friday
(India time, holidays skipped; Saturday optional, never chased): 5:30 PM reminder if today is empty, 10:00 next working day the
reporting manager is told. Clients can have divisions (e.g. Titan: Jewellery, Watches); each project can belong to one.
Reports (MD/AMD/HR all, PM own projects, employee own hours): by person, project, client & division, task, detail and
timesheet compliance, with Excel download.

**Modules and the full task flow** (merged from the Python DeliverIQ): a project has **Modules** (M01, M02 … with type, target,
status, progress) and **Tasks** grouped by module or on their own. Add one task, or **Quick add** (one task per line). A task is
*simple* (one person, status Open → In progress → Completed) or follows **stages** (the project's workflow, any workflow, or one
step): the PM routes each stage to a person or a **team queue**; anyone in the team **picks it up** (or releases it back); the assignee
**completes the stage** with a note and hours (the hours go into that day's timesheet; a stage can demand a document first); the PM
routes the next stage, sends one back, or **closes** the task. Hold / resume / cancel, comments, documents (25 MB, program files
refused), stage history and audit on the task page. **All Tasks** lists every task you may see with filters (status, project,
module, person, team queue, overdue / next 7 days, self-added, search). **My Work** shows your team queue with Pick up.
**Own tasks**: from Timesheet or My Work, "Add my own task" puts a self-added task on an active project you work on (you manage it,
your team delivers it, or you have tasks there), assigned to you; the PM is notified.

**Leave & WFH** (menu Leave & WFH): employees apply for leave or work from home (full or half day; days exclude weekly offs and
holidays), see balances per type and cancel pending / not-yet-started leave. The reporting manager approves or rejects (HR, MD
and AMD can decide any request; nobody but MD/AMD approves their own), sees the balance and the person's tasks due during the
leave, and can revoke approved leave. Team calendar for everyone (other people's reasons hidden), "on leave / WFH today".
HR / MD / AMD: balances per person with per-person quota overrides, and setup (leave types with yearly quota / paid / half days /
colour, holidays incl. optional ones, leave-year start month, weekly off). People on approved full-day leave are not sent
timesheet reminders, not reported as missing, and cannot be given new tasks until they are back; WFH still fills the timesheet.

**Checklists** (daily / weekly / monthly, due by a time; India time): MD/AMD/HR and PMs create them with items (required or
optional) for one person or a team. Each period someone *takes* a team checklist (only one person; they can release it), ticks the
items with notes, and completes it (all required items needed; minutes taken recorded). History per period (done / done late /
missed), on-time %, average time; the owner is told when it is done; managers can reopen a run. "To do now" in Checklists and My Work.

**Support Roster**: shifts per team (one click for Morning 08-20 + Night 20-08, or your own), support person + backup per shift,
optionally per client, for a date range (people on leave are refused). "On duty now" with phone numbers (night shifts after
midnight count from the evening they started), a 7-day grid that shows gaps, and ending assignments. Managed by MD/AMD/HR and
the team's manager; everyone sees it.

**Follow-up Sheets** (menu, and a project tab): import a client's Excel / CSV tracker (pick the worksheet and header row; column types
text / long text / number / date / status / person are guessed; owner names and e-mails are matched to DeliverIQ users; dates in
Indian formats are understood) or start a blank tracker. Edit in a grid (saves per cell), filter, add / move rows, bulk status /
assign / delete, turn rows into tasks (owner and due date carried over), change columns and status values, export to Excel. People
see their rows under My Work > My follow-up items and update the status there (the PM is told). PM of the project and MD/AMD edit; HR views.

**Workload** (MD/AMD/HR all; PM their people): Free / Available / Busy / Overloaded / On leave per person from open tasks, open
estimated hours and open follow-up rows (thresholds LOAD_BUSY, LOAD_OVER, HOURS_OVER in deliveriq.env), with overdue / high / on-hold
counts and what each person delivered in the last 7/30/90 days (stages, tasks, hours). Click a name for their open work.

**AI Assistant** (menu): ask in plain English (or Tamil) about your tasks, team queue, timesheet, leave balance, who is away, who is on
support, checklists, overdue work, a project's status, or (managers) who is free and how busy a person is. The server builds a data
block from what *you* may see and sends it to the local Ollama model (LLM_URL / LLM_MODEL in deliveriq.env, default qwen2.5:3b on
127.0.0.1:11434 - nothing leaves the server). The answer streams in; if the model is down or slow, the matching data is shown instead. A floating chat button (bottom right,
every page) opens the same conversation in a small panel; it is kept for the browser session and cleared at sign-out.

**Workflow per task**: projects have no workflow. When a task is created (by the PM, by Quick add, from a follow-up sheet row,
or by an employee as their own task) you choose how it is done - simple, one stage, or a workflow (company-wide, this client's or
this PM's), with the stage chain shown - and the task must be assigned right then, to a person or a team queue (stage 1 for a
workflow). The Workflows page counts how many tasks use each workflow. Older projects keep their stages for tasks already using them.

**Bulk upload people** (People > Bulk upload, MD/AMD/HR): download the sample Excel (Role dropdown, Example and Instructions
sheets, existing people and team codes), fill one row per person, drag & drop it, check the preview (every row Ready / Skipped /
Fix needed with the reason) and click Create. Reporting managers may be rows of the same file; existing emails are skipped;
blank password = temporary password (download the list once). The file is not stored.

**Sign in with Zoho** (OpenID Connect): button on the login page when `ZOHO_CLIENT_ID` / `ZOHO_CLIENT_SECRET` are set in
`deliveriq.env`. Only verified `@prowessiq.com` Zoho accounts of active DeliverIQ users get in (HR still adds people and sets
roles); the Zoho id is linked on first use (`users.zoho_id`). Password login stays as a fallback. Turn on/off: add/remove the
ZOHO_* lines (one-time job "Set Zoho sign-in") and reload. Zoho client: api-console.zoho.in, redirect
`http://140.245.203.251:8085/api/auth/zoho/callback`.

**Sign in with face** (via AttendIQ's face engine with a head-turn liveness check): login page button, shown when
`ATTENDIQ_URL`, `ATTENDIQ_SSO_SECRET` and `ATTENDIQ_FACE_LOGIN=1` are set. AttendIQ recognises the person and returns a one-time
`diqf1` pass (60 s, bound to the browser by a state cookie) to `/face-callback`. AttendIQ side: docs/ATTENDIQ_FACE_LOGIN_PROMPT.md.

**Colour themes** (top bar 🎨): ProwessIQ (default), Dark, Ocean, Forest, Royal. Each user's choice is saved
(`users.theme`) and follows them to any device; "Company default" follows the theme MD/AMD/HR set for everyone
(`app_settings.company_theme`, also used on the login page). New themes: add to `client/src/themes.js`,
`client/src/themes.css` and `THEMES` in `server/src/util.js`.

Next phases: tasks & modules & board & documents → checklists, support roster, follow-up sheets, workload →
leave & WFH → AI assistant + migration of data from the current DeliverIQ.

## Developers
`server/` Express API (`npm test` runs API tests on an in-memory SQLite copy) · `client/` React + Vite (`npm run build`)
· `server/src/schema.js` is the single source of the data model → `npm run ddl` regenerates `db/02_tables.sql`.
New columns on existing tables are added automatically on deploy (`setup.js ddl` compares with `user_tab_columns`).

## Automatic deploys from GitHub
Code lives in the private repo `vidhyadharanJD/deliveriq-ent`. Every push to `main` runs
`.github/workflows/deploy.yml` on the self-hosted runner on jd-app:
tests -> build -> `scripts/02_install.sh --upgrade` (no questions; updates tables first; reloads with no downtime;
puts the previous version back by itself if `/api/health` fails; the failed copy is kept in `app.failed`).
Results: GitHub repo -> **Actions** tab. The running version is in `/u01/reactJS/deliveriq/app/VERSION`.

One-time runner setup (as oracle): GitHub repo -> Settings -> Actions -> Runners -> New self-hosted runner (Linux),
copy the token, then `bash /u01/reactJS/deliveriq-ent/scripts/03_runner_setup.sh`. Runner logs: `pm2 logs gh-runner`.
Manual re-deploy: Actions tab -> "Deploy to jd-app" -> Run workflow.

