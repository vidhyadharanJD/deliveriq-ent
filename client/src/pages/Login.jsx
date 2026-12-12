import { useEffect, useState } from 'react';
import { api } from '../api';
import { Icon } from '../components/ui';

const ZOHO_ERRORS = {
  notuser: 'Your Zoho account is not in DeliverIQ yet. Ask HR to add you with your company email.',
  inactive: 'Your DeliverIQ account is inactive. Contact HR.',
  domain: 'Please use your ProwessIQ Zoho account (@prowessiq.com).',
  unverified: 'Your Zoho email address is not verified yet.',
  mismatch: 'This DeliverIQ account is linked to a different Zoho account. Contact HR.',
  denied: 'Zoho sign-in was cancelled.',
  expired: 'The Zoho sign-in took too long or was opened in another tab. Please try again.',
  off: 'Zoho sign-in is not available right now. Use your email and password.',
  zoho: 'Zoho sign-in failed. Please try again, or use your email and password.',
  face_notuser: 'Your face was recognised, but you are not in DeliverIQ. Ask HR to add you.',
  face_inactive: 'Your DeliverIQ account is inactive. Contact HR.',
  face_expired: 'The face sign-in took too long. Please try again.',
  face_browser: 'Please start face sign-in from this DeliverIQ page, in the same browser.',
  face_used: 'That face sign-in was already used. Please try again.',
  face_off: 'Face sign-in is not available right now. Use Zoho or your password.',
  face_bad: 'Face sign-in failed. Please try again, or use Zoho or your password.',
};

export default function Login({ onLogin }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [zoho, setZoho] = useState(false);
  const [face, setFace] = useState(false);
  useEffect(() => {
    api.get('/auth/options').then((o) => { setZoho(Boolean(o.zoho)); setFace(Boolean(o.face)); }).catch(() => {});
    const z = new URLSearchParams(window.location.search).get('zerr');
    if (z) { setErr(ZOHO_ERRORS[z] || (z.startsWith('face_') ? ZOHO_ERRORS.face_bad : ZOHO_ERRORS.zoho)); window.history.replaceState(null, '', window.location.pathname); }
  }, []);
  const submit = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { const r = await api.post('/auth/login', { email, password }); onLogin(r.user); } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return <div className="login-wrap">
    <section className="login-art">
      <span className="pill"><Icon n="shield" sm /> ProwessIQ Information Systems Pvt Ltd · Internal</span>
      <div>
        <h1>Every project. Every stage.<br /><em>One clear view.</em></h1>
        <p style={{ marginTop: 14 }}>DeliverIQ tracks work from the MD&apos;s desk to production — development, code review, testing, UAT and go-live — with full accountability at every hand-off.</p>
        <div className="feat">
          <div><Icon n="flow" /> Configurable delivery stages per client, project or manager</div>
          <div><Icon n="users" /> Team queues with single-owner pick-up</div>
          <div><Icon n="shield" /> Built on Oracle Database 23ai</div>
          <div><Icon n="activity" /> Complete audit trail of every assignment</div>
        </div>
      </div>
      <small style={{ color: '#8fa6c4', position: 'relative', zIndex: 1 }}>DeliverIQ Enterprise · Project Delivery Tracker</small>
    </section>
    <section className="login-form">
      <form className="login-box" onSubmit={submit}>
        <img src="/logo.png" alt="ProwessIQ" />
        <h2>Sign in to DeliverIQ</h2>
        <div className="sub">Use your company email address.</div>
        {err && <div className="flash danger"><Icon n="alert" sm /><div>{err}</div></div>}
        {(zoho || face) && <>
          {zoho && <a className="btn zoho-btn lg block" href="/api/auth/zoho/start"><Icon n="shield" sm /> Sign in with Zoho</a>}
          {face && <a className="btn zoho-btn lg block" href="/api/auth/face/start"><Icon n="user" sm /> Sign in with face</a>}
          <div className="or-line"><span>or use your DeliverIQ password</span></div>
        </>}
        <div className="field"><label>Email address</label><input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@prowessiq.com" /></div>
        <div className="field"><label>Password</label><div className="pw-wrap">
          <input type={show ? 'text' : 'password'} required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
          <button type="button" onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button></div></div>
        <button className="btn primary lg block" disabled={busy} style={{ marginTop: 8 }}>{busy ? 'Signing in…' : 'Sign in'} <Icon n="arrow" sm /></button>
        <p className="muted" style={{ marginTop: 22, fontSize: 12.5 }}>Forgot your password? Contact HR or your administrator to reset it.</p>
      </form>
    </section>
  </div>;
}
