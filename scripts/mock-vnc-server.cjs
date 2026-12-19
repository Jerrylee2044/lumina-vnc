#!/usr/bin/env node
const { DemoVncServer } = require('../electron/demo-server.cjs');

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};
const port = Number.parseInt(getArg('--port', '5901'), 10);
const auth = getArg('--auth', 'none') === 'vnc' ? 'vnc' : 'none';
const failFirst = args.includes('--fail-first');
const server = new DemoVncServer({ port, auth, failFirstAuth: failFirst, name: 'Mock 测试桌面' });


server
  .start()
  .then((info) => {
    console.log(`[mock-vnc] listening on ${info.host}:${info.port} · auth=${auth}${failFirst ? ' (fail first attempt)' : ''}`);
    const dump = () => console.log('[mock-vnc] stats:', JSON.stringify({ ...server.stats, lastAuthResponse: server.stats.lastAuthResponse ? '<16 bytes>' : undefined }));
    setInterval(dump, 5000);
  })
  .catch((err) => {
    console.error('[mock-vnc] failed:', err.message);
    process.exit(1);
  });
process.on('SIGINT', async () => {
  console.log('[mock-vnc] stats:', JSON.stringify({ ...server.stats, lastAuthResponse: undefined }));
  await server.close();
  process.exit(0);
});
