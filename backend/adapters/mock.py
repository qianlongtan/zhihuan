"""离线示例适配器：不需要任何密钥，用于验证界面。"""
from __future__ import annotations

import asyncio
from typing import AsyncIterator

from .base import BaseAdapter, build_prompt

class MockAdapter(BaseAdapter):
    async def translate(self, text: str, src: str, tgt: str) -> str:
        await asyncio.sleep(0.25)
        head = text.strip().replace("\n", " ")[:80]
        return (
            f"【离线示例 · 未调用真实接口】\n"
            f"这段文字会被发往所选厂商翻译。当前示例返回的是占位内容：\n"
            f"「{head}{'…' if len(text.strip()) > 80 else ''}」\n"
            f"请到右上角「设置」里选择一个服务商并填入密钥。"
        )

    async def stream(self, text: str, src: str, tgt: str) -> AsyncIterator[str]:
        out = await self.translate(text, src, tgt)
        for i in range(0, len(out), 6):
            yield out[i:i + 6]
            await asyncio.sleep(0.02)

    # ---------- AI 问答 ----------
    async def chat(self, context: str, question: str) -> str:
        await asyncio.sleep(0.25)
        q = (question or "").strip() or "（未填写问题）"
        ctx = (context or "").strip()
        if ctx:
            ctx = ctx[:200] + ("…" if len(ctx) > 200 else "")
        return (
            f"【离线示例 · 未调用真实接口】\n\n"
            f"你问的是：{q}\n\n"
            f"当前选中的原文：{ctx or '（无，未选中任何内容）'}\n\n"
            f"切换到真实服务商后，这里会给出基于文献内容的回答。"
        )

    async def stream_chat(self, context: str, question: str) -> AsyncIterator[str]:
        out = await self.chat(context, question)
        for i in range(0, len(out), 6):
            yield out[i:i + 6]
            await asyncio.sleep(0.02)
