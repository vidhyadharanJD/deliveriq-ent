/* pm2 process file - reads settings from /u01/reactJS/deliveriq/deliveriq.env */
const fs = require('fs');
const path = require('path');
const BASE = process.env.DELIVERIQ_BASE || '/u01/reactJS/deliveriq';
const env = {};
for (const line of fs.readFileSync(path.join(BASE, 'deliveriq.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2];
}
module.exports = {
  apps: [{
    name: 'deliveriq',
    cwd: path.join(BASE, 'app', 'server'),
    script: 'src/index.js',
    instances: 2,                 // 2 Node processes behind pm2's load balancer
    exec_mode: 'cluster',
    max_memory_restart: '600M',
    env,
    out_file: path.join(BASE, 'logs', 'app.out.log'),
    error_file: path.join(BASE, 'logs', 'app.err.log'),
    time: true,
  }],
};
