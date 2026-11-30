// common.js — 各面板共用的小工具，避免同一段代码抄三份。

/** 前端代码版本：界面右下角会显示，用来确认浏览器加载的是不是新文件。 */
export const APP_VERSION = '2026-11-30.5';

/** HTML 转义：任何进 innerHTML 的用户/模型文本都先过这一步。 */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * POST 一个接口并按 SSE 帧回调（后端格式：每帧 `data: {json}\n\n`）。
 * 非 2xx 时把后端 `{detail}` 转成 Error 抛出；中断请传 signal。
 */
export async function streamSSE(url, payload, { signal, onEvent }) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    let detail = '';
    try {
      const j = await res.json();
      detail = j.detail || JSON.stringify(j);
    } catch {
      detail = `HTTP ${res.status}`;
    }
    throw new Error(detail);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });

    let idx;
    while ((idx = buf.search(/\n\n|\r\n\r\n/)) !== -1) {
      const gap = buf.match(/\r?\n\r?\n/)[0];
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + gap.length);
      for (const line of frame.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const json = line.slice(5).trim();
        if (!json) continue;
        try { onEvent(JSON.parse(json)); } catch { /* 跳过坏帧 */ }
      }
    }
  }
}
