/* Configuration from environment (loaded from /u01/reactJS/deliveriq/deliveriq.env by pm2). */
const path = require('path');

const env = process.env;
module.exports = {
  port: Number(env.PORT || 7010),
  host: env.HOST || '127.0.0.1',            // Nginx proxies to this; not exposed directly
  jwtSecret: env.JWT_SECRET || 'dev-only-secret-change-me',
  cookieSecure: env.COOKIE_SECURE === '1',  // set 1 once HTTPS is enabled
  sessionHours: Number(env.SESSION_HOURS || 10),
  uploadDir: env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'),
  clientDist: env.CLIENT_DIST || path.join(__dirname, '..', '..', 'client', 'dist'),
  maxUploadMb: Number(env.MAX_UPLOAD_MB || 25),
  db: {
    driver: env.DB_DRIVER || 'oracle',
    user: env.DB_USER || 'deliveriq',
    password: env.DB_PASSWORD,
    connectString: env.DB_CONNECT_STRING,     // DBCS: host:1521/<pdb service>   ATP: tns alias e.g. octane_tp
    configDir: env.DB_CONFIG_DIR,             // ATP only: folder with the unzipped wallet (tnsnames.ora, ewallet.pem)
    walletPassword: env.DB_WALLET_PASSWORD,   // ATP only: password chosen when downloading the wallet
    poolMin: Number(env.DB_POOL_MIN || 2),
    poolMax: Number(env.DB_POOL_MAX || 10),
    sqliteFile: env.SQLITE_FILE,
  },
  /* AttendIQ (face attendance app) single sign-on. Read on every call so a pm2 reload picks up env changes.
     Both values empty / invalid = the Attendance menu is hidden and /api/sso/attendiq answers 404. */
  attendiq() {
    const url = String(env.ATTENDIQ_URL || '').trim().replace(/\/+$/, '');
    const secret = String(env.ATTENDIQ_SSO_SECRET || '').trim();
    return url && /^[0-9a-fA-F]{64}$/.test(secret) ? { url, secret } : null;
  },
  /* Sign in with Zoho. Client ID + secret empty = Zoho button hidden. Secret lives only in deliveriq.env. */
  zoho() {
    const clientId = String(env.ZOHO_CLIENT_ID || '').trim();
    const clientSecret = String(env.ZOHO_CLIENT_SECRET || '').trim();
    if (!clientId || !clientSecret) return null;
    return {
      clientId, clientSecret,
      redirectUri: String(env.ZOHO_REDIRECT_URI || 'http://140.245.203.251:8085/api/auth/zoho/callback').trim(),
      startServer: String(env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.com').trim().replace(/\/+$/, ''),
      domains: String(env.ZOHO_ALLOWED_DOMAINS || 'prowessiq.com').toLowerCase().split(',').map((d) => d.trim()).filter(Boolean),
      testServer: env.NODE_ENV === 'test' ? String(env.ZOHO_TEST_SERVER || '') : '',   // API tests only
    };
  },
  llm: {
    url: (env.LLM_URL || 'http://127.0.0.1:11434').replace(/\/$/, ''),
    model: env.LLM_MODEL || 'qwen2.5:3b',
  },
};
