/* Working days and dates in India time (Asia/Kolkata), independent of the server's own time zone.
   Working day = Monday-Friday and not a (non-optional) holiday. Saturday is optional: people may fill it,
   but there are no reminders or escalations for it. Dates are 'YYYY-MM-DD' strings. */
const TZ = 'Asia/Kolkata';
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function istNow(d = new Date()) {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
const istToday = () => istNow().date;
function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const weekday = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };   // 0 = Sunday
const isWorkingDay = (ymd, holidays) => { const w = weekday(ymd); return w >= 1 && w <= 5 && !holidays.has(ymd); };
function prevWorkingDay(ymd, holidays) {
  let d = addDays(ymd, -1);
  for (let i = 0; i < 30 && !isWorkingDay(d, holidays); i += 1) d = addDays(d, -1);
  return d;
}
/* Days a person may still fill: today, yesterday and the last working day (Monday can still fill Friday). */
function editableDates(today, holidays) {
  return [...new Set([today, addDays(today, -1), prevWorkingDay(today, holidays)])].sort().reverse();
}
function workingDaysBetween(from, to, holidays) {
  const out = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) if (isWorkingDay(d, holidays)) out.push(d);
  return out;
}
async function holidaySet(c) {
  return new Set((await c.query('SELECT hdate FROM holidays WHERE optional = 0')).map((r) => r.hdate));
}
const label = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }); };

module.exports = { TZ, istNow, istToday, addDays, weekday, isWorkingDay, prevWorkingDay, editableDates, workingDaysBetween, holidaySet, label };
