import { useEffect } from 'react';
import { api } from '../api';

/* AttendIQ sends the browser here after recognising the face: /face-callback#t=<one-time pass>.
   The pass is in the # part, so it never reaches a server log. We hand it to the API once, then leave this page. */
export default function FaceCallback() {
  useEffect(() => {
    const t = new URLSearchParams(window.location.hash.slice(1)).get('t');
    window.history.replaceState(null, '', '/face-callback');
    if (!t) { window.location.replace('/?zerr=face_bad'); return; }
    api.post('/auth/face/complete', { token: t })
      .then(() => window.location.replace('/'))
      .catch((x) => window.location.replace(`/?zerr=face_${encodeURIComponent(String(x.message || 'bad').split(' ')[0])}`));
  }, []);
  return <div className="empty" style={{ marginTop: '20vh' }}><div className="spinner" />Signing you in…</div>;
}
