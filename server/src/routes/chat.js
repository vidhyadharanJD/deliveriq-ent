/* Chat: one-to-one messages, groups (created by MD / AMD / PM) and one group per project.
   Project groups are kept in step automatically: PM + members of the project's delivery team + task assignees.
   The browser polls /chat/updates every few seconds (works with both pm2 processes, no extra server). */
const router = require('express').Router();
const db = require('../db');
const U = require('../util');

const { h, bad, forbidden, notFound, str, int, now } = U;
const CREATORS = ['MD', 'AMD', 'PM'];
const isExec = (u) => U.EXEC.includes(u.role_code);

/* ------------------------------------------------------------ project groups */
async function projectMembers(c, p) {
  const ids = new Set();
  if (p.pm_id) ids.add(p.pm_id);
  if (p.team_id) for (const r of await c.query('SELECT m.user_id FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = :t AND u.is_active = 1', { t: p.team_id })) ids.add(r.user_id);
  for (const r of await c.query(`SELECT DISTINCT t.assignee_id FROM tasks t JOIN users u ON u.id = t.assignee_id
                                  WHERE t.project_id = :p AND u.is_active = 1 AND t.status <> 'CANCELLED'`, { p: p.id })) ids.add(r.assignee_id);
  return ids;
}
async function syncProject(c, p) {
  let room = await c.one("SELECT id, name FROM chat_rooms WHERE kind = 'PROJECT' AND project_id = :p", { p: p.id });
  const name = `${p.code} · ${p.name}`.slice(0, 150);
  if (!room) {
    if (['COMPLETED', 'CANCELLED'].includes(p.status)) return;
    const id = await c.insert('chat_rooms', { kind: 'PROJECT', name, project_id: p.id, created_by: p.pm_id, created_at: now() });
    room = { id, name };
  } else if (room.name !== name) await c.exec('UPDATE chat_rooms SET name = :n WHERE id = :id', { n: name, id: room.id });
  const want = await projectMembers(c, p);
  const have = new Set((await c.query('SELECT user_id FROM chat_members WHERE room_id = :r', { r: room.id })).map((r) => r.user_id));
  const top = Number((await c.one('SELECT COALESCE(MAX(id), 0) AS m FROM chat_messages WHERE room_id = :r', { r: room.id })).m);
  for (const u of want) if (!have.has(u)) await c.insert('chat_members', { room_id: room.id, user_id: u, member_role: u === p.pm_id ? 'ADMIN' : 'MEMBER', joined_at: now(), last_read_id: top });
  for (const u of have) if (!want.has(u)) await c.exec('DELETE FROM chat_members WHERE room_id = :r AND user_id = :u', { r: room.id, u });
}
let lastSync = 0;
async function syncAll(force) {
  if (!force && Date.now() - lastSync < 60e3) return;
  lastSync = Date.now();
  const projects = await db.read((c) => c.query("SELECT id, code, name, pm_id, team_id, status FROM projects WHERE status IN ('ACTIVE','ON_HOLD','OPEN')"));
  for (const p of projects) await db.tx((c) => syncProject(c, p));
}

/* ------------------------------------------------------------ helpers */
async function member(c, roomId, userId) {
  const m = await c.one(`SELECT r.id, r.kind, r.name, r.project_id, m.member_role FROM chat_rooms r JOIN chat_members m ON m.room_id = r.id
                          WHERE r.id = :r AND m.user_id = :u`, { r: roomId, u: userId });
  if (!m) throw forbidden('You are not a member of this chat.');
  return m;
}
const canManageGroup = (u, m) => m.kind === 'GROUP' && (m.member_role === 'ADMIN' || isExec(u));
async function activeUsers(c, ids) {
  const list = [...new Set((ids || []).map(int).filter(Boolean))];
  if (!list.length) return [];
  const l = db.inList('u', list);
  return (await c.query(`SELECT id, name FROM users WHERE is_active = 1 AND id IN (${l.sql})`, l.binds));
}

/* ------------------------------------------------------------ rooms */
router.get('/chat/rooms', h(async (req, res) => {
  await syncAll();
  const me = req.user.id;
  const out = await db.read(async (c) => {
    const rooms = await c.query(`SELECT r.id, r.kind, r.name, r.project_id, r.last_msg_at, m.last_read_id, m.member_role,
        (SELECT COUNT(*) FROM chat_messages x WHERE x.room_id = r.id AND x.id > m.last_read_id AND (x.user_id IS NULL OR x.user_id <> :me) AND x.is_deleted = 0) AS unread,
        (SELECT COUNT(*) FROM chat_members y WHERE y.room_id = r.id) AS members
      FROM chat_rooms r JOIN chat_members m ON m.room_id = r.id AND m.user_id = :me
      ORDER BY COALESCE(r.last_msg_at, r.created_at) DESC`, { me });
    if (!rooms.length) return [];
    const l = db.inList('r', rooms.map((r) => r.id));
    const last = await c.query(`SELECT x.room_id, x.body, x.is_deleted, x.created_at, u.name AS user_name FROM chat_messages x LEFT JOIN users u ON u.id = x.user_id
                                  WHERE x.id IN (SELECT MAX(id) FROM chat_messages WHERE room_id IN (${l.sql}) GROUP BY room_id)`, l.binds);
    const others = await c.query(`SELECT m.room_id, u.id, u.name, u.designation FROM chat_members m JOIN chat_rooms r ON r.id = m.room_id JOIN users u ON u.id = m.user_id
                                    WHERE r.kind = 'DM' AND m.user_id <> :me AND m.room_id IN (${l.sql})`, { me, ...l.binds });
    const lastBy = Object.fromEntries(last.map((x) => [x.room_id, x]));
    const otherBy = Object.fromEntries(others.map((x) => [x.room_id, x]));
    return rooms.map((r) => {
      const o = otherBy[r.id]; const x = lastBy[r.id];
      return { ...r, unread: Number(r.unread), members: Number(r.members), title: r.kind === 'DM' ? (o ? o.name : 'Former colleague') : r.name,
        subtitle: r.kind === 'DM' ? (o && o.designation) || '' : r.kind === 'PROJECT' ? 'Project group' : `${r.members} members`,
        other_id: o ? o.id : null, last: x ? { text: x.is_deleted ? 'Message deleted' : x.body.slice(0, 120), by: x.user_name, at: x.created_at } : null };
    });
  });
  res.json(out);
}));

router.post('/chat/dm', h(async (req, res) => {
  const me = req.user; const other = int(req.body.user_id);
  if (!other || other === me.id) throw bad('Pick a colleague to chat with.');
  const out = await db.tx(async (c) => {
    if (!(await activeUsers(c, [other])).length) throw bad('That person is not active.');
    const key = [me.id, other].sort((a, b) => a - b).join('-');
    const r = await c.one('SELECT id FROM chat_rooms WHERE dm_key = :k', { k: key });
    if (r) return { id: r.id };
    const id = await c.insert('chat_rooms', { kind: 'DM', dm_key: key, created_by: me.id, created_at: now() });
    for (const u of [me.id, other]) await c.insert('chat_members', { room_id: id, user_id: u, member_role: 'MEMBER', joined_at: now(), last_read_id: 0 });
    return { id };
  });
  res.json(out);
}));

router.post('/chat/groups', h(async (req, res) => {
  const me = req.user;
  if (!CREATORS.includes(me.role_code)) throw forbidden('Only MD, AMD and project managers can create groups.');
  const name = str(req.body.name, 150);
  if (!name) throw bad('Group name is required.');
  const out = await db.tx(async (c) => {
    const people = (await activeUsers(c, req.body.member_ids)).filter((u) => u.id !== me.id);
    if (!people.length) throw bad('Add at least one member.');
    const id = await c.insert('chat_rooms', { kind: 'GROUP', name, created_by: me.id, created_at: now() });
    await c.insert('chat_members', { room_id: id, user_id: me.id, member_role: 'ADMIN', joined_at: now(), last_read_id: 0 });
    for (const u of people) await c.insert('chat_members', { room_id: id, user_id: u.id, member_role: 'MEMBER', joined_at: now(), last_read_id: 0 });
    await U.log(c, me, 'chat', id, 'Group created', `${name} (${people.length + 1} members)`);
    await U.notify(c, me, people.map((u) => u.id), `${me.name} added you to the group "${name}"`, `/chat?room=${id}`);
    return { id };
  });
  res.json(out);
}));

router.get('/chat/rooms/:id', h(async (req, res) => {
  const out = await db.read(async (c) => {
    const m = await member(c, int(req.params.id), req.user.id);
    const members = await c.query(`SELECT u.id, u.name, u.designation, u.role_code, m.member_role FROM chat_members m JOIN users u ON u.id = m.user_id
                                     WHERE m.room_id = :r ORDER BY CASE m.member_role WHEN 'ADMIN' THEN 0 ELSE 1 END, u.name`, { r: m.id });
    return { ...m, members, can_manage: canManageGroup(req.user, m) };
  });
  res.json(out);
}));

router.put('/chat/rooms/:id', h(async (req, res) => {
  const me = req.user;
  await db.tx(async (c) => {
    const m = await member(c, int(req.params.id), me.id);
    if (!canManageGroup(me, m)) throw forbidden(m.kind === 'PROJECT' ? 'Project groups follow the project team automatically.' : 'Only the group admin can change the group.');
    const name = str(req.body.name, 150);
    if (name && name !== m.name) await c.exec('UPDATE chat_rooms SET name = :n WHERE id = :id', { n: name, id: m.id });
    const top = Number((await c.one('SELECT COALESCE(MAX(id), 0) AS t FROM chat_messages WHERE room_id = :r', { r: m.id })).t);
    const added = [];
    for (const u of await activeUsers(c, req.body.add_ids)) {
      if (await c.one('SELECT user_id FROM chat_members WHERE room_id = :r AND user_id = :u', { r: m.id, u: u.id })) continue;
      await c.insert('chat_members', { room_id: m.id, user_id: u.id, member_role: 'MEMBER', joined_at: now(), last_read_id: top });
      added.push(u);
    }
    for (const uid of (req.body.remove_ids || []).map(int).filter((x) => x && x !== me.id)) await c.exec('DELETE FROM chat_members WHERE room_id = :r AND user_id = :u', { r: m.id, u: uid });
    if (added.length) await U.notify(c, me, added.map((u) => u.id), `${me.name} added you to the group "${name || m.name}"`, `/chat?room=${m.id}`);
    await U.log(c, me, 'chat', m.id, 'Group updated', `${name || m.name}: +${added.length} -${(req.body.remove_ids || []).length}`);
  });
  res.json({ ok: true });
}));

router.post('/chat/rooms/:id/leave', h(async (req, res) => {
  await db.tx(async (c) => {
    const m = await member(c, int(req.params.id), req.user.id);
    if (m.kind !== 'GROUP') throw bad(m.kind === 'PROJECT' ? 'Project groups follow the project team.' : 'You cannot leave a direct chat.');
    await c.exec('DELETE FROM chat_members WHERE room_id = :r AND user_id = :u', { r: m.id, u: req.user.id });
    if (m.member_role === 'ADMIN') {                     // hand the group to the longest-standing member
      const next = await c.one('SELECT user_id FROM chat_members WHERE room_id = :r ORDER BY joined_at FETCH FIRST 1 ROWS ONLY', { r: m.id });
      if (next) await c.exec("UPDATE chat_members SET member_role = 'ADMIN' WHERE room_id = :r AND user_id = :u", { r: m.id, u: next.user_id });
    }
  });
  res.json({ ok: true });
}));

/* ------------------------------------------------------------ messages */
const MSG = `SELECT x.id, x.room_id, x.user_id, x.body, x.created_at, x.edited_at, x.is_deleted, u.name AS user_name
               FROM chat_messages x LEFT JOIN users u ON u.id = x.user_id`;
const clean = (r) => ({ ...r, body: r.is_deleted ? '' : r.body, is_deleted: Number(r.is_deleted) === 1 });

router.get('/chat/rooms/:id/messages', h(async (req, res) => {
  const me = req.user.id; const rid = int(req.params.id);
  const before = int(req.query.before); const after = int(req.query.after);
  const out = await db.tx(async (c) => {
    await member(c, rid, me);
    let rows;
    if (after) rows = await c.query(`${MSG} WHERE x.room_id = :r AND x.id > :a ORDER BY x.id FETCH FIRST 200 ROWS ONLY`, { r: rid, a: after });
    else rows = (await c.query(`${MSG} WHERE x.room_id = :r ${before ? 'AND x.id < :b' : ''} ORDER BY x.id DESC FETCH FIRST 50 ROWS ONLY`,
      before ? { r: rid, b: before } : { r: rid })).reverse();
    const top = rows.length ? rows[rows.length - 1].id : 0;
    if (top) await c.exec('UPDATE chat_members SET last_read_id = :t WHERE room_id = :r AND user_id = :u AND last_read_id < :t', { t: top, r: rid, u: me });
    return { messages: rows.map(clean), more: !after && rows.length === 50 };
  });
  res.json(out);
}));

router.post('/chat/rooms/:id/messages', h(async (req, res) => {
  const me = req.user; const rid = int(req.params.id);
  const body = String(req.body.body || '').replace(/\r\n/g, '\n').trim().slice(0, 4000);
  if (!body) throw bad('Type a message.');
  const out = await db.tx(async (c) => {
    await member(c, rid, me.id);
    const t = now();
    const id = await c.insert('chat_messages', { room_id: rid, user_id: me.id, body, created_at: t, is_deleted: 0 });
    await c.exec('UPDATE chat_rooms SET last_msg_at = :t WHERE id = :r', { t, r: rid });
    await c.exec('UPDATE chat_members SET last_read_id = :i WHERE room_id = :r AND user_id = :u', { i: id, r: rid, u: me.id });
    return clean(await c.one(`${MSG} WHERE x.id = :id`, { id }));
  });
  res.json(out);
}));

router.delete('/chat/messages/:id', h(async (req, res) => {
  await db.tx(async (c) => {
    const x = await c.one('SELECT id, user_id FROM chat_messages WHERE id = :id', { id: int(req.params.id) });
    if (!x) throw notFound();
    if (x.user_id !== req.user.id) throw forbidden('You can delete only your own messages.');
    await c.exec('UPDATE chat_messages SET is_deleted = 1, edited_at = :t WHERE id = :id', { t: now(), id: x.id });
  });
  res.json({ ok: true });
}));

/* unread total for the top bar + which rooms changed since the last poll */
router.get('/chat/unread', h(async (req, res) => {
  await syncAll();
  const me = req.user.id;
  const r = await db.read((c) => c.one(`SELECT COUNT(*) AS n FROM chat_messages x JOIN chat_members m ON m.room_id = x.room_id AND m.user_id = :me
                                         WHERE x.id > m.last_read_id AND (x.user_id IS NULL OR x.user_id <> :me) AND x.is_deleted = 0`, { me }));
  res.json({ unread: Number(r.n) });
}));

router.get('/chat/search', h(async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (q.length < 2) return res.json([]);
  const rows = await db.read((c) => c.query(`${MSG} JOIN chat_members m ON m.room_id = x.room_id AND m.user_id = :me
      WHERE x.is_deleted = 0 AND LOWER(x.body) LIKE :q ORDER BY x.id DESC FETCH FIRST 50 ROWS ONLY`, { me: req.user.id, q: `%${q.replace(/[%_]/g, '')}%` }));
  return res.json(rows.map(clean));
}));

module.exports = { router, syncAll, syncProject };
