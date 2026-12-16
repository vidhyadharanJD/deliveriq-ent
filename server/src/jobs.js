/* Timesheet reminders (India time, Monday-Friday working days only; Saturday/Sunday/holidays never chased):
     17:30  reminder to everyone who must fill (app_settings timesheet_roles, default PM,EMP) and has no hours for today
     10:00  for the previous working day still empty: notify the reporting manager (and the person)
   Each message is recorded in timesheet_alerts (unique user + day + kind), so two app processes or restarts
   never send it twice. Runs in pm2 instance 0 only; JOBS=0 switches it off (tests). */
const db = require('./db');
const U = require('./util');
const W = require('./workdays');

async function due(c, date) {
  const roles = await require('./routes/work').tsRoles(c);
  const users = (await c.query(`SELECT u.id, u.name, u.role_code, u.reporting_manager_id, u.date_of_joining, u.created_at
                                  FROM users u WHERE u.is_active = 1`)).filter((u) => roles.includes(u.role_code));
  const filled = new Set((await c.query('SELECT DISTINCT user_id FROM timesheet_entries WHERE work_date = :d AND hours > 0', { d: date })).map((r) => r.user_id));
  const away = await require('./leave').fullLeaveDays(c, date, date);          // full-day approved leave: not chased
  return users.filter((u) => !filled.has(u.id) && !away.has(u.id)
    && !(u.date_of_joining && u.date_of_joining > date)
    && !(u.created_at && new Date(u.created_at).toISOString().slice(0, 10) > date));
}
async function once(c, userId, date, kind) {             // true = first time (record it); false = already sent
  if (await c.one('SELECT id FROM timesheet_alerts WHERE user_id = :u AND work_date = :d AND kind = :k', { u: userId, d: date, k: kind })) return false;
  try { await c.insert('timesheet_alerts', { user_id: userId, work_date: date, kind, sent_at: U.now() }); return true; } catch (e) { return false; }
}

async function remind(date) {
  let n = 0;
  for (const u of await db.read((c) => due(c, date))) {
    await db.tx(async (c) => {
      if (!(await once(c, u.id, date, 'REMIND'))) return;
      await U.notify(c, null, [u.id], `Reminder: please fill your timesheet for today (${W.label(date)}).`, '/timesheet');
      n += 1;
    });
  }
  return n;
}

async function escalate(date) {
  let n = 0;
  for (const u of await db.read((c) => due(c, date))) {
    await db.tx(async (c) => {
      if (!(await once(c, u.id, date, 'ESCALATE'))) return;
      if (u.reporting_manager_id) await U.notify(c, null, [u.reporting_manager_id], `${u.name} has not recorded any work for ${W.label(date)}.`, '/reports?tab=compliance');
      await U.notify(c, null, [u.id], `No timesheet for ${W.label(date)} - your reporting manager has been told. You can still fill it today.`, `/timesheet?date=${date}`);
      await U.log(c, null, 'timesheet', u.id, 'Timesheet missing - manager notified', date);
      n += 1;
    });
  }
  return n;
}

let last = { remind: '', escalate: '' };
async function tick(at = new Date()) {
  const { date, minutes } = W.istNow(at);
  const hol = await db.read((c) => W.holidaySet(c));
  if (!W.isWorkingDay(date, hol)) return;
  if (minutes >= 17 * 60 + 30 && last.remind !== date) { last.remind = date; await remind(date); }
  if (minutes >= 10 * 60 && last.escalate !== date) { last.escalate = date; await escalate(W.prevWorkingDay(date, hol)); }
}

function start() {
  if (process.env.JOBS === '0' || process.env.NODE_ENV === 'test') return;
  if (String(process.env.NODE_APP_INSTANCE || '0') !== '0') return;            // one pm2 instance does the jobs
  const run = () => tick().catch((e) => console.error(new Date().toISOString(), 'timesheet job:', e.message));
  setTimeout(run, 30e3).unref();
  setInterval(run, 60e3).unref();
}

module.exports = { start, tick, remind, escalate, due };
