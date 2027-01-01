/**
 * 输入翻译面板：独立标签页里的手动输入 → 流式翻译视图。
 * 与 PDF 划词翻译（TranslatePanel）完全分开，互不覆盖原文与译文。
 */
import { ICONS } from './icons.js?v=2027-01-01.2';
import { toast } from './toast.js?v=2027-01-01.2';
import { esc, streamSSE } from './common.js?v=2027-01-01.2';

const $ = (id) => document.getElementById(id);
const MAX_TEXT = 20000; // 与后端 MAX_TEXT 一致
const AUTO_DELAY = 450;  // 停止输入后自动翻译的防抖时间（毫秒）

export class InputPane {
  constructor({ openSettings } = {}) {
    this.el = {
      pane: $('inputPane'),
      text: $('ipText'), send: $('ipSend'), clearInput: $('ipClearInput'),
      status: $('ipStatus'), main: $('ipMain'),
      phIdle: $('ipPhIdle'), phLoading: $('ipPhLoading'),
      errBox: $('ipErrBox'), errMsg: $('ipErrMsg'), btnRetry: $('ipRetry'),
      mockNote: $('ipMockNote'), mockGoSettings: $('ipMockGoSettings'),
      result: $('ipResult'), resultText: $('ipResultText'), caret: $('ipCaret'),
      footMeta: $('ipFootMeta'),
      btnCopy: $('ipCopy'), btnRetrans: $('ipRetrans'), btnClearOut: $('ipClearOut'),
      btnClear: $('ipClear'),
    };

    this.abort = null;
    this.gen = 0;              // 请求代号，旧流式响应不得再写入结果框
    this.srcText = '';
    this.outText = '';
    this.meta = null;          // {provider, model, cached, ms}
    this.providerNames = {};   // id -> 显示名（由 app 注入）
    this.sourceLang = 'auto';
    this.targetLang = 'zh';
    this.state = 'idle';       // idle | loading | streaming | done | error
    this.lastPayload = null;   // 上一次翻译请求（重试用）
    this.userScrolled = false; // 用户手动滚动过则不再自动回顶
    this._autoTimer = null;    // 输入防抖定时器（自动翻译）
    this._composing = false;   // 输入法组词中不触发自动翻译
    this._autoScrollEl = this.el.main;
    this._autoScrollEl.addEventListener('scroll', () => {
      if (this._programmaticScroll) return;
      this.userScrolled = true;
    }, { passive: true });

    // Enter 翻译、Shift+Enter 换行（与问答输入框一致）
    const inputEl = this.el.text;
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.translate(inputEl.value);
      }
      e.stopPropagation(); // 别把输入当成应用级快捷键
    });
    // 输入即自动翻译：停止输入短暂停顿后自动发送，不需要再按翻译
    inputEl.addEventListener('compositionstart', () => {
      this._composing = true;
      this._cancelAuto();
    });
    inputEl.addEventListener('compositionend', () => {
      this._composing = false;
      this._scheduleAuto();
    });
    inputEl.addEventListener('input', (e) => {
      if (this._composing || e.isComposing) return;
      this._scheduleAuto();
    });
    this.el.send.addEventListener('click', () => this.translate(inputEl.value));
    this.el.clearInput.addEventListener('click', () => this.clearInput());
    this.el.btnCopy.addEventListener('click', () => this.copy());
    this.el.btnRetrans.addEventListener('click', () => this.retranslate());
    this.el.btnClearOut.addEventListener('click', () => this.clearOutput());
    this.el.btnClear.addEventListener('click', () => this.clear());
    this.el.btnRetry.addEventListener('click', () => this.retranslate());
    this.el.mockGoSettings?.addEventListener('click', (e) => {
      e.preventDefault();
      openSettings?.();
    });
  }

  focus() { this.el.text?.focus(); }

  setMockNote(show) { this.el.mockNote.hidden = !show; }

  /** 是否需要在新译文出现时滚回顶部 */
  _maybeScrollTop() {
    if (this.userScrolled) return;
    this._programmaticScroll = true;
    this._autoScrollEl.scrollTop = 0;
    requestAnimationFrame(() => { this._programmaticScroll = false; });
  }

  // ─────────────────────────── 状态展示

  _show(what) {
    const { phIdle, phLoading, errBox, result } = this.el;
    phIdle.hidden = what !== 'idle';
    phLoading.hidden = what !== 'loading';
    errBox.hidden = what !== 'error';
    result.hidden = !(what === 'result');
  }

  _setStatus(html) {
    if (!html) { this.el.status.hidden = true; this.el.status.innerHTML = ''; return; }
    this.el.status.hidden = false;
    this.el.status.innerHTML = html;
  }

  _setFootMeta(txt) { this.el.footMeta.textContent = txt || ''; }

  // ─────────────────────────── 翻译请求

  _cancelAuto() {
    if (this._autoTimer) {
      clearTimeout(this._autoTimer);
      this._autoTimer = null;
    }
  }

  /** 输入变化后：清空则复位；有内容则防抖自动翻译（Enter/按钮仍可立即翻译） */
  _scheduleAuto() {
    this._cancelAuto();
    const t = this.el.text.value.replace(/\r\n?/g, '\n').trim();
    if (!t) { this._reset(true); return; }
    // 文字变了：立即作废上一段在途请求，避免旧译文继续写入
    if (this.abort || this.state === 'loading' || this.state === 'streaming') {
      this.abort?.abort();
      this.abort = null;
      this.gen++;
    }
    if (t === this.lastPayload?.text && this.state === 'done') return; // 内容没变，不重复请求
    this._autoTimer = setTimeout(() => {
      this._autoTimer = null;
      if (this._composing) return;
      const cur = this.el.text.value.replace(/\r\n?/g, '\n').trim();
      if (!cur) { this._reset(true); return; }
      this.translate(cur, { auto: true });
    }, AUTO_DELAY);
  }

  /** 翻译输入框文字：校验后送进独立流式状态机 */
  translate(text, { noCache = false, auto = false } = {}) {
    this._cancelAuto();
    const t = String(text ?? '').replace(/\r\n?/g, '\n').trim();
    if (!t) {
      if (!auto) toast('请输入要翻译的文字', 'info');
      return false;
    }
    if (t.length > MAX_TEXT) {
      toast(`输入太长：最多 ${MAX_TEXT} 字符（当前 ${t.length}）`, 'error', 4000);
      return false;
    }

    this.srcText = t;
    this.userScrolled = false;
    this.outText = '';
    this.meta = null;
    this.lastPayload = { text: t };
    this.el.resultText.textContent = '';
    this.el.caret.hidden = true;
    this._setStatus('');
    this._setFootMeta('');
    this.el.btnCopy.disabled = true;
    this.el.btnClearOut.disabled = true;
    this.el.btnRetrans.disabled = true;
    this.el.btnClear.disabled = true;

    this._start(t, noCache);
    return true;
  }

  clearInput() {
    this._cancelAuto();
    this.el.text.value = '';
    this._reset(true);
    this.el.text.focus();
  }

  retranslate() {
    this._cancelAuto();
    if (!this.lastPayload) return;
    this._start(this.lastPayload.text, true);
  }

  _start(text, noCache) {
    this._cancelAuto();
    this.abort?.abort();
    const ac = new AbortController();
    this.abort = ac;
    // 代号：每次重译自增。旧流式请求即便还有残余 chunk 到达，也不会再写进结果框。
    const gen = ++this.gen;

    // 重译/换服务商/换语言时先清空上一次结果，避免新译文追加在旧译文后面
    this.outText = '';
    this.el.resultText.textContent = '';
    this.el.caret.hidden = true;
    this.el.btnClearOut.disabled = true;

    this.state = 'loading';
    this._show('loading');
    this._setStatus(
      `<span class="status-chip streaming"><span class="ic">${ICONS.spinner}</span>翻译中…</span>`
    );
    this._setFootMeta('');
    this.el.errBox.hidden = true;

    const payload = {
      text,
      no_cache: !!noCache,
      source_lang: this.sourceLang || undefined,
      target_lang: this.targetLang || undefined,
    };

    this._stream(payload, ac.signal, gen)
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        if (gen !== this.gen) return;
        this._fail(err?.message || String(err));
      })
      .finally(() => {
        if (this.abort === ac) this.abort = null;
      });
  }

  async _stream(payload, signal, gen) {
    let started = false;
    const stale = () => gen !== this.gen;

    const handle = (obj) => {
      if (stale()) return;
      switch (obj.type) {
        case 'start':
          started = true;
          this.state = 'streaming';
          this._show('result');
          this._maybeScrollTop();
          this.el.caret.hidden = false;
          this.meta = { provider: obj.provider, model: obj.model, cached: !!obj.cached, ms: null };
          this._renderStatus('streaming');
          break;
        case 'delta':
          if (!started) { started = true; this._show('result'); }
          if (this.state !== 'streaming') this.state = 'streaming';
          this.outText += obj.text;
          // 逐字追加：用 textNode 追加比 innerHTML 安全且快
          this.el.resultText.append(document.createTextNode(obj.text));
          break;
        case 'done':
          this.meta = {
            provider: obj.provider, model: obj.model,
            cached: !!obj.cached, ms: obj.ms,
          };
          this.state = 'done';
          this.el.caret.hidden = true;
          this._renderStatus('done');
          this.el.btnCopy.disabled = !this.outText;
          this.el.btnClearOut.disabled = !this.outText;
          this.el.btnRetrans.disabled = false;
          this.el.btnClear.disabled = false;
          break;
        case 'error':
          this._fail(obj.message || '未知错误');
          break;
      }
    };

    await streamSSE('/api/translate/stream', payload, { signal, onEvent: handle });
    if (stale()) return;

    if (this.state === 'streaming' || this.state === 'loading') {
      // 流正常结束但没收到 done —— 视为完成
      if (this.outText) {
        this.state = 'done';
        this.el.caret.hidden = true;
        this._renderStatus('done');
        this.el.btnCopy.disabled = false;
        this.el.btnClearOut.disabled = false;
        this.el.btnRetrans.disabled = false;
        this.el.btnClear.disabled = false;
      } else if (this.state === 'loading') {
        this._fail('服务没有返回内容');
      }
    }
  }

  _renderStatus(phase) {
    const m = this.meta || {};
    const provName = (this.providerNames && this.providerNames[m.provider]) || m.provider;
    const prov = m.provider ? `<span class="status-chip">服务 <b>${esc(provName)}</b></span>` : '';
    const model = m.model ? `<span class="status-chip">模型 <b>${esc(m.model)}</b></span>` : '';
    const ms = m.ms != null ? `<span class="status-chip">${(m.ms / 1000).toFixed(2)}s</span>` : '';
    const cache = m.cached
      ? `<span class="status-chip cache-hit">缓存命中</span>`
      : (m.ms != null ? `<span class="status-chip">未命中缓存</span>` : '');
    const stream = phase === 'streaming'
      ? `<span class="status-chip streaming"><span class="ic">${ICONS.spinner}</span>生成中</span>` : '';
    this._setStatus(prov + model + stream + ms + cache);

    const bits = [];
    if (this.srcText) bits.push('手动输入');
    if (phase === 'done') {
      bits.push(this.outText.length + ' 字');
      if (m.cached) bits.push('来自缓存');
    }
    this._setFootMeta(bits.join(' · '));
  }

  _fail(message) {
    // fetch 断流时浏览器给的是英文 "network error"，换成可读文案
    if (message === 'network error' || message === 'Failed to fetch') {
      message = '与本地服务的连接中断（服务可能返回了错误），请重试';
    }
    this.state = 'error';
    this._show('error');
    this.el.caret.hidden = true;
    this.el.errMsg.textContent = message || '翻译失败';
    this._setStatus(`<span class="status-chip" style="color:var(--c-err);border-color:#e8c4c0">翻译失败</span>`);
    this._setFootMeta('可点「重试」再次发送');
    this.el.btnRetrans.disabled = false;
    this.el.btnClear.disabled = false;
    this.el.btnCopy.disabled = !this.outText;
    this.el.btnClearOut.disabled = !this.outText;
  }

  // ─────────────────────────── 操作

  async copy() {
    if (!this.outText) return;
    try {
      await navigator.clipboard.writeText(this.outText);
      toast('译文已复制', 'success');
    } catch {
      // 剪贴板不可用时退化
      const ta = document.createElement('textarea');
      ta.value = this.outText;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('译文已复制', 'success'); }
      catch { toast('复制失败，请手动选择', 'error'); }
      ta.remove();
    }
  }

  /** 只清空译文，保留输入文字；清空后可直接换服务商重新翻译 */
  clearOutput() {
    this._cancelAuto();
    this.abort?.abort();
    this.abort = null;
    this.gen++;                 // 作废所有在途流，避免清空后又冒出新分片
    this.outText = '';
    this.meta = null;
    this.state = 'idle';
    this.el.resultText.textContent = '';
    this.el.caret.hidden = true;
    this.el.btnCopy.disabled = true;
    this.el.btnClearOut.disabled = true;
    this.el.btnRetrans.disabled = !this.lastPayload;
    this._setStatus('');
    if (this.srcText) {
      this._show('result');
      this.el.resultText.textContent = '（译文已清空，可切换服务或点「重新翻译」）';
      this._setFootMeta(`保留输入 ${this.srcText.length} 字`);
    } else {
      this._show('idle');
      this._setFootMeta('');
    }
  }

  /** 复位译文区；keepInput=true 时保留输入框里已有的文字 */
  _reset(keepInput = false) {
    this.abort?.abort();
    this.abort = null;
    this.gen++;
    this.state = 'idle';
    this.srcText = '';
    this.outText = '';
    this.meta = null;
    this.lastPayload = null;
    this.userScrolled = false;
    this.el.resultText.textContent = '';
    if (!keepInput) this.el.text.value = '';
    this._setStatus('');
    this._setFootMeta('');
    this.el.btnCopy.disabled = true;
    this.el.btnClearOut.disabled = true;
    this.el.btnRetrans.disabled = true;
    this.el.btnClear.disabled = true;
    this._show('idle');
  }

  clear() {
    this._cancelAuto();
    this._reset(false);
  }
}
