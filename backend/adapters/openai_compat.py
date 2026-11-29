"""OpenAI 兼容适配器：智谱 / 讯飞星辰 MaaS / 硅基流动 / 书生端砚 / B站 Index-Translate 等。

子类只需覆盖 `_extra_kwargs()` 注入各家特有的采样参数（如 thinking、chat_template_kwargs）。
"""
from __future__ import annotations

import json
from typing import AsyncIterator

import httpx

from .base import (
    CHAT_SYSTEM,
    BaseAdapter,
    ProviderError,
    build_chat_user,
    build_prompt,
)


class OpenAICompatAdapter(BaseAdapter):
    default_base_url = ""
    extra_headers: dict[str, str] = {}

    def _url(self) -> str:
        base = self.cfg_str("base_url", self.default_base_url).rstrip("/")
        if not base:
            raise ProviderError(f"{self.name}：未填写 Base URL")
        # 允许用户直接粘贴完整的 .../chat/completions
        if base.endswith("/chat/completions"):
            return base
        return base + "/chat/completions"

    def _headers(self) -> dict[str, str]:
        key = self.cfg_str("api_key")
        h = {"Content-Type": "application/json"}
        if key:
            h["Authorization"] = f"Bearer {key}"
        h.update(self.extra_headers)
        return h

    def _extra_kwargs(self) -> dict:
        return {}

    def _require_model(self) -> str:
        model = self.model
        if not model:
            raise ProviderError(f"{self.name}：未填写模型名称")
        return model

    def _payload(self, text: str, src: str, tgt: str, stream: bool) -> dict:
        return {
            "model": self._require_model(),
            "messages": [
                {"role": "system", "content": build_prompt(tgt)},
                {"role": "user", "content": text},
            ],
            "temperature": 0.2,
            "stream": stream,
            **self._extra_kwargs(),
        }

    def _chat_payload(self, context: str, question: str, stream: bool) -> dict:
        return {
            "model": self._require_model(),
            "messages": [
                {"role": "system", "content": CHAT_SYSTEM},
                {"role": "user", "content": build_chat_user(context, question)},
            ],
            "temperature": 0.4,
            "stream": stream,
            **self._extra_kwargs(),
        }

    async def _post(self, payload: dict) -> dict:
        try:
            async with httpx.AsyncClient(timeout=90, trust_env=False) as client:
                r = await client.post(self._url(), json=payload, headers=self._headers())
        except httpx.HTTPError as e:
            raise ProviderError(f"{self.name}：网络请求失败", str(e)) from e
        if r.status_code >= 400:
            raise ProviderError(f"{self.name}：HTTP {r.status_code}", _err_text(r))
        try:
            return r.json()
        except json.JSONDecodeError as e:
            raise ProviderError(f"{self.name}：返回内容无法解析", r.text[:300]) from e

    async def _sse(self, payload: dict) -> AsyncIterator[str]:
        try:
            async with httpx.AsyncClient(timeout=120, trust_env=False) as client:
                async with client.stream(
                    "POST", self._url(), json=payload, headers=self._headers()
                ) as r:
                    if r.status_code >= 400:
                        body = (await r.aread()).decode("utf-8", "ignore")
                        raise ProviderError(f"{self.name}：HTTP {r.status_code}", body[:500])
                    async for line in r.aiter_lines():
                        line = line.strip()
                        if not line or not line.startswith("data:"):
                            continue
                        data = line[5:].strip()
                        if data == "[DONE]":
                            break
                        try:
                            obj = json.loads(data)
                        except json.JSONDecodeError:
                            continue
                        choices = obj.get("choices") or []
                        if not choices:
                            err = obj.get("error")
                            if err:
                                raise ProviderError(f"{self.name}：{err.get('message', err)}")
                            continue
                        delta = (choices[0].get("delta") or {}).get("content")
                        if delta:
                            yield delta
        except httpx.HTTPError as e:
            raise ProviderError(f"{self.name}：网络请求失败", str(e)) from e

    async def translate(self, text: str, src: str, tgt: str) -> str:
        data = await self._post(self._payload(text, src, tgt, False))
        try:
            return data["choices"][0]["message"]["content"].strip()
        except (KeyError, IndexError, TypeError) as e:
            raise ProviderError(f"{self.name}：返回格式异常", str(data)[:500]) from e

    async def stream(self, text: str, src: str, tgt: str) -> AsyncIterator[str]:
        async for piece in self._sse(self._payload(text, src, tgt, True)):
            yield piece

    # ---------- AI 问答 ----------
    async def chat(self, context: str, question: str) -> str:
        data = await self._post(self._chat_payload(context, question, False))
        try:
            return data["choices"][0]["message"]["content"].strip()
        except (KeyError, IndexError, TypeError) as e:
            raise ProviderError(f"{self.name}：返回格式异常", str(data)[:500]) from e

    async def stream_chat(self, context: str, question: str) -> AsyncIterator[str]:
        async for piece in self._sse(self._chat_payload(context, question, True)):
            yield piece


def _err_text(r: httpx.Response) -> str:
    try:
        j = r.json()
        return json.dumps(j, ensure_ascii=False)[:500]
    except Exception:
        return r.text[:500]
