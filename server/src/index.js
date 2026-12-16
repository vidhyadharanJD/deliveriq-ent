/* DeliverIQ enterprise API server */
const path = require('path');
const fs = require('fs');
const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const config = require('./config');
const db = require('./db');
const A = require('./auth');
const { HttpError } = require('./util');

function createApp() {
  const app = express();
  app.set('trust proxy', 'loopback');           // behind Nginx
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
  app.use(compression());
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  const api = express.Router();
  api.use(A.loadUser, A.csrf);
  api.get('/health', (req, res) => res.json({ status: 'ok', app: 'DeliverIQ', db: db.driver }));
  api.use('/auth', require('./routes/auth').router);
  api.use(A.requireUser);
  api.use(require('./routes/bulk'));          // bulk user upload (Excel)
  api.use(require('./routes/people'));
  api.use(require('./routes/projects'));
  api.use(require('./routes/tasks').router);     // modules, tasks (simple + staged), comments, documents
  api.use(require('./routes/leave').router);
  api.use(require('./routes/checklists').router); // recurring checklists
  api.use(require('./routes/support').router);    // support roster
  api.use(require('./routes/sheets').router);     // follow-up sheets
  api.use(require('./routes/workload').router);   // workload
  api.use(require('./routes/assistant').router);  // AI assistant (local Ollama)     // leave & WFH, holidays
  api.use(require('./routes/work').router);      // divisions, timesheet, reports
  api.use(require('./routes/chat').router);      // chat: DMs, groups, project groups
  api.use(require('./routes/sso'));
  api.use((req, res) => res.status(404).json({ error: 'Unknown API endpoint.' }));
  app.use('/api', api);

  // React app (built files). Nginx can serve these directly; Node serves them too so the app works without Nginx.
  if (fs.existsSync(config.clientDist)) {
    app.use(express.static(config.clientDist, { index: false, maxAge: '7d', setHeaders: (res, p) => { if (p.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); } }));
    app.get('*', (req, res) => res.sendFile(path.join(config.clientDist, 'index.html')));
  }

  // errors -> JSON
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err instanceof HttpError ? err.status : (err.status || 500);
    if (status >= 500) console.error(new Date().toISOString(), req.method, req.originalUrl, err);
    let msg = status >= 500 ? 'Something went wrong on the server. The error has been logged.' : err.message;
    if (err.errorNum === 1) msg = 'That record already exists (duplicate value).';        // ORA-00001
    if (err.errorNum === 2292) msg = 'This record is in use and cannot be removed.';       // ORA-02292
    res.status(err.errorNum === 1 ? 400 : status).json({ error: msg, ...(err.extra || {}) });
  });
  return app;
}

if (require.main === module) {
  (async () => {
    await db.init();
    const app = createApp();
    const server = app.listen(config.port, config.host, () => console.log(`DeliverIQ API listening on ${config.host}:${config.port} (db: ${db.driver})`));
    require('./jobs').start();                 // timesheet reminders / escalations (instance 0 only)
    const stop = async () => { server.close(); await db.close(); process.exit(0); };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  })().catch((e) => { console.error('Startup failed:', e.message); process.exit(1); });
}

module.exports = { createApp };
