const MAX_BATCH_COMMANDS = 8;
const MAX_WAIT_MS = 10000;
const MAX_TYPE_CHARS = 4000;
const MAX_OPEN_CHARS = 200;

const MODIFIER_ALIASES = {
  ctrl: 'Control',
  control: 'Control',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  meta: 'Meta',
  cmd: 'Meta',
  command: 'Meta',
  super: 'Meta',
  win: 'Meta',
  windows: 'Meta',
};

const BUTTONS = new Set(['left', 'right', 'middle']);

const PREFIX_RE = /^\s*(?:[-*•>]+\s*|\d+[.)]\s+|`+)?/;
const SMART_QUOTES = { '“': '"', '”': '"', '„': '"', '‘': "'", '’': "'" };

function normalizeLine(line) {
  let text = String(line == null ? '' : line).replace(/[“”„‘’]/g, (ch) => SMART_QUOTES[ch] || ch);
  text = text.replace(PREFIX_RE, '').replace(/`+$/, '').trim();
  return text;
}

function parseQuoted(text) {
  const raw = String(text || '').trim();
  if (!raw.startsWith('"')) return { ok: false, error: '文本需要用双引号包裹' };
  let out = '';
  for (let i = 1; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\\') {
      const next = raw[i + 1];
      if (next == null) return { ok: false, error: '字符串转义不完整' };
      if (next === 'n') out += '\n';
      else if (next === 't') out += '\t';
      else if (next === 'r') out += '\r';
      else if (next === '"') out += '"';
      else if (next === '\\') out += '\\';
      else out += next;
      i += 1;
      continue;
    }
    if (ch === '"') {
      const rest = raw.slice(i + 1).trim();
      if (rest) return { ok: false, error: '双引号后存在多余内容' };
      return { ok: true, text: out };
    }
    out += ch;
  }
  return { ok: false, error: '双引号未闭合' };
}

function parseNumberList(tokens, count) {
  const nums = [];
  for (let i = 0; i < count; i += 1) {
    const raw = tokens[i];
    if (raw == null) return null;
    if (!/^[-+]?\d+(?:\.\d+)?$/.test(raw)) return null;
    nums.push(Math.round(Number(raw)));
  }
  return nums;
}

function normalizeKeyToken(token) {
  const raw = String(token || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (MODIFIER_ALIASES[lower]) return MODIFIER_ALIASES[lower];
  return raw;
}

function parsePress(rawArgs) {
  const rawKeys = String(rawArgs || '').trim().split('+').map((k) => k.trim()).filter(Boolean);
  if (!rawKeys.length) return { ok: false, error: 'press 需要至少一个按键' };
  if (rawKeys.length > 4) return { ok: false, error: 'press 最多 4 个按键组合' };
  const keys = rawKeys.map(normalizeKeyToken);
  if (keys.some((k) => !k || k.length > 40)) return { ok: false, error: '按键名无效' };
  return { ok: true, keys };
}

function parseLine(line, index = 0) {
  const raw = String(line == null ? '' : line);
  const text = normalizeLine(raw);
  if (!text) return null;
  if (text.startsWith('```')) return null;
  if (text.startsWith('#')) return null;
  const match = text.match(/^([A-Za-z]+)\b\s*([\s\S]*)$/);
  if (!match) return { ok: false, error: '无法识别的命令行', raw, index };
  const verb = match[1].toLowerCase();
  const rest = match[2].trim();
  const tokens = rest ? rest.split(/\s+/) : [];

  if (verb === 'move') {
    const nums = parseNumberList(tokens, 2);
    if (!nums || tokens.length !== 2) return { ok: false, error: 'move 需要 X Y 两个坐标', raw, index };
    return { ok: true, verb, args: { x: nums[0], y: nums[1] }, raw, index };
  }
  if (verb === 'click') {
    const nums = parseNumberList(tokens, 2);
    if (!nums) return { ok: false, error: 'click 需要 X Y 坐标', raw, index };
    let button = 'left';
    let clickCount = 1;
    for (let i = 2; i < tokens.length; i += 1) {
      const token = tokens[i].toLowerCase();
      if (BUTTONS.has(token)) button = token;
      else if (/^x[1-9]$/.test(token)) clickCount = token === 'x2' ? 2 : 1;
      else return { ok: false, error: `click 不支持的参数：${tokens[i]}`, raw, index };
    }
    return { ok: true, verb, args: { x: nums[0], y: nums[1], button, clickCount }, raw, index };
  }
  if (verb === 'double') {
    const nums = parseNumberList(tokens, 2);
    if (!nums || tokens.length !== 2) return { ok: false, error: 'double 需要 X Y 两个坐标', raw, index };
    return { ok: true, verb, args: { x: nums[0], y: nums[1], button: 'left', clickCount: 2 }, raw, index };
  }
  if (verb === 'scroll') {
    const nums = parseNumberList(tokens, 4);
    if (!nums || tokens.length !== 4) return { ok: false, error: 'scroll 需要 X Y DX DY 四个数值', raw, index };
    return { ok: true, verb, args: { x: nums[0], y: nums[1], deltaX: nums[2], deltaY: nums[3] }, raw, index };
  }
  if (verb === 'type') {
    if (rest.startsWith('"')) {
      const parsed = parseQuoted(rest);
      if (!parsed.ok) return { ok: false, error: `type 字符串解析失败：${parsed.error}`, raw, index };
      if (!parsed.text.length) return { ok: false, error: 'type 文本不能为空', raw, index };
      if (parsed.text.length > MAX_TYPE_CHARS) return { ok: false, error: `type 文本过长（最多 ${MAX_TYPE_CHARS} 字符）`, raw, index };
      return { ok: true, verb, args: { text: parsed.text }, raw, index };
    }
    if (!rest) return { ok: false, error: 'type 需要要输入的文本', raw, index };
    if (rest.length > MAX_TYPE_CHARS) return { ok: false, error: `type 文本过长（最多 ${MAX_TYPE_CHARS} 字符）`, raw, index };
    return { ok: true, verb, args: { text: rest }, raw, index };
  }
  if (verb === 'press') {
    const parsed = parsePress(rest);
    if (!parsed.ok) return { ok: false, error: parsed.error, raw, index };
    return { ok: true, verb, args: { keys: parsed.keys }, raw, index };
  }
  if (verb === 'inspect') {
    const nums = parseNumberList(tokens, 4);
    if (!nums || tokens.length !== 4) return { ok: false, error: 'inspect 需要 X Y W H 四个数值', raw, index };
    if (nums[2] <= 0 || nums[3] <= 0) return { ok: false, error: 'inspect 宽高必须大于 0', raw, index };
    return { ok: true, verb, args: { x: nums[0], y: nums[1], width: nums[2], height: nums[3] }, raw, index };
  }
  if (verb === 'screenshot') {
    if (rest) return { ok: false, error: 'screenshot 不接受参数', raw, index };
    return { ok: true, verb, args: {}, raw, index };
  }
  if (verb === 'wait') {
    const nums = parseNumberList(tokens, 1);
    if (!nums || tokens.length !== 1 || nums[0] < 0) return { ok: false, error: 'wait 需要毫秒数（0-10000）', raw, index };
    return { ok: true, verb, args: { ms: Math.min(MAX_WAIT_MS, nums[0]) }, raw, index };
  }
  if (verb === 'open') {
    const value = rest.replace(/^"|"$/g, '').trim();
    if (!value || value.length > MAX_OPEN_CHARS) return { ok: false, error: 'open 需要有效的路径或名称', raw, index };
    return { ok: false, error: 'gui_commands 不支持 open，请使用 open_remote_directory 或 GUI 操作', raw, index };
  }
  return { ok: false, error: `不支持的命令：${verb}`, raw, index };
}

function toToolCommand(parsed) {
  if (!parsed || !parsed.ok) return null;
  switch (parsed.verb) {
    case 'move':
      return { name: 'gui_move', args: { x: parsed.args.x, y: parsed.args.y } };
    case 'click':
      return { name: 'gui_click', args: { x: parsed.args.x, y: parsed.args.y, button: parsed.args.button, clickCount: parsed.args.clickCount } };
    case 'double':
      return { name: 'gui_click', args: { x: parsed.args.x, y: parsed.args.y, button: 'left', clickCount: 2 } };
    case 'scroll':
      return { name: 'gui_scroll', args: { x: parsed.args.x, y: parsed.args.y, deltaX: parsed.args.deltaX, deltaY: parsed.args.deltaY } };
    case 'type':
      return { name: 'gui_type', args: { text: parsed.args.text } };
    case 'press':
      if (parsed.args.keys.length === 1) return { name: 'gui_key', args: { key: parsed.args.keys[0] } };
      return { name: 'gui_chord', args: { keys: parsed.args.keys } };
    case 'inspect':
      return { name: 'gui_inspect', args: { x: parsed.args.x, y: parsed.args.y, width: parsed.args.width, height: parsed.args.height } };
    case 'screenshot':
      return { name: 'gui_screenshot', args: {} };
    case 'wait':
      return { name: 'gui_wait', args: { ms: parsed.args.ms } };
    default:
      return null;
  }
}

function parseBatch(input, { maxCommands = MAX_BATCH_COMMANDS } = {}) {
  const text = Array.isArray(input) ? input.join('\n') : String(input == null ? '' : input);
  const lines = text.split(/\r?\n/);
  const parsed = [];
  const errors = [];
  let index = 0;
  for (const line of lines) {
    if (!line || !line.trim()) continue;
    if (line.trim().startsWith('```')) continue;
    const item = parseLine(line, index);
    if (item === null) continue;
    index += 1;
    if (!item.ok) {
      errors.push({ line: index, raw: item.raw, error: item.error });
      continue;
    }
    const tool = toToolCommand(item);
    if (!tool) {
      errors.push({ line: index, raw: item.raw, error: '该命令没有可执行的 GUI 映射' });
      continue;
    }
    parsed.push({ ...item, tool });
  }
  if (!parsed.length && !errors.length) errors.push({ line: 0, raw: '', error: 'gui_commands 没有可执行的命令行' });
  if (parsed.length > maxCommands) {
    errors.push({ line: parsed.length, raw: '', error: `一次最多执行 ${maxCommands} 条命令，请拆分为多批` });
  }
  return { parsed, errors, count: parsed.length };
}

function extractJsonStringField(rawArgs, key = 'commands') {
  const text = String(rawArgs || '');
  const re = new RegExp('"' + String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"\\s*:\\s*"');
  const m = re.exec(text);
  if (!m) return null;
  let out = '';
  for (let i = m.index + m[0].length; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') return { text: out, complete: true };
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= text.length) break;
    const next = text[i + 1];
    i += 1;
    if (next === 'n') out += '\n';
    else if (next === 't') out += '\t';
    else if (next === 'r') out += '\r';
    else if (next === '"') out += '"';
    else if (next === '\\') out += '\\';
    else if (next === '/') out += '/';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === 'u') {
      const hex = text.slice(i + 1, i + 5);
      if (hex.length < 4) break;
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 4;
    } else {
      out += next;
    }
  }
  return { text: out, complete: false };
}

function formatCommandList() {
  return [
    'move X Y',
    'click X Y [left|right|middle] [xN]',
    'double X Y',
    'scroll X Y DX DY',
    'type "text"',
    'press KEY[+KEY] (e.g. press ctrl+l, press return, press alt+tab)',
    'inspect X Y W H',
    'screenshot',
    'wait MS',
  ].join('；');
}

module.exports = {
  MAX_BATCH_COMMANDS,
  MAX_WAIT_MS,
  parseLine,
  parseBatch,
  extractJsonStringField,
  toToolCommand,
  normalizeLine,
  formatCommandList,
};
