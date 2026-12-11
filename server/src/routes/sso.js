/* Single sign-on hand-off to AttendIQ (separate face attendance app, repo vidhyadharanJD/attendiq).
   AttendIQ depends on this exact token format and on the ATTENDIQ_EMPLOYEES_V view - do not rename or change. */
const crypto = require('crypto');
const express = require('express');
const config = require('../config');
const { h, HttpError } = require('../util');

const router = express.Router();
const AIQ_ROLE = { MD: 'MD', AMD: 'AMD', HR: 'HR', PM: 'PM', EMP: 'EMPLOYEE' };

/* One-time signed pass (60 s). AttendIQ verifies it with the shared secret. sub = users.id = EMP_ID in the view. */
function attendiqToken(user, secretHex) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { sub: user.id, email: user.email, name: user.name, role: AIQ_ROLE[user.role_code] || user.role_code,
    iat: now, exp: now + 60, nonce: crypto.randomBytes(12).toString('hex') };
  const body = 'aiq1.' + Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', Buffer.from(secretHex, 'hex')).update(body).digest('base64url');
  return body + '.' + sig;
}

router.post('/sso/attendiq', h(async (req, res) => {
  const cfg = config.attendiq();
  if (!cfg) throw new HttpError(404, 'Attendance is not set up on this server.');
  // token after '#' so it never reaches a server log
  res.json({ url: `${cfg.url}/sso#t=${attendiqToken(req.user, cfg.secret)}` });
}));

module.exports = router;
