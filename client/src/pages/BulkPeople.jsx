import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon, Role, useToast } from '../components/ui';

/* Bulk user upload: download template -> fill -> drag & drop -> preview every row -> create. MD / AMD / HR. */
async function send(path, file) {
  const r = await fetch(`/api/users/bulk/${path}`, { method: 'POST', body: file, credentials: 'same-origin',
    headers: { 'X-DIQ': '1', 'Content-Type': 'application/octet-stream' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Upload failed (${r.status})`);
  return j;
}
const STATUS = { ok: ['Ready', 'b-green'], exists: ['Already in DeliverIQ - skipped', 'b-gray'], error: ['Fix needed', 'b-red'] };

function downloadResult(created) {
  const esc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const lines = [['Name', 'Email', 'Role', 'Temporary password'].map(esc).join(',')]
    .concat(created.map((c) => [c.name, c.email, c.role, c.temp_password || '(password from the Excel)'].map(esc).join(',')));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv' }));
  a.download = 'DeliverIQ-new-users.csv'; a.click(); URL.revokeObjectURL(a.href);
}

export default function BulkPeople() {
  const toast = useToast();
  const input = useRef(null);
  const [file, setFile] = useState(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pv, setPv] = useState(null);
  const [done, setDone] = useState(null);
  const [only, setOnly] = useState('all');

  const pick = async (f) => {
    if (!f) return;
    if (!/\.xlsx$/i.test(f.name)) { toast('Please choose the .xlsx file (use the sample template).', 'danger'); return; }
    setFile(f); setDone(null); setPv(null); setBusy(true);
    try { setPv(await send('preview', f)); } catch (x) { toast(x.message, 'danger'); setFile(null); } finally { setBusy(false); }
  };
  const create = async () => {
    setBusy(true);
    try { const r = await send('import', file); setDone(r); setPv(null); toast(`${r.summary.created} users created.`, 'success'); }
    catch (x) { toast(x.message, 'danger'); } finally { setBusy(false); }
  };
  const reset = () => { setFile(null); setPv(null); setDone(null); if (input.current) input.current.value = ''; };
  const rows = pv ? pv.rows.filter((r) => only === 'all' || r.status === only) : [];
  const temps = done ? done.created.filter((c) => c.temp_password).length : 0;

  return <>
    <div className="crumbs"><Link to="/people">People</Link> / Bulk upload</div>
    <div className="page-head"><div><h1>Bulk upload people</h1><div className="sub">Create many users at once from an Excel file. Nothing is saved until you click Create.</div></div>
      <div className="actions"><a className="btn ghost" href="/api/users/bulk/template"><Icon n="download" sm /> Download sample Excel</a></div></div>

    {!pv && !done && <div className="grid g-main">
      <div className="card"><div className="card-b">
        <label className={`dropzone ${drag ? 'drag' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files[0]); }}>
          <input ref={input} type="file" accept=".xlsx" onChange={(e) => pick(e.target.files[0])} />
          <span className="dz-ico"><Icon n={busy ? 'clock' : 'upload'} /></span>
          <b>{busy ? 'Checking every row…' : 'Drag & drop the filled Excel here'}</b>
          <span className="muted">or click to choose a file · .xlsx · up to 1,000 people</span>
        </label>
      </div></div>
      <div className="card"><div className="card-h"><h3>How it works</h3></div><div className="card-b">
        <ol className="steps-list">
          <li><b>Download the sample Excel</b> and fill one row per person on the <i>Users</i> sheet (see the <i>Example</i> sheet).</li>
          <li>Role comes from a dropdown. The reporting manager can be an existing user <b>or</b> someone in the same file.</li>
          <li>Password is optional - leave it blank to get a temporary one. Everyone can also sign in with Zoho.</li>
          <li>Drop the file here, check the preview, then click <b>Create</b>.</li>
        </ol>
        <div className="note o"><Icon n="key" sm /> The file contains passwords - delete it after the upload. DeliverIQ does not store the file.</div>
      </div></div>
    </div>}

    {pv && <div className="card">
      <div className="card-h"><h3><Icon n="sheet" sm /> {file && file.name}</h3>
        <div className="seg-mini">
          {[['all', `All ${pv.summary.total}`], ['ok', `Ready ${pv.summary.ok}`], ['exists', `Skipped ${pv.summary.exists}`], ['error', `Fix needed ${pv.summary.error}`]].map(([k, t]) =>
            <button key={k} type="button" className={`btn sm ${only === k ? 'navy' : 'ghost'}`} onClick={() => setOnly(k)}>{t}</button>)}
        </div></div>
      <div className="card-b" style={{ padding: 0 }}>
        <table className="t"><thead><tr><th>Row</th><th>Name</th><th>Email</th><th>Role</th><th>Reporting manager</th><th>Password</th><th>Status</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.row}>
            <td className="muted">{r.row}</td><td><b>{r.name}</b>{r.designation && <div className="muted small">{r.designation}</div>}</td>
            <td>{r.email}</td><td>{r.role && <Role r={r.role} />}</td><td className="small">{r.manager || '—'}</td>
            <td className="small">{r.has_password ? 'From Excel' : 'Temporary'}</td>
            <td><span className={`badge ${STATUS[r.status][1]}`}>{STATUS[r.status][0]}</span>
              {r.errors.length > 0 && <div className="err-list">{r.errors.map((e) => <div key={e}>• {e}</div>)}</div>}</td>
          </tr>)}</tbody></table>
      </div>
      <div className="card-b bulk-foot">
        <div>{pv.summary.error > 0 && <span className="muted">Rows that need a fix are not created. Correct them in Excel and upload again - existing users are skipped automatically.</span>}</div>
        <div className="actions"><button type="button" className="btn ghost" onClick={reset} disabled={busy}>Choose another file</button>
          <button type="button" className="btn primary" disabled={busy || !pv.summary.ok} onClick={create}>
            <Icon n="check" sm /> {busy ? 'Creating…' : `Create ${pv.summary.ok} user${pv.summary.ok === 1 ? '' : 's'}`}</button></div>
      </div>
    </div>}

    {done && <div className="card"><div className="card-b">
      <div className="flash success"><Icon n="check" sm /><div><b>{done.summary.created} users created.</b> Skipped (already in DeliverIQ): {done.summary.exists}. Not created (fix needed): {done.summary.error}.</div></div>
      {temps > 0 && <div className="note o"><Icon n="key" sm /> {temps} {temps === 1 ? 'person has' : 'people have'} a temporary password. <b>Download the list now</b> - it is shown only once. They must change it at their first password login (not needed with Zoho).</div>}
      <div className="actions" style={{ marginTop: 14 }}>
        {temps > 0 && <button type="button" className="btn primary" onClick={() => downloadResult(done.created)}><Icon n="download" sm /> Download new users and passwords</button>}
        <Link className="btn ghost" to="/people">Go to People</Link>
        <button type="button" className="btn ghost" onClick={reset}>Upload another file</button></div>
    </div></div>}
  </>;
}
