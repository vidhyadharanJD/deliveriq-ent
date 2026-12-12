# Prompt for the AttendIQ chat (copy everything below the line)

---

DeliverIQ (repo vidhyadharanJD/deliveriq-ent, http://140.245.203.251:8085) now has a **"Sign in with face"** button on its
login page. The face part must be done by AttendIQ, because AttendIQ has the face engine, the enrolled faces and the
liveness check. Please add a public **face login** to AttendIQ, exactly as below. Change NOTHING else. Show me the diff
before pushing, and add tests.

## What DeliverIQ already does (deployed, do not change it)
1. The button opens `GET {DeliverIQ}/api/auth/face/start`. DeliverIQ stores a random `state` in a 5-minute cookie in that
   browser and redirects the browser to:
   `{ATTENDIQ_URL}/face-login?state=<state>`   (state = 32 base64url characters: A-Z a-z 0-9 _ -)
2. After AttendIQ recognises the person it must send the browser to:
   `{DELIVERIQ_URL}/face-callback#t=<pass>`   (the pass goes after `#`, so it never reaches a server log)
3. DeliverIQ checks the pass, checks the state against its cookie (same browser, used once), finds the user by `sub`
   (= DeliverIQ USERS.ID = EMP_ID in ATTENDIQ_EMPLOYEES_V), checks the user is active and `email` matches, and signs them in.

## The pass AttendIQ must build (Node crypto, no new packages)
Same shared secret as today (`ATTENDIQ_SSO_SECRET`), but a DIFFERENT prefix and an audience, so the Attendance pass
(`aiq1`) and this pass can never be swapped:
```js
const sec = Math.floor(Date.now() / 1000);
const payload = { aud: 'deliveriq', sub: emp.id, email: emp.email, state,            // state = exactly what DeliverIQ sent
                  iat: sec, exp: sec + 60, nonce: crypto.randomBytes(12).toString('hex') };
const body  = 'diqf1.' + Buffer.from(JSON.stringify(payload)).toString('base64url');
const sig   = crypto.createHmac('sha256', Buffer.from(config.ssoSecret, 'hex')).update(body).digest('base64url');
const pass  = body + '.' + sig;
redirect = config.deliveriqUrl.replace(/\/+$/, '') + '/face-callback#t=' + pass;
```

## What to add in AttendIQ
- **Client page `/face-login`** (public, outside the signed-in layout, like `/kiosk` and `/sso`): reads `state` from the
  address. If `state` is missing or not 20-64 base64url characters, show "Please start face sign-in from DeliverIQ" with a
  link back to DELIVERIQ_URL. Otherwise show the existing `Camera` component with `path="/face-login/start"` and
  `body={{ state }}`, title "Sign in to DeliverIQ with your face". On result `LOGIN` -> `window.location.replace(result.redirect)`.
  On any other result: show the message, a "Try again" button and a "Back to DeliverIQ" link. Uses the theme CSS variables.
- **`POST /face-login/start`** (public; same `limit(req)` rate limit as the other scans):
  - 404 if `ATTENDIQ_SSO_SECRET` or `DELIVERIQ_URL` is not set; 400 if `state` is not 20-64 base64url characters;
    400 "No faces are saved yet" if the gallery is empty.
  - `S.create('login', set, { uid: null, state, ip: req.ip })` - the SAME guided steps and liveness as the phone scan:
    look straight, then a random head turn (a photo cannot turn). In `session.js` treat `'login'` exactly like `'self'`
    (LIFE 30 s, the "turned the other way" rule at line ~83). Do not loosen any limit.
- **`POST /face/:id/frame`**: for a session with `mode === 'login'` there is no signed-in user - allow it without
  `req.user` (the session id is 128-bit random). Everything else stays as it is.
- **`finishLogin`** when the session ends:
  - `PHOTO` -> log it like the phone scan does (result PHOTO, note "face login"), return the message.
  - `OK` -> `G.find(s.got.FRONT, set.match_min, set.match_gap)`: identify among ALL enrolled faces (1:N), so it must be
    `ok` (score >= match_min AND clearly ahead of the second-best by match_gap). Then `E.get(best.id)` must be an active
    employee. If not -> result `NOMATCH`, message "Face not recognised. Use Zoho or your password, or meet HR."
  - On a match: write the audit log "Face login to DeliverIQ" (employee id, name, ip) - NOT an attendance punch - and
    return `{ done: true, result: 'LOGIN', name: emp.name, redirect }` with the pass above.
- **Tests**: the pass format (verify the HMAC with the secret, `aud` = deliveriq, exp - iat = 60, state echoed, new nonce
  every time), `/face-login/start` refusals (no secret/URL 404, bad state 400, empty gallery 400), and that a `login`
  session uses the same steps as `self`.
- **CLAUDE.md**: "DeliverIQ face sign-in depends on /face-login, the diqf1 pass and DELIVERIQ_URL - do not rename."

## Tell me back (I will paste it into the DeliverIQ chat)
1. The commit, and whether the deploy passed.
2. The exact value of `DELIVERIQ_URL` in attendiq.env (DeliverIQ's own address, e.g. http://140.245.203.251:8085).
Then DeliverIQ switches the button on (`ATTENDIQ_FACE_LOGIN=1`).
