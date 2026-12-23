const crypto = require('crypto');
const { redactString, truncateText } = require('./redact.cjs');

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error('任务已取消'));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('任务已取消'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function hashImage(image) {
  if (typeof image !== 'string' || !image) return '';
  return crypto.createHash('sha256').update(image).digest('hex');
}

function parseSnapshotData(data) {
  let root = null;
  if (data && typeof data === 'object') {
    if (data.root) root = data.root;
    else if (data.snapshot && data.snapshot.root) root = data.snapshot.root;
    else if (data.type === 'snapshot' && data.snapshot && data.snapshot.root) root = data.snapshot.root;
  }
  const snapshotId = (data && (data.snapshot_id || (data.snapshot && data.snapshot.snapshot_id))) || '';
  const truncated = Boolean(data && (data.truncated || (data.snapshot && data.snapshot.truncated)));
  const refCount = Number(data && (data.ref_count || (data.snapshot && data.snapshot.ref_count))) || 0;
  const elements = [];
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 14) return;
    const bounds = node.bounds || null;
    if (node.ref != null && bounds) {
      const x = Number(bounds.x) || 0;
      const y = Number(bounds.y) || 0;
      const width = Number(bounds.width) || 0;
      const height = Number(bounds.height) || 0;
      if (width > 0 && height > 0) {
        elements.push({
          ref: `@e${node.ref}`,
          numericRef: Number(node.ref),
          role: String(node.role || 'unknown'),
          name: String(node.name == null ? '' : node.name),
          automationId: node.automation_id ? String(node.automation_id) : '',
          className: node.class_name ? String(node.class_name) : '',
          value: node.value != null ? String(node.value) : '',
          states: Array.isArray(node.states) ? node.states.map((s) => String(s)) : [],
          patterns: Array.isArray(node.patterns) ? node.patterns.map((p) => String(p)) : [],
          bounds: { x, y, width, height },
          center: { x: Math.round(x + width / 2), y: Math.round(y + height / 2) },
          source: 'uia',
        });
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child, depth + 1);
    }
  };
  visit(root, 0);
  return { root, snapshotId, truncated, refCount, elements };
}

function formatElementsSummary(elements, maxLines = 120) {
  return elements
    .slice(0, maxLines)
    .map((el) => {
      const name = el.name ? ` "${truncateText(el.name, 80).text}"` : '';
      const value = el.value ? ` value="${truncateText(el.value, 50).text}"` : '';
      const states = el.states && el.states.length ? ` states=${el.states.slice(0, 6).join(',')}` : '';
      return `${el.ref} ${el.role}${name}${value}${states} [center=${el.center.x},${el.center.y} bounds=${el.bounds.x},${el.bounds.y},${el.bounds.width}x${el.bounds.height}]`;
    })
    .join('\n');
}

class SessionHarness {
  constructor({ gui = null, rdpSessionProvider = null, settings = {}, sessionId = null, connectionId = null, protocol = 'vnc' } = {}) {
    this.gui = gui;
    this.rdpSessionProvider = rdpSessionProvider;
    this.settings = settings;
    this.sessionId = sessionId;
    this.connectionId = connectionId;
    this.protocol = protocol;
    this.refs = new Map();
    this.snapshotAt = 0;
    this.snapshotId = '';
    this.lastWindowList = [];
    this.stats = { snapshots: 0, ocrLocates: 0, refActions: 0, coordinateFallbacks: 0 };
  }

  _rdp() {
    if (typeof this.rdpSessionProvider !== 'function') return null;
    try {
      return this.rdpSessionProvider();
    } catch {
      return null;
    }
  }

  _annotations(limit = 90) {
    return [...this.refs.values()]
      .filter((r) => r.bounds && r.bounds.width > 0 && r.bounds.height > 0)
      .slice(0, limit)
      .map((r) => ({
        ref: r.ref,
        label: r.name || r.text || '',
        x: r.bounds.x,
        y: r.bounds.y,
        width: r.bounds.width,
        height: r.bounds.height,
        source: r.source,
      }));
  }

  async _annotatedScreenshot({ annotations = null, grid = false } = {}, opts = {}) {
    if (!this.gui) {
      return { success: false, error: '当前会话没有可用的远程桌面画面，无法截图' };
    }
    const payload = {};
    if (grid) payload.grid = true;
    if (annotations && annotations.length) payload.annotations = annotations;
    return this.gui.invoke('gui_screenshot', payload, opts);
  }

  _setOcrMatches(matches) {
    for (const [ref, item] of [...this.refs.entries()]) {
      if (item.source === 'ocr') this.refs.delete(ref);
    }
    let idx = 0;
    const list = [];
    for (const m of Array.isArray(matches) ? matches : []) {
      idx += 1;
      const x = Number(m.x) || 0;
      const y = Number(m.y) || 0;
      const width = Number(m.width) || 0;
      const height = Number(m.height) || 0;
      if (width <= 0 || height <= 0) continue;
      const ref = `@t${idx}`;
      const item = {
        ref,
        text: String(m.text || ''),
        name: String(m.text || ''),
        role: 'text',
        value: '',
        bounds: { x, y, width, height },
        center: {
          x: Number.isFinite(Number(m.center_x)) ? Number(m.center_x) : Math.round(x + width / 2),
          y: Number.isFinite(Number(m.center_y)) ? Number(m.center_y) : Math.round(y + height / 2),
        },
        source: 'ocr',
      };
      this.refs.set(ref, item);
      list.push(item);
    }
    return list;
  }

  async uiSnapshot({} = {}, opts = {}) {
    const rdp = this._rdp();
    if (rdp) {
      const res = await rdp.command(['automate', 'snapshot', '-i', '-c']);
      if (res && res.success) {
        const parsed = parseSnapshotData(res.data);
        this.refs.clear();
        for (const el of parsed.elements) this.refs.set(el.ref, el);
        this.snapshotAt = Date.now();
        this.snapshotId = parsed.snapshotId || '';
        this.stats.snapshots += 1;
        const annotations = this._annotations();
        const shot = await this._annotatedScreenshot({ annotations }, opts);
        const summary = parsed.elements.length
          ? formatElementsSummary(parsed.elements)
          : '（UI Automation 快照中没有带可见边界的可交互元素；可尝试 locate_text 或视觉截图。）';
        const result = {
          success: true,
          mode: 'uia',
          snapshotId: this.snapshotId,
          refCount: parsed.elements.length,
          truncated: parsed.truncated,
          elements: parsed.elements.slice(0, 120),
          summary,
          note: '已返回带 @eN 标注的截图；请优先使用 ui_click / ui_fill / ui_toggle / ui_select / ui_expand 按引用操作。',
        };
        if (shot && shot.success) {
          Object.assign(result, {
            image: shot.image,
            remoteWidth: shot.remoteWidth,
            remoteHeight: shot.remoteHeight,
            imageWidth: shot.imageWidth,
            imageHeight: shot.imageHeight,
            format: shot.format,
            shotKind: 'full',
            annotated: true,
          });
        }
        return result;
      }
      // Automation unavailable: fall back to annotated-free screenshot with grid and clear note.
      const shot = await this._annotatedScreenshot({ grid: true }, opts);
      const errorText = (res && res.error) || 'UI Automation 快照失败';
      if (shot && shot.success) {
        return {
          success: true,
          mode: 'vision-grid',
          warning: `UI Automation 暂不可用（${redactString(errorText)}），已返回带坐标网格的截图，请使用视觉坐标或 locate_text。`,
          summary: '当前返回带坐标网格的截图（网格单位：远程桌面像素）。',
          image: shot.image,
          remoteWidth: shot.remoteWidth,
          remoteHeight: shot.remoteHeight,
          imageWidth: shot.imageWidth,
          imageHeight: shot.imageHeight,
          format: shot.format,
          shotKind: 'full',
          grid: true,
        };
      }
      return { success: false, error: redactString(errorText) };
    }
    // Non-agent-RDP sessions: provide a coordinate grid screenshot for vision grounding.
    const shot = await this._annotatedScreenshot({ grid: true }, opts);
    if (!shot || !shot.success) return { success: false, error: (shot && shot.error) || '无法截取远程画面' };
    this.refs.clear();
    this.snapshotAt = Date.now();
    this.stats.snapshots += 1;
    return {
      success: true,
      mode: 'vision-grid',
      summary: '当前会话不支持 UI Automation，已返回带坐标网格的截图（网格单位：远程桌面像素）；请使用 gui_click 坐标操作，或使用 gui_inspect 放大查看细节。',
      image: shot.image,
      remoteWidth: shot.remoteWidth,
      remoteHeight: shot.remoteHeight,
      imageWidth: shot.imageWidth,
      imageHeight: shot.imageHeight,
      format: shot.format,
      shotKind: 'full',
      grid: true,
    };
  }

  async locateText(args = {}, opts = {}) {
    const rdp = this._rdp();
    if (!rdp) {
      return { success: false, error: '本地 OCR 仅支持 Windows agent-rdp 会话；当前会话可使用 ui_snapshot 网格截图或视觉模型定位' };
    }
    const text = String(args.text || '').trim();
    if (!text) return { success: false, error: '需要提供要查找的文本 text' };
    const cmdArgs = ['locate', text];
    if (args.pattern) cmdArgs.push('--pattern');
    const res = await rdp.command(cmdArgs);
    if (!res || !res.success) return { success: false, error: redactString((res && res.error) || 'OCR 定位失败') };
    const matchesRaw = Array.isArray(res.data && res.data.matches) ? res.data.matches : [];
    const matches = this._setOcrMatches(matchesRaw);
    this.stats.ocrLocates += 1;
    const annotations = matches.map((m) => ({ ref: m.ref, label: m.text, x: m.bounds.x, y: m.bounds.y, width: m.bounds.width, height: m.bounds.height, source: 'ocr' }));
    const shot = await this._annotatedScreenshot({ annotations }, opts);
    const result = {
      success: true,
      mode: 'ocr',
      query: text,
      totalMatches: matches.length,
      totalLines: Number(res.data && (res.data.total_words || res.data.total_lines)) || 0,
      matches: matches.slice(0, 80).map((m) => ({ ref: m.ref, text: m.text, center: m.center, bounds: m.bounds })),
      note: matches.length
        ? '已返回带 @tN 标注的截图；可用 ui_click(ref="@tN") 点击匹配文本，或 gui_click 使用其远程坐标。'
        : '未找到匹配文本；可尝试 ui_snapshot 或视觉截图，或调整关键词。',
    };
    if (shot && shot.success) {
      Object.assign(result, {
        image: shot.image,
        remoteWidth: shot.remoteWidth,
        remoteHeight: shot.remoteHeight,
        imageWidth: shot.imageWidth,
        imageHeight: shot.imageHeight,
        format: shot.format,
        shotKind: 'full',
        annotated: true,
      });
    }
    return result;
  }

  _resolveRef(ref) {
    const key = String(ref || '').trim();
    if (!key) return { ok: false, error: '缺少元素引用 ref（如 @e5 或 @t2），请先调用 ui_snapshot 或 locate_text' };
    const item = this.refs.get(key);
    if (!item) {
      const available = [...this.refs.keys()].slice(0, 30).join('、');
      return {
        ok: false,
        error: `元素引用 ${key} 不存在或已过期，请重新调用 ui_snapshot / locate_text。${available ? `当前可用引用：${available}` : ''}`,
      };
    }
    return { ok: true, item };
  }

  async _coordinateClickFallback(item, args, opts, reason = '') {
    if (!this.gui) return { success: false, error: '当前会话没有可用的远程桌面画面' };
    this.stats.coordinateFallbacks += 1;
    const click = await this.gui.invoke(
      'gui_click',
      {
        x: item.center.x,
        y: item.center.y,
        button: args.button === 'right' ? 'right' : args.button === 'middle' ? 'middle' : 'left',
        clickCount: Number(args.clickCount) === 2 ? 2 : 1,
      },
      opts
    );
    if (!click || !click.success) return { success: false, error: (click && click.error) || '坐标点击失败' };
    return {
      success: true,
      ref: item.ref,
      target: this._describeItem(item),
      action: 'coordinate-click',
      remoteX: item.center.x,
      remoteY: item.center.y,
      fallback: Boolean(reason),
      fallbackReason: reason || undefined,
    };
  }

  _describeItem(item) {
    if (item.source === 'ocr') return `文本 "${truncateText(item.text, 60).text}"`;
    const name = item.name ? ` "${truncateText(item.name, 60).text}"` : '';
    return `${item.role || 'element'}${name}`;
  }

  async uiClick(args = {}, opts = {}) {
    const resolved = this._resolveRef(args.ref);
    if (!resolved.ok) return { success: false, error: resolved.error };
    const item = resolved.item;
    this.stats.refActions += 1;
    const rdp = this._rdp();
    if (item.source === 'uia' && rdp) {
      const cmd = ['automate', 'click', item.ref];
      if (Number(args.clickCount) === 2) cmd.push('--double-click');
      const res = await rdp.command(cmd);
      if (res && res.success) {
        return {
          success: true,
          ref: item.ref,
          target: this._describeItem(item),
          action: 'uia-click',
          clickResult: res.data || null,
        };
      }
      // Stale ref or unsupported pattern: fall back to coordinate click at bounds center.
      return this._coordinateClickFallback(item, args, opts, (res && res.error) || 'UIA 点击失败');
    }
    return this._coordinateClickFallback(item, args, opts);
  }

  async uiFill(args = {}, opts = {}) {
    const resolved = this._resolveRef(args.ref);
    if (!resolved.ok) return { success: false, error: resolved.error };
    const item = resolved.item;
    const text = String(args.text == null ? '' : args.text);
    if (text.length > 6000) return { success: false, error: 'ui_fill 文本过长，请改用 gui_type 或拆分输入' };
    this.stats.refActions += 1;
    const rdp = this._rdp();
    if (item.source === 'uia' && rdp) {
      const res = await rdp.command(['automate', 'fill', item.ref, text]);
      if (res && res.success) {
        let verifiedValue = null;
        try {
          const got = await rdp.command(['automate', 'get', item.ref, '--property', 'value']);
          if (got && got.success && got.data && got.data.value != null) verifiedValue = String(got.data.value);
        } catch {}
        return {
          success: true,
          ref: item.ref,
          target: this._describeItem(item),
          action: 'uia-fill',
          verifiedValue: verifiedValue != null ? verifiedValue : undefined,
        };
      }
      const fallback = await this._coordinateClickFallback(item, {}, opts, (res && res.error) || 'UIA 填写失败');
      if (!fallback.success) return fallback;
      const typed = await this.gui.invoke('gui_type', { text }, opts);
      if (!typed || !typed.success) return { success: false, error: (typed && typed.error) || '输入失败' };
      return { success: true, ref: item.ref, target: this._describeItem(item), action: 'coordinate-fill', fallback: true };
    }
    const fallback = await this._coordinateClickFallback(item, {}, opts);
    if (!fallback.success) return fallback;
    const typed = await this.gui.invoke('gui_type', { text }, opts);
    if (!typed || !typed.success) return { success: false, error: (typed && typed.error) || '输入失败' };
    return { success: true, ref: item.ref, target: this._describeItem(item), action: 'coordinate-fill' };
  }

  async _uiaAction(action, args, opts, extra = []) {
    const resolved = this._resolveRef(args.ref);
    if (!resolved.ok) return { success: false, error: resolved.error };
    const item = resolved.item;
    if (item.source !== 'uia') {
      return { success: false, error: `${action} 需要 UI Automation 元素引用（@eN）；当前引用 ${item.ref} 来自 OCR，可改用 ui_click 点击或 gui_key 操作。` };
    }
    const rdp = this._rdp();
    if (!rdp) return { success: false, error: `${action} 需要在 Windows agent-rdp 会话中使用` };
    this.stats.refActions += 1;
    const res = await rdp.command(['automate', action, item.ref, ...extra]);
    if (!res || !res.success) return { success: false, error: redactString((res && res.error) || `${action} 执行失败`) };
    return { success: true, ref: item.ref, target: this._describeItem(item), action: `uia-${action}` };
  }

  async uiToggle(args = {}, opts = {}) {
    const extra = [];
    if (args.state === 'on' || args.state === true) extra.push('--state', 'on');
    else if (args.state === 'off' || args.state === false) extra.push('--state', 'off');
    return this._uiaAction('toggle', args, opts, extra);
  }

  async uiSelect(args = {}, opts = {}) {
    const extra = [];
    if (args.item) extra.push('--item', String(args.item));
    return this._uiaAction('select', args, opts, extra);
  }

  async uiExpand(args = {}, opts = {}) {
    return this._uiaAction('expand', args, opts);
  }

  async uiWindows(args = {}, opts = {}) {
    const rdp = this._rdp();
    if (!rdp) return { success: false, error: '窗口列表仅支持 Windows agent-rdp 会话' };
    const res = await rdp.command(['automate', 'window', 'list']);
    if (!res || !res.success) return { success: false, error: redactString((res && res.error) || '获取窗口列表失败') };
    const windows = Array.isArray(res.data && res.data.windows) ? res.data.windows : [];
    this.lastWindowList = windows;
    return {
      success: true,
      windows: windows.slice(0, 50),
      summary: windows
        .slice(0, 50)
        .map((w, i) => `${i + 1}. "${w.title || ''}"${w.process_name ? ` (${w.process_name})` : ''}${w.process_id ? ` pid=${w.process_id}` : ''}`)
        .join('\n') || '（没有枚举到可见窗口）',
    };
  }

  async uiFocusWindow(args = {}, opts = {}) {
    const selector = String(args.selector || args.title || '').trim();
    if (!selector) return { success: false, error: '需要提供窗口 selector 或 title' };
    const rdp = this._rdp();
    if (!rdp) return { success: false, error: '窗口操作仅支持 Windows agent-rdp 会话' };
    const res = await rdp.command(['automate', 'window', 'focus', selector]);
    if (!res || !res.success) return { success: false, error: redactString((res && res.error) || '切换窗口失败') };
    return { success: true, selector };
  }

  async guiInspect(args = {}, opts = {}) {
    if (!this.gui) return { success: false, error: '当前会话没有可用的远程桌面画面' };
    let region = null;
    if (args.ref) {
      const resolved = this._resolveRef(args.ref);
      if (!resolved.ok) return { success: false, error: resolved.error };
      region = resolved.item.bounds;
    } else if (Number.isFinite(Number(args.x)) && Number.isFinite(Number(args.y)) && Number(args.width) > 0 && Number(args.height) > 0) {
      region = { x: Number(args.x), y: Number(args.y), width: Number(args.width), height: Number(args.height) };
    }
    if (!region) return { success: false, error: '需要提供 ref 或 x/y/width/height 区域（远程桌面像素）' };
    const res = await this.gui.invoke('gui_inspect', { ...region, scale: args.scale }, opts);
    if (!res || !res.success) return { success: false, error: (res && res.error) || '局部放大失败' };
    return { ...res, shotKind: 'crop', region };
  }

  async uiWait(args = {}, opts = {}) {
    const signal = opts && opts.signal;
    const condition = String(args.condition || '').trim().toLowerCase();
    const timeoutMs = Math.min(120000, Math.max(500, Number.parseInt(args.timeout_ms, 10) || 15000));
    const pollMs = Math.min(2000, Math.max(250, Number.parseInt(args.poll_ms, 10) || 700));
    const deadline = Date.now() + timeoutMs;
    if (condition === 'time' || condition === 'sleep') {
      const ms = Math.min(15000, Math.max(0, Number(args.ms != null ? args.ms : timeoutMs) || 0));
      await sleepAbortable(ms, signal);
      return { success: true, condition: 'time', waitedMs: ms };
    }
    if (condition === 'text') {
      const rdp = this._rdp();
      if (!rdp) return { success: false, error: '文本等待需要 Windows agent-rdp 本地 OCR 会话' };
      const text = String(args.text || '').trim();
      if (!text) return { success: false, error: 'condition=text 需要提供 text' };
      let last = [];
      while (Date.now() < deadline) {
        const res = await rdp.command(['locate', text, ...(args.pattern ? ['--pattern'] : [])]);
        if (res && res.success) {
          last = Array.isArray(res.data && res.data.matches) ? res.data.matches : [];
          if (last.length) {
            const matches = this._setOcrMatches(last);
            const shot = await this._annotatedScreenshot(
              { annotations: matches.map((m) => ({ ref: m.ref, label: m.text, ...m.bounds })) },
              opts
            );
            const out = {
              success: true,
              condition: 'text',
              text,
              matches: matches.map((m) => ({ ref: m.ref, text: m.text, center: m.center, bounds: m.bounds })),
            };
            if (shot && shot.success) {
              Object.assign(out, {
                image: shot.image,
                remoteWidth: shot.remoteWidth,
                remoteHeight: shot.remoteHeight,
                imageWidth: shot.imageWidth,
                imageHeight: shot.imageHeight,
                format: shot.format,
                shotKind: 'full',
                annotated: true,
              });
            }
            return out;
          }
        }
        try {
          await sleepAbortable(Math.min(pollMs, Math.max(0, deadline - Date.now())), signal);
        } catch (err) {
          return { success: false, error: err.message || '任务已取消' };
        }
      }
      return { success: false, timedOut: true, error: `等待文本 "${text}" 超时（${Math.round(timeoutMs / 1000)} 秒）` };
    }
    if (condition === 'element') {
      const selector = String(args.selector || args.ref || '').trim();
      if (!selector) return { success: false, error: 'condition=element 需要提供 selector（如 @e5、#id、名称）' };
      const rdp = this._rdp();
      if (!rdp) return { success: false, error: '元素等待需要 Windows agent-rdp 会话' };
      const res = await rdp.command([
        'automate',
        'wait-for',
        selector,
        '--timeout',
        String(timeoutMs),
        '--state',
        String(args.state || 'visible'),
      ]);
      if (!res || !res.success) return { success: false, error: redactString((res && res.error) || '等待元素失败') };
      return { success: true, condition: 'element', selector, state: args.state || 'visible' };
    }
    if (condition === 'stable' || condition === 'change') {
      if (!this.gui) return { success: false, error: '画面等待需要可用的远程桌面' };
      let baseline = '';
      if (condition === 'change') {
        const first = await this.gui.invoke('gui_screenshot', { fresh: true }, opts);
        if (!first || !first.success) return { success: false, error: (first && first.error) || '无法获取初始画面' };
        baseline = hashImage(first.image);
      }
      const stableMs = Math.min(3000, Math.max(150, Number.parseInt(args.min_stable_ms, 10) || 500));
      let lastHash = baseline;
      let stableSince = 0;
      let lastShot = null;
      while (Date.now() < deadline) {
        try {
          await sleepAbortable(pollMs, signal);
        } catch (err) {
          return { success: false, error: err.message || '任务已取消' };
        }
        const shot = await this.gui.invoke('gui_screenshot', { fresh: true }, opts);
        if (!shot || !shot.success) continue;
        const h = hashImage(shot.image);
        lastShot = shot;
        if (condition === 'change') {
          if (baseline && h && h !== baseline) {
            return {
              success: true,
              condition: 'change',
              changed: true,
              image: shot.image,
              remoteWidth: shot.remoteWidth,
              remoteHeight: shot.remoteHeight,
              imageWidth: shot.imageWidth,
              imageHeight: shot.imageHeight,
              format: shot.format,
              shotKind: 'full',
            };
          }
          continue;
        }
        if (h && h === lastHash) {
          if (!stableSince) stableSince = Date.now();
          if (Date.now() - stableSince >= stableMs) {
            const out = { success: true, condition: 'stable', stableMs };
            if (lastShot) {
              Object.assign(out, {
                image: lastShot.image,
                remoteWidth: lastShot.remoteWidth,
                remoteHeight: lastShot.remoteHeight,
                imageWidth: lastShot.imageWidth,
                imageHeight: lastShot.imageHeight,
                format: lastShot.format,
                shotKind: 'full',
              });
            }
            return out;
          }
        } else {
          lastHash = h;
          stableSince = 0;
        }
      }
      return { success: false, timedOut: true, error: `等待画面${condition === 'stable' ? '稳定' : '变化'}超时（${Math.round(timeoutMs / 1000)} 秒）` };
    }
    return { success: false, error: `未知等待条件：${condition || '(空)'}。支持 text / stable / change / element / time` };
  }
}

module.exports = { SessionHarness, parseSnapshotData, formatElementsSummary, hashImage, sleepAbortable };
