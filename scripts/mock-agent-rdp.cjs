#!/usr/bin/env node
const fs = require('fs');
const { spawn } = require('child_process');
const { WebSocketServer } = require('ws');

const JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwClRRRX0h4gUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQB/9k=";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (key === 'json' || key === 'password-stdin' || key === 'enable-win-automation') out[key] = true;
      else out[key] = argv[++i];
    } else if (a === '-u') out.username = argv[++i];
    else if (a === '-d') out.domain = argv[++i];
    else if (a === 'connect' || a === 'disconnect') out.command = a;
  }
  return out;
}

function appendLog(entry) {
  const file = process.env.LUMINA_MOCK_AGENT_LOG;
  if (!file) return;
  try {
    fs.appendFileSync(file, JSON.stringify(entry) + '\n');
  } catch {}
}

if (process.argv[2] === '--serve') {
  const args = parseArgs(process.argv.slice(3));
  const port = Number(args['stream-port']) || 19224;
  const width = Number(args.width) || 1280;
  const height = Number(args.height) || 800;
  const wss = new WebSocketServer({ host: '127.0.0.1', port });
  const logFile = process.env.LUMINA_MOCK_AGENT_PID;
  if (logFile) {
    try { fs.writeFileSync(logFile, String(process.pid)); } catch {}
  }
  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'status', connected: true, streaming: true, viewportWidth: width, viewportHeight: height }));
    setTimeout(() => {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'frame', data: JPEG, metadata: { deviceWidth: width, deviceHeight: height } }));
      }
    }, 50);
    setTimeout(() => {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'clipboard_changed' }));
    }, 250);
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      appendLog(msg);
      if (msg.type === 'clipboard_get') {
        ws.send(JSON.stringify({ type: 'clipboard_data', content: { contentType: 'text', text: 'from-remote-clip' } }));
      }
    });
    ws.on('close', () => {
      wss.close();
      setTimeout(() => process.exit(0), 30);
    });
  });
  setTimeout(() => process.exit(0), 120000);
  return;
}

const args = parseArgs(process.argv.slice(2));
const argv = process.argv.slice(2);
const automateIdx = argv.indexOf('automate');
if (automateIdx >= 0) {
  const sub = argv[automateIdx + 1] || '';
  appendLog({ cli: 'automate', sub, args: argv.slice(automateIdx + 2) });
  const ok = { success: true, data: { type: 'ok' } };
  if (sub === 'snapshot') {
    console.log(JSON.stringify({
      success: true,
      data: {
        type: 'snapshot',
        snapshot_id: 'mock-snap',
        ref_count: 4,
        truncated: false,
        max_depth: 10,
        root: {
          role: 'Window',
          name: 'Mock App',
          children: [
            { ref: 1, role: 'Button', name: '确定', bounds: { x: 100, y: 100, width: 120, height: 40 }, states: ['enabled'], patterns: ['invoke'] },
            { ref: 2, role: 'Edit', name: '名称', automation_id: 'NameBox', bounds: { x: 100, y: 180, width: 240, height: 32 }, value: '', patterns: ['value'] },
            { ref: 3, role: 'CheckBox', name: '启用', bounds: { x: 100, y: 240, width: 24, height: 24 }, states: ['enabled'], patterns: ['toggle'] },
            { ref: 4, role: 'Text', name: '状态文本', bounds: { x: 100, y: 300, width: 160, height: 24 } },
          ],
        },
      },
    }));
    process.exit(0);
  }
  if (sub === 'get') {
    console.log(JSON.stringify({ success: true, data: { name: '名称', value: argv[automateIdx + 3] || '', states: [], bounds: { x: 100, y: 180, width: 240, height: 32 } } }));
    process.exit(0);
  }
  if (sub === 'window' && argv[automateIdx + 2] === 'list') {
    console.log(JSON.stringify({ success: true, data: { type: 'window_list', windows: [{ title: 'Mock App', process_name: 'mock.exe', process_id: 1234 }] } }));
    process.exit(0);
  }
  console.log(JSON.stringify(ok));
  process.exit(0);
}
const locateIdx = argv.indexOf('locate');
if (locateIdx >= 0) {
  const query = argv[locateIdx + 1] || '';
  const matches = query && !argv.includes('--all')
    ? [{ text: `${query} 按钮`, x: 200, y: 340, width: 120, height: 28, center_x: 260, center_y: 354 }]
    : [];
  console.log(JSON.stringify({ success: true, data: { type: 'locate_result', matches, total_words: 12 } }));
  process.exit(0);
}
if (args.command === 'disconnect') {
  console.log(JSON.stringify({ success: true, data: { type: 'disconnected' } }));
  process.exit(0);
}
let password = '';
if (args['password-stdin']) {
  try { password = fs.readFileSync(0, 'utf8'); } catch {}
}
appendLog({ cli: 'connect', host: args.host, port: Number(args.port), username: args.username, hasPassword: Boolean(password) });
const targetPort = Number(args.port) || 3389;
if (targetPort === 1) {
  console.log(JSON.stringify({ success: false, error: { code: 'connection_failed', message: 'Connection refused' } }));
  process.exit(1);
}
const streamPort = Number(args['stream-port']);
if (!streamPort) {
  console.log(JSON.stringify({ success: false, error: { code: 'invalid_request', message: 'stream port required' } }));
  process.exit(1);
}
// Inherit stdout/stderr so the long-lived server keeps the parent's pipes open,
// mirroring the Windows agent-rdp daemon handle inheritance behaviour.
const child = spawn(process.execPath, [__filename, '--serve', '--stream-port', String(streamPort), '--width', String(args.width || 1280), '--height', String(args.height || 800)], {
  detached: true,
  stdio: ['ignore', 1, 2],
  env: process.env,
});
child.unref();
console.log(JSON.stringify({ success: true, data: { type: 'connected', host: args.host, width: Number(args.width) || 1280, height: Number(args.height) || 800 } }));
process.exit(0);
