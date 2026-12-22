const fs = require('fs');
const path = require('path');
const { redactDeep } = require('./redact.cjs');

function createAuditLogger({ filePath, secrets = [] } = {}) {
  const target = String(filePath || '');
  let dirReady = false;
  function ensureDir() {
    if (dirReady || !target) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    dirReady = true;
  }
  function append(entry) {
    if (!target) return;
    try {
      ensureDir();
      const safe = redactDeep({ at: new Date().toISOString(), ...entry }, secrets);
      fs.appendFileSync(target, `${JSON.stringify(safe)}\n`, 'utf8');
    } catch {}
  }
  function list(limit = 100) {
    if (!target || !fs.existsSync(target)) return [];
    try {
      const lines = fs.readFileSync(target, 'utf8').split(/\r?\n/).filter(Boolean).slice(-Math.max(1, Math.min(1000, Number(limit) || 100)));
      return lines
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }
  return { append, list, filePath: target };
}

module.exports = { createAuditLogger };
