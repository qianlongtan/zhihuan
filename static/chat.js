/**
 * AI 问答面板（右侧面板第三个 tab）。
 *  - 上下文优先取划词原文；为空则取当前页整页文本（截 30000 字）；再没有就发空 context；
 *  - SSE 手工解析（EventSource 不支持 POST），逐字追加，AbortController 可取消；
 *  - 回答做轻量 Markdown（**加粗** / `行内代码` / 换行），先整体 escape 再拼自家标签，
 *    绝不把未转义文本塞进 innerHTML；
 *  - 当前服务商 chat=false 时整块降级为说明，切换服务商后实时刷新。
 */
import { toast } from './toast.js';

const $ = (id) => document.getElementById(id);

/** 整页上下文截断上限 */
const CTX_LIMIT = 30000;

const WELCOME = [
  '你好，我是**知幻问答**，可以围绕当前文献回答问题，比如：',
  '',
  '- 「这段话是什么意思」',
  '- 「作者用了什么方法」',
  '- 「术语 attention 是什么」',
  '',
  '先在左侧选中一段文字（不选则按当前整页作答），再在下面输入问题。',
].join('\n');

export class ChatPane {
  /**
   * @param {{panel:object, view:object, state:object, openSettings:Function}} deps
   */
  constructor({ panel, view, state, openSettings }) {
    this.panel = panel;
    this.view = view;
    this.state = state;
    this.openSettings = openSettings;

    this.busy = false;
    this.abort = null;
    this.supported = true;
    this._stick = true; // 消息列表是否贴底（用户上翻则暂停自动跟随）

    this.el = {
      pane: $('chatPane'),
      unsupported: $('chatUnsupported'),
      body: $('chatBody'),
      ctxText: $('chatCtxText'),
      msgs: $('chatMsgs'),
      input: $('chatInput'),
      send: $('chatSend'),
      cancel: $('chatCancel'),
      status: $('chatStatus'),
    };

    $('btnChatSettings').addEventListener('click', () => this.openSettings?.());
    this.el.send.addEventListener('click', () => this.send());
    this.el.cancel.addEventListener('click', () => this.cancel());
    this.el.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.send();
      }
      e.stopPropagation(); // 别把输入当成应用级快捷键
    });
    this.el.msgs.addEventListener('scroll', () => {
      this._stick = this._nearBottom();
    }, { passive: true });

    // 首条进入即有欢迎语（助手消息，不是用户消息）
    this._addAssistant(WELCOME, { welcome: true });
  }

  // ─────────────────────────── 视图切换 / 状态刷新

  /** 切到问答 tab 时调用 */
  show() {
    this.refresh();
    this._scroll(true);
    if (this.supported) this.el.input.focus();
  }

  /** 服务商 / 原文 / 页码变化后调用，实时刷新能力与上下文提示 */
  refresh() {
    this._renderCapability();
    this._renderCtx();
  }

  _renderCapability() {
    const active = this.state.settings?.active;
    const p = this.state.meta?.providers?.find((x) => x.id === active);
    const supported = !(p && p.chat === false);
    if (!supported && this.busy) this.cancel(); // 切到不支持的服务商时中断生成
    this.supported = supported;
    this.el.unsupported.hidden = supported;
    this.el.body.hidden = !supported;
  }

  _renderCtx() {
    let text;
    if (!this.view.doc) {
      text = '未打开文档 · 回答基于模型自身知识';
    } else if (this.panel.srcText) {
      const page = this.panel.srcPageNo || this.view.current;
      text = this.panel.lastPayload?.wholePage
        ? `第 ${page} 页 · 整页`
        : `第 ${page} 页 · 选中文本 ${this.panel.srcText.length} 字`;
    } else {
      text = `第 ${this.view.current} 页 · 整页`;
    }
    this.el.ctxText.textContent = text;
  }

  /** 问答上下文：划词原文 > 当前页整页（截断） > 空 */
  async _context() {
    if (this.panel.srcText) return this.panel.srcText;
    try {
      const t = await this.view.getPageText(this.view.current);
      const s = String(t || '').trim();
      if (s) return s.slice(0, CTX_LIMIT);
    } catch (err) {
      console.warn('[chat] 读取整页文本失败：', err);
    }
    return '';
  }

  // ─────────────────────────── 发送

  async send() {
    if (this.busy || !this.supported) return;
    const q = this.el.input.value.trim();
    if (!q) return;

    this.el.input.value = '';
    this._setBusy(true);

    this._addUser(q);
    const bot = this._addAssistant('');
    let raw = '';

    const ac = new AbortController();
    this.abort = ac;

    try {
      this._renderCtx();
      const context = await this._context();

      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context, question: q }),
        signal: ac.signal,
      });
      if (!res.ok) {
        let detail = '';
        try {
          const j = await res.json();
          detail = j.detail || JSON.stringify(j);
        } catch { detail = `HTTP ${res.status}`; }
        throw new Error(detail);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let failed = false;

      const handle = (obj) => {
        switch (obj.type) {
          case 'start':
            break;
          case 'delta':
            raw += obj.text || '';
            bot.set(raw);
            this._scroll();
            break;
          case 'done':
            bot.done(obj);
            break;
          case 'error':
            failed = true;
            bot.fail(obj.message || '未知错误');
            break;
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        // SSE 帧以空行分隔：每行 `data: {json}\n\n`
        while ((idx = buf.search(/\n\n|\r\n\r\n/)) !== -1) {
          const m = buf.match(/\r?\n\r?\n/);
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + m[0].length);
          for (const line of frame.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            const json = line.slice(5).trim();
            if (!json) continue;
            try { handle(JSON.parse(json)); } catch { /* 跳过坏帧 */ }
          }
        }
      }

      // 流正常结束但没收到 done/error：有内容视为完成，没内容报错
      if (!failed && !bot.finished) {
        if (raw) bot.done(null);
        else bot.fail('服务没有返回内容');
      }
    } catch (err) {
      // 是否用户点了取消，只看 signal（网络层的 AbortError 不能当成用户取消）
      if (ac.signal.aborted) {
        if (raw) bot.stop();
        else bot.el.remove(); // 还没吐字就取消：把气泡撤掉
        toast('已取消生成', 'info');
      } else {
        const netLike = err?.message === 'network error'
          || err?.message === 'Failed to fetch'
          || err?.name === 'AbortError';
        const msg = netLike
          ? '与本地服务的连接中断，请重试'
          : (err?.message || String(err));
        bot.fail(msg);
      }
    } finally {
      if (this.abort === ac) this.abort = null;
      this._setBusy(false);
      this._scroll(true);
    }
  }

  cancel() {
    if (!this.abort) return;
    this.abort.abort();
    this.abort = null;
  }

  _setBusy(b) {
    this.busy = b;
    this.el.input.disabled = b;
    this.el.send.disabled = b;
    this.el.status.hidden = !b;
    this.el.cancel.hidden = !b;
    if (!b && this.supported) this.el.input.focus();
  }

  // ─────────────────────────── 消息气泡

  _addUser(text) {
    const m = this._bubble('user');
    m.body.textContent = text; // textContent 天然转义
    this._scroll(true);
    return m;
  }

  _addAssistant(text, { welcome = false } = {}) {
    const m = this._bubble('assistant');
    if (welcome) m.el.classList.add('welcome');
    m.raw = text || '';
    m.set(m.raw);
    this._scroll(true);
    return m;
  }

  _bubble(role) {
    const el = document.createElement('div');
    el.className = `msg ${role}`;

    const body = document.createElement('div');
    body.className = 'msg-body';

    const foot = document.createElement('div');
    foot.className = 'msg-foot';

    el.append(body, foot);
    this.el.msgs.appendChild(el);

    const self = {
      el, body, foot,
      raw: '',
      finished: false,
      /** 流式追加后的整体重渲染（内容已 escape） */
      set(text) {
        self.raw = text;
        body.innerHTML = renderMd(text);
      },
      /** 有正文就给复制按钮，最后按内容决定脚注显隐 */
      _showFoot() {
        if (self.raw && !foot.querySelector('.msg-copy')) {
          const copy = document.createElement('button');
          copy.type = 'button';
          copy.className = 'msg-copy';
          copy.textContent = '复制';
          copy.addEventListener('click', () => copyText(self.raw));
          foot.prepend(copy);
        }
        foot.hidden = !foot.childNodes.length;
      },
      /** 生成完成：显示复制按钮与元信息 */
      done(meta) {
        if (self.finished) return;
        self.finished = true;
        if (meta?.model || meta?.ms != null) {
          const bits = [];
          if (meta.model) bits.push(String(meta.model));
          if (meta.ms != null) bits.push((meta.ms / 1000).toFixed(1) + 's');
          const info = document.createElement('span');
          info.className = 'msg-meta';
          info.textContent = bits.join(' · ');
          foot.appendChild(info);
        }
        self._showFoot();
        self._err = null;
      },
      /** 业务/网络错误：已有内容则追加一行，没有就整块红字 */
      fail(message) {
        self.finished = true;
        if (self.raw) {
          if (self._err) { self._err.textContent = message; }
          else {
            const e = document.createElement('div');
            e.className = 'msg-err';
            e.textContent = message; // textContent：不经过 HTML 解析
            body.appendChild(e);
            self._err = e;
          }
        } else {
          el.classList.add('err');
          body.textContent = message;
        }
        self._showFoot();
      },
      /** 用户中途取消但已有部分回答 */
      stop() {
        self.finished = true;
        const e = document.createElement('div');
        e.className = 'msg-stop';
        e.textContent = '已停止生成';
        body.appendChild(e);
        self._showFoot();
      },
    };
    self.set(self.raw);
    foot.hidden = true;
    return self;
  }

  // ─────────────────────────── 滚动

  _nearBottom() {
    const m = this.el.msgs;
    return m.scrollHeight - m.scrollTop - m.clientHeight < 60;
  }

  _scroll(force) {
    if (!force && !this._stick) return;
    const m = this.el.msgs;
    m.scrollTop = m.scrollHeight;
  }
}

// ─────────────────────────── 工具

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * 轻量 Markdown：**加粗** / `行内代码` / 换行 / 「- 」列表行。
 * 关键：先把整段 escape，再在转义后的字符串上替换，插入的标签全部是我们自己写的，
 * 因此未转义文本永远进不了 innerHTML。
 */
function renderMd(src) {
  return esc(src).split('\n').map((line) => {
    let h = line
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
    if (h.startsWith('- ')) h = `<span class="md-li">${h.slice(2)}</span>`;
    return h;
  }).join('<br>');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('回答已复制', 'success');
  } catch {
    toast('复制失败，请手动选择文本', 'error');
  }
}
