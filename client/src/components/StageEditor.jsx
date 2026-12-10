import { Icon } from './ui';

/* Ordered list of stages: name, description, default team, document required. */
export default function StageEditor({ stages, setStages, teams }) {
  const upd = (i, k, v) => setStages(stages.map((s, j) => (j === i ? { ...s, [k]: v } : s)));
  const move = (i, d) => { const j = i + d; if (j < 0 || j >= stages.length) return; const a = [...stages]; [a[i], a[j]] = [a[j], a[i]]; setStages(a); };
  return <div>
    {stages.map((s, i) => <div className="stage-row" key={i}>
      <div className="num">{i + 1}</div>
      <div><input type="text" value={s.name || ''} placeholder="Stage name e.g. Code Review" onChange={(e) => upd(i, 'name', e.target.value)} /></div>
      <div><textarea value={s.description || ''} placeholder="What happens in this stage / exit criteria" onChange={(e) => upd(i, 'description', e.target.value)} /></div>
      <div><select value={s.default_team_id || ''} onChange={(e) => upd(i, 'default_team_id', e.target.value ? Number(e.target.value) : null)}>
        <option value="">Default team (optional)</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
      <div><label className="check"><input type="checkbox" checked={!!s.require_doc} onChange={(e) => upd(i, 'require_doc', e.target.checked ? 1 : 0)} /> Document required</label></div>
      <div className="tools">
        <button type="button" className="btn sm ghost" title="Move up" onClick={() => move(i, -1)}><Icon n="up" sm /></button>
        <button type="button" className="btn sm ghost" title="Move down" onClick={() => move(i, 1)}><Icon n="down" sm /></button>
        <button type="button" className="btn sm ghost danger" title="Remove" onClick={() => stages.length > 1 && setStages(stages.filter((_, j) => j !== i))}><Icon n="trash" sm /></button>
      </div>
    </div>)}
    <button type="button" className="btn" onClick={() => setStages([...stages, { name: '', description: '', default_team_id: null, require_doc: 0 }])}><Icon n="plus" sm /> Add stage</button>
  </div>;
}

export function Chain({ names }) {
  return <div className="chain">{names.map((n, i) => <span key={i} style={{ display: 'contents' }}><span className="s">{n}</span>{i < names.length - 1 && <span className="a">→</span>}</span>)}</div>;
}
