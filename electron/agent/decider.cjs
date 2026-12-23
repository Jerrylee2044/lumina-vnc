const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_TOKENS = 180;

class DeciderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DeciderError';
  }
}

function riskQuestion(levels = 5) {
  return {
    name: 'risk',
    kind: 'score',
    levels,
    instructions:
      'Estimate the risk of this remote action. Consider whether it sends/submits content, deletes or overwrites data, spends money, enters credentials/secrets, closes or quits applications, changes system configuration, or runs destructive shell commands.',
  };
}

function stepDoneQuestion(description) {
  return {
    name: 'step_done',
    kind: 'predicate',
    instructions: `Looking at the latest screenshot, has the expected effect described in the text happened? ${description || ''}`.trim(),
  };
}

function riskScoreFromAnswer(answer, levels = 5) {
  if (!answer || typeof answer !== 'object') return null;
  if (typeof answer.score === 'number' && Number.isFinite(answer.score)) {
    const top = levels > 1 ? levels - 1 : 1;
    if (answer.score < 0 || answer.score > top) return null;
    return answer.score / top;
  }
  if (typeof answer.probability === 'number' && Number.isFinite(answer.probability)) {
    const p = Math.max(0, Math.min(1, answer.probability));
    return p;
  }
  return null;
}

function probabilityFromAnswer(answer) {
  if (!answer || typeof answer !== 'object') return null;
  if (typeof answer.probability === 'number' && Number.isFinite(answer.probability)) {
    return Math.max(0, Math.min(1, answer.probability));
  }
  if (answer.choice === 'yes' || answer.choice === 'true') return 1;
  if (answer.choice === 'no' || answer.choice === 'false') return 0;
  return null;
}

function heuristicRiskScore(text) {
  const value = String(text || '');
  if (!value.trim()) return 0;
  const high = /(rm\s+-|删除|清空|格式化|mkfs|dd\s+if=|shutdown|reboot|关机|重启|chmod\s+777|chown\s+-R|sudo\b|提权)/i;
  const medium = /(发送|提交|上传|覆盖|写入|保存|删除|注销|退出|关闭|购买|支付|付款|转账|密码|凭据|private\s*key|token|password|secret|submit|send|post|upload|delete|remove|overwrite|checkout|pay|purchase|quit|close\s+(window|tab|app)|ctrl\+q|alt\+f4)/i;
  const preShot = /(send|submit|post|发送|提交|删除|支付|付款|密码|password)/i;
  if (high.test(value)) return 0.9;
  if (medium.test(value)) return 0.7;
  if (preShot.test(value)) return 0.65;
  return 0.1;
}

function createLocalDecider() {
  return {
    name: 'local-heuristic',
    async decide(questions, { text = '' } = {}) {
      const list = Array.isArray(questions) ? questions : [];
      return list.map((q) => {
        if (q.name === 'risk') {
          const levels = Number(q.levels) || 5;
          const score = heuristicRiskScore(text);
          return { name: 'risk', kind: 'score', score: score * (levels > 1 ? levels - 1 : 1), backend: 'local-heuristic' };
        }
        if (q.name === 'step_done') {
          return { name: 'step_done', kind: 'predicate', probability: null, backend: 'local-heuristic' };
        }
        return { name: q.name, kind: q.kind, backend: 'local-heuristic' };
      });
    },
  };
}

function stripCodeFence(text) {
  const raw = String(text || '').trim();
  const fence = raw.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fence ? fence[1].trim() : raw;
}

function parseJsonAnswer(text) {
  const raw = stripCodeFence(text);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(raw.slice(start, end + 1));
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function createModelDecider({ chat, model = '', enabled = true, timeoutMs = DEFAULT_TIMEOUT_MS, maxTokens = DEFAULT_MAX_TOKENS, name = 'model-decider' } = {}) {
  if (typeof chat !== 'function') throw new Error('createModelDecider 需要 chat 函数');
  const systemPrompt = [
    'You are Lumina fast decider: reply to the given typed questions about a remote desktop action/screenshot.',
    'Answer ONLY with a JSON object: {"answers":{"<question name>":{"score":<0..levels-1>} or {"probability":<0..1>} or {"choice":"<option>"}}}.',
    'Predicate -> probability 0..1. Score -> number 0..levels-1. Choice -> one of options. No prose, no markdown.',
  ].join('\n');

  return {
    name,
    enabled: Boolean(enabled),
    async decide(questions, { text = '', images = [], state = null, signal } = {}) {
      const list = Array.isArray(questions) ? questions : [];
      if (!list.length) return [];
      const userParts = [
        {
          type: 'text',
          text: JSON.stringify({ questions: list, text: String(text || ''), state: state && typeof state === 'object' ? state : undefined }),
        },
      ];
      for (const image of Array.isArray(images) ? images : []) {
        if (typeof image === 'string' && image.startsWith('data:image/')) {
          userParts.push({ type: 'image_url', image_url: { url: image } });
        }
      }
      const res = await chat(
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userParts },
        ],
        [],
        { signal, timeoutMs, maxTokens }
      );
      const parsed = parseJsonAnswer(res && res.content);
      if (!parsed) throw new DeciderError('快决策模型返回了无法解析的响应');
      const answersObj = parsed.answers && typeof parsed.answers === 'object' ? parsed.answers : parsed;
      const answers = list.map((q) => {
        const raw = answersObj && typeof answersObj === 'object' ? answersObj[q.name] : null;
        if (!raw || typeof raw !== 'object') return { name: q.name, kind: q.kind, backend: name };
        const answer = { name: q.name, kind: q.kind, backend: name };
        if (typeof raw.probability === 'number' && Number.isFinite(raw.probability)) {
          answer.probability = Math.max(0, Math.min(1, raw.probability));
        }
        if (typeof raw.choice === 'string' && (!Array.isArray(q.options) || q.options.includes(raw.choice))) {
          answer.choice = raw.choice;
        }
        if (typeof raw.score === 'number' && Number.isFinite(raw.score)) {
          answer.score = raw.score;
        }
        return answer;
      });
      return answers;
    },
  };
}

function createFastDecider({ modelClient, model = '', enabled = false, timeoutMs = DEFAULT_TIMEOUT_MS, maxTokens = DEFAULT_MAX_TOKENS } = {}) {
  if (!enabled || !modelClient || typeof modelClient.chat !== 'function') {
    return { ...createLocalDecider(), enabled: false };
  }
  return createModelDecider({ chat: modelClient.chat, model, enabled: true, timeoutMs, maxTokens });
}

module.exports = {
  DeciderError,
  riskQuestion,
  stepDoneQuestion,
  riskScoreFromAnswer,
  probabilityFromAnswer,
  heuristicRiskScore,
  createLocalDecider,
  createModelDecider,
  createFastDecider,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_TOKENS,
};
