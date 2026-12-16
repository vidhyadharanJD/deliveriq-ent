/* AI Assistant: the full page (/assistant) and the floating chatbot button on every other page.
   Both share one conversation, kept for this browser session (sessionStorage). */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../components/Layout';
import { Icon, useApi } from '../components/ui';

const SUGGEST = {
  base: ['What should I work on today?', 'How many leave days do I have left?', 'Who is on support duty now?', 'Which of my tasks are overdue?', 'How do I apply for WFH?'],
  mgr: ['Who is free to take a new task?', 'Which tasks are waiting for my decision?', 'Status of all projects', 'Leave requests waiting for my approval'],
};
/* tiny, safe markdown: text is escaped first; **bold**, _italic_, bullets, line breaks */
function md(text) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\s)_(.+?)_(?=\s|$)/g, '$1<i>$2</i>')
    .replace(/^\s*(?:[-*•]|\d+[.)]) (.*)$/gm, '<li>$1</li>').replace(/(<li>.*<\/li>\n?)+/g, (m) => `<ul>${m.replace(/\n/g, '')}</ul>`).replace(/\n/g, '<br/>');
}

/* ---- shared chat store (one conversation for the page and the widget) */
const KEY = 'diq_ai';
let state = { msgs: (() => { try { return JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch (e) { return []; } })(), busy: false };
const subs = new Set();
const setState = (fn) => {
  state = { ...state, ...fn(state) };
  try { sessionStorage.setItem(KEY, JSON.stringify(state.msgs.slice(-20))); } catch (e) { /* private mode */ }
  subs.forEach((f) => f());
};
const useChat = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state);
window.addEventListener('diq:logout', () => { try { sessionStorage.removeItem(KEY); } catch (e) { /* */ } state = { msgs: [], busy: false }; });

async function ask(question) {
  const q = String(question || '').trim();
  if (!q || state.busy) return;
  const history = state.msgs.slice(-6).map((m) => ({ role: m.role, content: m.content }));
  setState((s) => ({ busy: true, msgs: [...s.msgs, { role: 'user', content: q }, { role: 'assistant', content: '' }] }));
  const append = (part) => setState((s) => { const y = [...s.msgs]; y[y.length - 1] = { ...y[y.length - 1], content: y[y.length - 1].content + part }; return { msgs: y }; });
  try {
    const r = await fetch('/api/assistant', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-DIQ': '1' }, body: JSON.stringify({ message: q, history }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `Request failed (${r.status})`); }
    const reader = r.body.getReader(); const dec = new TextDecoder();
    for (;;) { const { done, value } = await reader.read(); if (done) break; append(dec.decode(value, { stream: true })); }
  } catch (e) {
    setState((s) => { const y = [...s.msgs]; y[y.length - 1] = { role: 'assistant', content: `_${e.message}_` }; return { msgs: y }; });
  } finally { setState(() => ({ busy: false })); }
}
const clear = () => setState(() => ({ msgs: [] }));

function Conversation({ compact }) {
  const { user } = useAuth();
  const { msgs, busy } = useChat();
  const [q, setQ] = useState('');
  const end = useRef(null);
  const box = useRef(null);
  useEffect(() => { if (end.current) end.current.scrollIntoView({ block: 'end' }); }, [msgs]);
  useEffect(() => { if (box.current && compact) box.current.focus(); }, [compact]);
  const sugg = [...SUGGEST.base, ...(['MD', 'AMD', 'HR', 'PM'].includes(user.role) ? SUGGEST.mgr : [])].slice(0, compact ? 5 : 9);
  const send = () => { const t = q; setQ(''); ask(t); };
  return <>
    <div className="ai-log">
      {!msgs.length && <div className="ai-empty">{!compact && <Icon n="chat" />}<p>Ask about your tasks, leave, support duty or projects. Try:</p>
        <div className="ai-sugg">{sugg.map((s) => <button key={s} type="button" className="chip" onClick={() => ask(s)}>{s}</button>)}</div></div>}
      {msgs.map((m, i) => <div key={i} className={`ai-msg ${m.role}`}>
        {m.role === 'assistant' ? (m.content ? <div dangerouslySetInnerHTML={{ __html: md(m.content) }} /> : <div className="muted">Thinking…</div>) : <div>{m.content}</div>}</div>)}
      <div ref={end} />
    </div>
    <form className="ai-input" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <textarea ref={box} rows={compact ? 1 : 2} maxLength={1500} placeholder={compact ? 'Ask DeliverIQ…' : 'Ask anything about your work… (Enter to send, Shift+Enter for a new line)'} value={q}
        onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
      <button className="btn primary" disabled={busy || !q.trim()} title="Send"><Icon n="send" sm />{compact ? '' : busy ? ' Answering…' : ' Ask'}</button>
    </form>
  </>;
}
function ModelBadge({ st }) {
  if (!st) return null;
  return <span className={`badge nodot ${st.ok ? 'b-green' : 'b-amber'}`} title={st.ok ? 'Runs on our own server' : ''}>{st.ok ? `Model: ${st.model}` : 'Model offline - data-only answers'}</span>;
}

/* ---- full page */
export default function Assistant() {
  const { data: st } = useApi('/assistant/status');
  const { msgs } = useChat();
  return <>
    <div className="page-head"><div><h1>AI Assistant</h1><div className="sub">Answers use only the DeliverIQ data you are allowed to see. The model runs on our own server; nothing leaves it. The chat button at the bottom right of every page opens the same conversation.</div></div>
      <div className="actions"><ModelBadge st={st} />{msgs.length > 0 && <button type="button" className="btn ghost sm" onClick={clear}>New chat</button>}</div></div>
    <div className="card ai-card"><Conversation /></div>
  </>;
}

/* ---- floating chatbot (every page except /assistant) */
export function AssistantWidget() {
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const { msgs, busy } = useChat();
  const { data: st } = useApi(open ? '/assistant/status' : null, [open]);
  useEffect(() => { const k = (e) => { if (e.key === 'Escape') setOpen(false); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  if (loc.pathname.startsWith('/assistant')) return null;
  return <>
    {open && <div className="ai-panel" role="dialog" aria-label="DeliverIQ Assistant">
      <div className="ai-panel-h"><b><Icon n="chat" sm /> DeliverIQ Assistant</b>
        <span className="ai-panel-tools">{msgs.length > 0 && <button type="button" className="btn ghost sm" onClick={clear}>New</button>}
          <Link className="iconbtn" to="/assistant" title="Open full page" onClick={() => setOpen(false)}><Icon n="arrow" sm /></Link>
          <button type="button" className="iconbtn" title="Close" onClick={() => setOpen(false)}><Icon n="x" sm /></button></span></div>
      {st && <div className="ai-panel-model"><ModelBadge st={st} /></div>}
      <Conversation compact />
    </div>}
    <button type="button" className={`ai-fab${busy ? ' busy' : ''}`} title="Ask DeliverIQ Assistant" aria-label="Ask DeliverIQ Assistant" onClick={() => setOpen(!open)}>
      <Icon n={open ? 'x' : 'chat'} /></button>
  </>;
}
