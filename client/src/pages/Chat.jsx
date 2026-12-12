/* Chat: rooms on the left, messages on the right. Polls every 3 s while open. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../components/Layout';
import { Icon, Avatar, Empty, Field, useApi, useToast } from '../components/ui';

const CREATORS = ['MD', 'AMD', 'PM'];
const time = (v) => { const d = new Date(v); const t = new Date(); return d.toDateString() === t.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short' }); };
const dayOf = (v) => new Date(v).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function PeoplePicker({ people, value, onChange, single }) {
  const [q, setQ] = useState('');
  const list = (people || []).filter((p) => p.name.toLowerCase().includes(q.toLowerCase())).slice(0, 60);
  return <div className="pick"><input type="text" placeholder="Search people…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
    <div className="pick-list">{list.map((p) => {
      const on = single ? value === p.id : value.includes(p.id);
      return <button type="button" key={p.id} className={on ? 'on' : ''} onClick={() => onChange(single ? p.id : on ? value.filter((x) => x !== p.id) : [...value, p.id])}>
        <Avatar name={p.name} sm /> <span><b>{p.name}</b><small className="muted">{p.designation || p.role_code}</small></span>{on && <Icon n="check" sm />}</button>;
    })}</div></div>;
}

export default function Chat() {
  const { user } = useAuth();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const roomId = Number(sp.get('room')) || null;
  const [rooms, setRooms] = useState(null);
  const [info, setInfo] = useState(null);
  const [msgs, setMsgs] = useState([]);
  const [more, setMore] = useState(false);
  const [text, setText] = useState('');
  const [modal, setModal] = useState(null);           // 'dm' | 'group' | 'members'
  const [filter, setFilter] = useState('');
  const { data: people } = useApi('/people');
  const others = useMemo(() => (people || []).filter((p) => p.id !== user.id), [people, user.id]);
  const bottom = useRef(null); const lastId = useRef(0);

  const loadRooms = useCallback(() => api.get('/chat/rooms').then(setRooms).catch(() => {}), []);
  useEffect(() => { loadRooms(); const t = setInterval(loadRooms, 8000); return () => clearInterval(t); }, [loadRooms]);
  useEffect(() => {
    setMsgs([]); setInfo(null); lastId.current = 0;
    if (!roomId) return undefined;
    let live = true;
    api.get(`/chat/rooms/${roomId}`).then((r) => live && setInfo(r)).catch((x) => { toast(x.message, 'danger'); setSp({}); });
    api.get(`/chat/rooms/${roomId}/messages`).then((r) => { if (!live) return; setMsgs(r.messages); setMore(r.more); lastId.current = r.messages.length ? r.messages[r.messages.length - 1].id : 0; loadRooms(); });
    const t = setInterval(() => {
      api.get(`/chat/rooms/${roomId}/messages?after=${lastId.current}`).then((r) => {
        if (!live || !r.messages.length) return;
        setMsgs((m) => [...m, ...r.messages.filter((x) => !m.some((y) => y.id === x.id))]);
        lastId.current = r.messages[r.messages.length - 1].id;
      }).catch(() => {});
    }, 3000);
    return () => { live = false; clearInterval(t); };
  }, [roomId]); // eslint-disable-line
  useEffect(() => { if (bottom.current) bottom.current.scrollIntoView({ block: 'end' }); }, [msgs.length]);

  const send = async (e) => {
    e && e.preventDefault();
    const body = text.trim(); if (!body) return;
    setText('');
    try { const m = await api.post(`/chat/rooms/${roomId}/messages`, { body }); setMsgs((x) => [...x, m]); lastId.current = m.id; loadRooms(); }
    catch (x) { toast(x.message, 'danger'); setText(body); }
  };
  const older = async () => {
    const r = await api.get(`/chat/rooms/${roomId}/messages?before=${msgs[0].id}`);
    setMsgs((m) => [...r.messages, ...m]); setMore(r.more);
  };
  const del = async (m) => { try { await api.del(`/chat/messages/${m.id}`); setMsgs((x) => x.map((y) => (y.id === m.id ? { ...y, is_deleted: true, body: '' } : y))); } catch (x) { toast(x.message, 'danger'); } };
  const open = (id) => setSp({ room: String(id) });

  const shown = (rooms || []).filter((r) => r.title.toLowerCase().includes(filter.toLowerCase()));
  return <div className={`chat ${roomId ? 'has-room' : ''}`}>
    <aside className="chat-rooms card">
      <div className="chat-head"><h2><Icon n="chat" /> Chat</h2>
        <div className="actions"><button type="button" className="btn ghost sm" onClick={() => setModal('dm')} title="New chat"><Icon n="plus" sm /> Chat</button>
          {CREATORS.includes(user.role) && <button type="button" className="btn ghost sm" onClick={() => setModal('group')} title="New group"><Icon n="users" sm /> Group</button>}</div></div>
      <div className="chat-filter"><input type="text" placeholder="Search chats…" value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
      <div className="room-list">{rooms === null ? <div className="muted small" style={{ padding: 16 }}>Loading…</div> : shown.length ? shown.map((r) =>
        <button type="button" key={r.id} className={`room ${r.id === roomId ? 'on' : ''}`} onClick={() => open(r.id)}>
          <span className={`room-ico k-${r.kind}`}>{r.kind === 'DM' ? <Avatar name={r.title} sm /> : <Icon n={r.kind === 'PROJECT' ? 'briefcase' : 'users'} sm />}</span>
          <span className="room-tx"><b>{r.title}</b><small className="muted">{r.last ? `${r.kind !== 'DM' && r.last.by ? `${r.last.by.split(' ')[0]}: ` : ''}${r.last.text}` : r.subtitle}</small></span>
          <span className="room-meta">{r.last && <small className="muted">{time(r.last.at)}</small>}{r.unread > 0 && <span className="unread">{r.unread}</span>}</span>
        </button>) : <div style={{ padding: 16 }}><Empty icon="chat">No chats yet. Start one with a colleague.</Empty></div>}</div>
    </aside>

    <section className="chat-main card">{!roomId ? <div className="chat-empty"><Empty icon="chat">Pick a chat on the left, or start a new one.<br />Project groups appear automatically for the projects you work on.</Empty></div> : <>
      <div className="chat-head">
        <button type="button" className="btn ghost sm back" onClick={() => setSp({})}>←</button>
        <div className="chat-title"><b>{info ? (info.kind === 'DM' ? (info.members.find((m) => m.id !== user.id) || {}).name : info.name) : '…'}</b>
          <small className="muted">{info ? (info.kind === 'DM' ? (info.members.find((m) => m.id !== user.id) || {}).designation || '' : `${info.kind === 'PROJECT' ? 'Project group · ' : ''}${info.members.length} members`) : ''}</small></div>
        {info && info.kind !== 'DM' && <button type="button" className="btn ghost sm" onClick={() => setModal('members')}><Icon n="users" sm /> Members</button>}
      </div>
      <div className="msgs">
        {more && <div className="older"><button type="button" className="btn ghost sm" onClick={older}>Load older messages</button></div>}
        {msgs.map((m, i) => {
          const mine = m.user_id === user.id; const prev = msgs[i - 1];
          const newDay = !prev || dayOf(prev.created_at) !== dayOf(m.created_at);
          const showName = !mine && info && info.kind !== 'DM' && (!prev || prev.user_id !== m.user_id || newDay);
          return <div key={m.id}>
            {newDay && <div className="day-sep"><span>{dayOf(m.created_at)}</span></div>}
            <div className={`msg ${mine ? 'mine' : ''}`}><div className="bubble">
              {showName && <div className="who">{m.user_name || 'Former colleague'}</div>}
              {m.is_deleted ? <i className="muted">Message deleted</i> : <div className="txt">{m.body}</div>}
              <div className="when">{time(m.created_at)}{mine && !m.is_deleted && <button type="button" className="del" title="Delete" onClick={() => del(m)}><Icon n="trash" sm /></button>}</div>
            </div></div></div>;
        })}
        {!msgs.length && <div className="muted small" style={{ textAlign: 'center', marginTop: 30 }}>No messages yet. Say hello!</div>}
        <div ref={bottom} />
      </div>
      <form className="composer" onSubmit={send}>
        <textarea rows={1} maxLength={4000} placeholder="Type a message - Enter to send, Shift+Enter for a new line" value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <button className="btn primary" disabled={!text.trim()}><Icon n="send" sm /></button>
      </form></>}
    </section>

    {modal && <NewChatModal kind={modal} info={info} people={others} user={user} onClose={() => setModal(null)}
      onDone={(id) => { setModal(null); loadRooms(); if (id) open(id); else if (roomId) api.get(`/chat/rooms/${roomId}`).then(setInfo); }} />}
  </div>;
}

function NewChatModal({ kind, info, people, user, onClose, onDone }) {
  const toast = useToast();
  const [one, setOne] = useState(null);
  const [many, setMany] = useState([]);
  const [name, setName] = useState('');
  const go = async () => {
    try {
      if (kind === 'dm') onDone((await api.post('/chat/dm', { user_id: one })).id);
      else if (kind === 'group') onDone((await api.post('/chat/groups', { name, member_ids: many })).id);
      else { await api.put(`/chat/rooms/${info.id}`, { name: info.name, add_ids: many }); toast('Members added.'); onDone(); }
    } catch (x) { toast(x.message, 'danger'); }
  };
  const remove = async (m) => { try { await api.put(`/chat/rooms/${info.id}`, { name: info.name, remove_ids: [m.id] }); onDone(); } catch (x) { toast(x.message, 'danger'); } };
  const leave = async () => { try { await api.post(`/chat/rooms/${info.id}/leave`); onDone(); window.location.href = '/chat'; } catch (x) { toast(x.message, 'danger'); } };
  const inRoom = info ? new Set(info.members.map((m) => m.id)) : new Set();
  return <div className="modal open" onClick={(e) => e.target === e.currentTarget && onClose()}><div className="modal-card">
    <div className="card-h"><h3>{kind === 'dm' ? 'New chat' : kind === 'group' ? 'New group' : info.name}</h3><button type="button" className="iconbtn" onClick={onClose}><Icon n="x" sm /></button></div>
    <div className="card-b form">
      {kind === 'dm' && <PeoplePicker people={people} value={one} onChange={setOne} single />}
      {kind === 'group' && <><Field label="Group name" req><input type="text" maxLength={150} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. APEX team updates" /></Field>
        <Field label={`Members (${many.length})`}><PeoplePicker people={people} value={many} onChange={setMany} /></Field></>}
      {kind === 'members' && <>
        {info.kind === 'PROJECT' && <div className="note"><Icon n="info" sm /> Project groups follow the project automatically: PM, delivery team and everyone with a task.</div>}
        <ul className="member-list">{info.members.map((m) => <li key={m.id}><Avatar name={m.name} sm /> <span><b>{m.name}</b> <small className="muted">{m.designation || m.role_code}{m.member_role === 'ADMIN' ? ' · admin' : ''}</small></span>
          {info.can_manage && m.id !== user.id && <button type="button" className="btn ghost sm" onClick={() => remove(m)}>Remove</button>}</li>)}</ul>
        {info.can_manage && <Field label="Add people"><PeoplePicker people={people.filter((p) => !inRoom.has(p.id))} value={many} onChange={setMany} /></Field>}
      </>}
    </div>
    <div className="card-b modal-foot">
      {kind === 'members' && info.kind === 'GROUP' && <button type="button" className="btn ghost danger" onClick={leave}>Leave group</button>}
      <span style={{ flex: 1 }} />
      <button type="button" className="btn ghost" onClick={onClose}>Close</button>
      {kind !== 'members' && <button type="button" className="btn primary" disabled={kind === 'dm' ? !one : !name.trim() || !many.length} onClick={go}>{kind === 'dm' ? 'Start chat' : 'Create group'}</button>}
      {kind === 'members' && info.can_manage && <button type="button" className="btn primary" disabled={!many.length} onClick={go}>Add {many.length || ''}</button>}
    </div>
  </div></div>;
}
