const zlib = require('zlib');

const MAX_DOCX_BYTES = 8 * 1024 * 1024;
const MAX_XML_BYTES = 16 * 1024 * 1024;

function decodeXmlEntities(text) {
  return String(text || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _m;
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _m;
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function wordXmlToText(xml) {
  let text = String(xml || '');
  text = text.replace(/<w:tab\b[^>]*\/>/g, '\t');
  text = text.replace(/<w:br\b[^>]*\/>/g, '\n');
  text = text.replace(/<w:cr\b[^>]*\/>/g, '\n');
  text = text.replace(/<w:noBreakHyphen\b[^>]*\/>/g, '-');
  text = text.replace(/<w:softHyphen\b[^>]*\/>/g, '');
  text = text.replace(/<\/w:tc>/g, '\t');
  text = text.replace(/<\/w:tr>/g, '\n');
  text = text.replace(/<\/w:p>/g, '\n');
  text = text.replace(/<[^>]+>/g, '');
  text = decodeXmlEntities(text);
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function readZipEntries(buf) {
  const minEocd = Math.max(0, buf.length - 22 - 65535);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minEocd; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 .docx 压缩包');
  const count = buf.readUInt16LE(eocd + 10);
  const dirOffset = buf.readUInt32LE(eocd + 16);
  if (dirOffset <= 0 || dirOffset >= buf.length) throw new Error('docx 目录信息损坏');
  const entries = new Map();
  let pos = dirOffset;
  for (let i = 0; i < count; i += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('docx 目录项解析失败');
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen > buf.length) throw new Error('docx 文件名解析失败');
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    entries.set(name, { method, compSize, uncompSize, localOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipEntry(buf, entry) {
  if (!entry) return null;
  if (entry.uncompSize > MAX_XML_BYTES) throw new Error('docx 文档内容过大');
  const off = entry.localOffset;
  if (off < 0 || off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) throw new Error('docx 数据头解析失败');
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compSize;
  if (dataEnd > buf.length) throw new Error('docx 数据不完整');
  const compressed = buf.subarray(dataStart, dataEnd);
  if (entry.method === 0) return Buffer.from(compressed);
  if (entry.method === 8) return zlib.inflateRawSync(compressed, { maxOutputLength: MAX_XML_BYTES });
  throw new Error(`不支持的 docx 压缩方式：${entry.method}`);
}

function extractDocxText(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  if (!buf.length || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('不是有效的 .docx 文件');
  const entries = readZipEntries(buf);
  const docEntry = entries.get('word/document.xml') || [...entries.entries()].find(([name]) => /^word\/document\d*\.xml$/.test(name))?.[1];
  if (!docEntry) throw new Error('Word 文档中没有找到正文内容');
  const xml = readZipEntry(buf, docEntry).toString('utf8');
  const text = wordXmlToText(xml);
  if (!text) throw new Error('Word 文档正文为空');
  return text;
}

function extractPlanDocument(input, fileName = '') {
  const name = String(fileName || '').trim();
  const lower = name.toLowerCase();
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  if (!buf.length) throw new Error('上传的文件为空');
  if (lower.endsWith('.doc') && !lower.endsWith('.docx')) {
    throw new Error('暂不支持旧版 .doc 格式，请在 Word 中另存为 .docx 或上传 Markdown/TXT 文本方案');
  }
  if (lower.endsWith('.docx') || (buf[0] === 0x50 && buf[1] === 0x4b)) {
    if (buf.length > MAX_DOCX_BYTES) throw new Error('Word 变更方案文件不能超过 8 MB');
    return { text: extractDocxText(buf), format: 'docx' };
  }
  let text = buf.toString('utf8').replace(/^\uFEFF/, '');
  text = text.replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Error('变更方案文件内容为空');
  return { text, format: 'text' };
}

module.exports = {
  extractPlanDocument,
  extractDocxText,
  wordXmlToText,
  readZipEntries,
  MAX_DOCX_BYTES,
};
