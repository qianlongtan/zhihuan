/**
 * AI 问答面板（右侧面板第三个 tab）。
 *  - 上下文优先取划词原文；为空则取当前页整页文本（截 30000 字）；再没有就发空 context；
 *  - SSE 手工解析（EventSource 不支持 POST），逐字追加，AbortController 可取消；
 *  - 回答做轻量 Markdown（**加粗** / `行内代码` / 换行），先整体 escape 再拼自家标签，
 *    绝不把未转义文本塞进 innerHTML；
 *  - 当前服务商 chat=false 时整块降级为说明，切换服务商后实时刷新。
 */
import { toast } from './toast.js?v=2026-11-30.5';
import { esc, streamSSE } from './common.js?v=2026-11-30.5';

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
    this.ctxMode = 'auto';   // auto（选中优先，退回当前页）| page | doc
    this._docCache = null;   // 全文文本（截断后）
    this._docRef = null;     // 缓存对应的 doc 实例，换文档即失效
    this._docTrunc = false;
    this._docLoading = false;

    this.el = {
      pane: $('chatPane'),
      unsupported: $('chatUnsupported'),
      body: $('chatBody'),
      ctxText: $('chatCtxText'),
      ctxBtns: [...document.querySelectorAll('#ctxSeg .ctx-btn')],
      msgs: $('chatMsgs'),
      input: $('chatInput'),
      send: $('chatSend'),
      cancel: $('chatCancel'),
      status: $('chatStatus'),
    };

    $('btnChatSettings').addEventListener('click', () => this.openSettings?.());
    for (const b of this.el.ctxBtns) {
      b.addEventListener('click', () => this.setMode(b.dataset.mode));
    }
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
    if (this._docRef && this._docRef !== this.view.doc) {
      this._docCache = null;
      this._docRef = null;
      this._docTrunc = false;
    }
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

  setMode(mode) {
    if (!['auto', 'page', 'doc'].includes(mode)) return;
    this.ctxMode = mode;
    if (mode === 'doc' && (!this._docCache || this._docRef !== this.view.doc)) this._loadDoc();
    this._renderCtx();
  }

  _renderCtx() {
    const mode = this.ctxMode || 'auto';
    for (const b of this.el.ctxBtns) b.classList.toggle('active', b.dataset.mode === mode);

    const page = this.view.current;
    let text;
    if (!this.view.doc) {
      text = '未打开文档 · 回答基于模型自身知识';
    } else if (mode === 'doc') {
      text = this._docLoading ? '全文 · 读取中…'
        : this._docCache ? `全文 · ${this._docCache.length} 字${this._docTrunc ? '（已截断）' : ''}`
        : '全文 · 待读取';
    } else if (mode === 'page') {
      text = `当前页 · 第 ${page} 页 · 整页`;
    } else if (this.panel.srcText) {
      const p = this.panel.srcPageNo || page;
      text = this.panel.lastPayload?.wholePage
        ? `第 ${p} 页 · 整页`
        : `第 ${p} 页 · 选中文本 ${this.panel.srcText.length} 字`;
    } else {
      text = `无选中 · 第 ${page} 页 · 整页`;
    }
    this.el.ctxText.textContent = text;
  }

  async _rawPageText(n) {
    try {
      return String(await this.view.getPageText(n) || '').trim();
    } catch (err) {
      console.warn(`[chat] 读取第 ${n} 页文本失败：`, err);
      return '';
    }
  }

  async _pageText(n) {
    return (await this._rawPageText(n)).slice(0, CTX_LIMIT);
  }

  /** 拼接全文；凑够上限即停，避免上百页文档白读 */
  async _loadDoc() {
    const doc = this.view.doc;
    if (!doc) return '';
    if (this._docRef === doc && this._docCache != null) return this._docCache;

    this._docLoading = true;
    this._renderCtx();
    const parts = [];
    let total = 0;
    for (let i = 1; i <= doc.numPages && total <= CTX_LIMIT + 2000; i++) {
      const t = await this._rawPageText(i);
      if (t) { parts.push(t); total += t.length; }
    }
    if (this.view.doc !== doc) { this._docLoading = false; return ''; } // 读取期间换了文档

    const all = parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
    this._docTrunc = all.length > CTX_LIMIT;
    this._docCache = all.slice(0, CTX_LIMIT);
    this._docRef = doc;
    this._docLoading = false;
    this._renderCtx();
    return this._docCache;
  }

  /** 问答上下文：全文 / 当前页 / 自动（选中优先，退回当前页） */
  async _context() {
    if (this.ctxMode === 'doc') return (await this._loadDoc()) || '';
    if (this.ctxMode === 'page') return this._pageText(this.view.current);
    if (this.panel.srcText) return this.panel.srcText;
    return this._pageText(this.view.current);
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

      await streamSSE('/api/chat/stream', { context, question: q }, { signal: ac.signal, onEvent: handle });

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

  /** 换文献时调用：中断在途回答，清空历史与全文缓存，只留首条欢迎语 */
  reset() {
    this.cancel();
    this._setBusy(false);
    this._docCache = null;
    this._docRef = null;
    this._docTrunc = false;
    this._docLoading = false;
    this._stick = true;
    this.el.input.value = '';
    this.el.msgs.textContent = '';
    this._addAssistant(WELCOME, { welcome: true });
    this._renderCtx();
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
