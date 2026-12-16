/* AI Assistant: chat that answers from DeliverIQ data you may see (local model on the server). */
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../components/Layout';
import { Icon, useApi } from '../components/ui';

const SUGGEST = {
  base: ['What should I work on today?', 'How many leave days do I have left?', 'Who is on support duty now?', 'Which of my tasks are overdue?', 'How do I apply for WFH?'],
  mgr: ['Who is free to take a new task?', 'Which tasks are waiting for my decision?', 'Status of all projects', 'Leave requests waiting for my approval'],
};
/* tiny, safe markdown: **bold**, _italic_, bullets, line breaks (text is escaped first) */
function md(text) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\s)_(.+?)_(?=\s|$)/g, '$1<i>$2</i>')
    .replace(/^\s*[-*] (.*)$/gm, '<li>$1</li>').replace(/(<li>.*<\/li>\n?)+/g, (m) => `<ul>${m.replace(/\n/g, '')}</ul>`).replace(/\n/g, '<br/>');
}

export default function Assistant() {
  const { user } = useAuth();
  const { data: st } = useApi('/assistant/status');
  const [msgs, setMsgs] = useState([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef(null);
  useEffect(() => { if (end.current) end.current.scrollIntoView({ block: 'end' }); }, [msgs]);
  const ask = async (text) => {
    const question = String(text || q).trim();
    if (!question || busy) return;
    const history = msgs.slice(-6).map((m) => ({ role: m.role, content: m.content }));
    setMsgs((x) => [...x, { role: 'user', content: question }, { role: 'assistant', content: '' }]);
    setQ(''); setBusy(true);
    try {
      const r = await fetch('/api/assistant', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-DIQ': '1' }, body: JSON.stringify({ message: question, history }) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `Request failed (${r.status})`); }
      const reader = r.body.getReader(); const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const part = dec.decode(value, { stream: true });
        setMsgs((x) => { const y = [...x]; y[y.length - 1] = { ...y[y.length - 1], content: y[y.length - 1].content + part }; return y; });
      }
    } catch (e) {
      setMsgs((x) => { const y = [...x]; y[y.length - 1] = { role: 'assistant', content: `_${e.message}_` }; return y; });
    } finally { setBusy(false); }
  };
  const sugg = [...SUGGEST.base, ...(['MD', 'AMD', 'HR', 'PM'].includes(user.role) ? SUGGEST.mgr : [])];
  return <>
    <div className="page-head"><div><h1>AI Assistant</h1><div className="sub">Ask about your tasks, leave, support duty, projects and people - answers use only the DeliverIQ data you are allowed to see. The model runs on our own server; nothing leaves it.</div></div>
      <div className="actions">{st && <span className={`badge nodot ${st.ok ? 'b-green' : 'b-amber'}`}>{st.ok ? `Model: ${st.model}` : 'Model offline - data-only answers'}</span>}
        {msgs.length > 0 && <button type="button" className="btn ghost sm" onClick={() => setMsgs([])}>New chat</button>}</div></div>
    <div className="card ai-card">
      <div className="ai-log">
        {!msgs.length && <div className="ai-empty"><Icon n="chat" /><p>Try one of these:</p><div className="ai-sugg">{sugg.map((s) => <button key={s} type="button" className="chip" onClick={() => ask(s)}>{s}</button>)}</div></div>}
        {msgs.map((m, i) => <div key={i} className={`ai-msg ${m.role}`}>
          {m.role === 'assistant' ? (m.content ? <div dangerouslySetInnerHTML={{ __html: md(m.content) }} /> : <div className="muted">Thinking…</div>) : <div>{m.content}</div>}</div>)}
        <div ref={end} />
      </div>
      <form className="ai-input" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <textarea rows={2} maxLength={1500} placeholder="Ask anything about your work… (Enter to send, Shift+Enter for a new line)" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } }} />
        <button className="btn primary" disabled={busy || !q.trim()}><Icon n="send" sm /> {busy ? 'Answering…' : 'Ask'}</button>
      </form>
    </div>
  </>;
}
