const SENSITIVE_KEY_RE = /(password|passwd|passphrase|secret|token|api[_-]?key|authorization|credential|private[_-]?key|cookie)/i;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function redactString(input, secrets = []) {
  let text = String(input == null ? '' : input);
  for (const secret of secrets) {
    const value = String(secret || '');
    if (value.length < 3) continue;
    text = text.replace(new RegExp(escapeRegExp(value), 'g'), '***');
  }
  text = text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]');
  text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, '$1***');
  text = text.replace(/((?:password|passwd|passphrase|secret|token|api[_-]?key|authorization)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1***');
  text = text.replace(/(--(?:password|passwd|passphrase|token|secret|api-key)(?:=|\s+))(?:"[^"]*"|'[^']*'|[^\s]+)/gi, '$1***');
  text = text.replace(/(\/\/[^/\s:@]+:)[^@\s/]+(@)/g, '$1***$2');
  return text;
}

function redactDeep(value, secrets = [], depth = 0) {
  if (depth > 8) return '[TRUNCATED]';
  if (value == null) return value;
  if (typeof value === 'string') return redactString(value, secrets);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, secrets, depth + 1));
  if (typeof value === 'object') {
    if (Buffer.isBuffer(value)) return `[binary ${value.length} bytes]`;
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        if (val == null || val === '') out[key] = val;
        else out[key] = '[REDACTED]';
      } else {
        out[key] = redactDeep(val, secrets, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function truncateText(input, maxChars = 8000) {
  const text = String(input == null ? '' : input);
  const limit = Math.max(24, Number(maxChars) || 8000);
  if (text.length <= limit) return { text, truncated: false };
  const markerBudget = Math.min(52, Math.max(16, Math.floor(limit * 0.2)));
  const contentBudget = Math.max(8, limit - markerBudget);
  const head = Math.floor(contentBudget * 0.65);
  const tail = Math.max(0, contentBudget - head);
  const omitted = text.length - head - tail;
  const marker = `\n…[已截断 ${omitted} 字符]…\n`;
  return {
    text: `${text.slice(0, head)}${marker}${tail > 0 ? text.slice(text.length - tail) : ''}`,
    truncated: true,
  };
}

module.exports = { redactSensitive: redactDeep, redactString, redactDeep, truncateText, SENSITIVE_KEY_RE };
