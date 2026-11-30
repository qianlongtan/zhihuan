"""知幻 · PDF 划词翻译 —— 本地后端（Starlette，无 pydantic 依赖）。"""
from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

from starlette.applications import Starlette
from starlette.exceptions import HTTPException
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, StreamingResponse
from starlette.middleware import Middleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from . import cache
from .adapters import NAMES, build
from .adapters.base import ProviderError
from .config import (
    LANG_NAMES,
    PROVIDER_MAP,
    PROVIDERS,
    RESOURCE_DIR,
    SOURCE_LANGS,
    TARGET_LANGS,
    load_settings,
    merge_settings,
    public_settings,
    save_settings,
    validate_provider,
)
from .textprep import clean_text

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = Path(RESOURCE_DIR) / "static"

MAX_TEXT = 20000
MAX_CONTEXT = 30000
MAX_QUESTION = 4000


async def _json(request: Request) -> dict:
    """读 JSON 请求体；空体当 {}，非对象直接 400。"""
    raw = await request.body()
    if not raw.strip():
        return {}
    try:
        data = json.loads(raw)
    except Exception:
        raise HTTPException(400, "请求体不是合法 JSON")
    if not isinstance(data, dict):
        raise HTTPException(400, "请求体必须是 JSON 对象")
    return data


def _opt_str(data: dict, key: str) -> str | None:
    v = data.get(key)
    return v if isinstance(v, str) and v else None


# ---------------------------------------------------------------- 元数据 / 设置

async def meta(request: Request):
    return JSONResponse({
        "providers": PROVIDERS,
        "languages": [{"code": c, "name": n} for c, n in LANG_NAMES.items()],
        "source_langs": SOURCE_LANGS,
        "target_langs": TARGET_LANGS,
        "version": "1.0.0",
    })


async def get_settings(request: Request):
    return JSONResponse(public_settings(load_settings()))


async def post_settings(request: Request):
    body = await _json(request)
    patch = {k: body[k] for k in ("active", "source_lang", "target_lang", "providers")
             if body.get(k) is not None}
    current = load_settings()
    merged = merge_settings(current, patch)
    if merged["active"] != "mock":
        try:
            validate_provider(merged["active"], merged)
        except ValueError as e:
            raise HTTPException(400, str(e))
    save_settings(merged)
    return JSONResponse(public_settings(merged))


async def health(request: Request):
    s = load_settings()
    return JSONResponse({
        "ok": True,
        "active": s["active"],
        "active_name": NAMES.get(s["active"], s["active"]),
        "cache": cache.stats(),
    })


# ---------------------------------------------------------------- 设置项测试

def _cfg_with_override(pid: str, values: dict | None) -> dict:
    current = load_settings()
    if not values:
        return current
    return merge_settings(current, {"providers": {pid: values}})


async def test_provider(request: Request):
    pid = request.path_params["pid"]
    if pid not in PROVIDER_MAP:
        raise HTTPException(404, "未知服务商")
    body = await _json(request)
    values = body.get("values") if isinstance(body.get("values"), dict) else None
    s = _cfg_with_override(pid, values)
    adapter = build(pid, s)
    started = time.time()
    try:
        sample = await asyncio.wait_for(adapter.test(), timeout=75)
        return JSONResponse({
            "ok": True,
            "ms": int((time.time() - started) * 1000),
            "sample": sample[:300],
        })
    except asyncio.TimeoutError:
        return JSONResponse({"ok": False, "message": "请求超时（75s）"})
    except ProviderError as e:
        return JSONResponse({
            "ok": False,
            "message": e.message,
            "detail": (e.detail or "")[:500],
        })
    except ValueError as e:
        return JSONResponse({"ok": False, "message": str(e)})
    except Exception as e:  # 兜底，避免前端拿不到可读错误
        return JSONResponse({"ok": False, "message": f"{type(e).__name__}: {e}"[:300]})


# ---------------------------------------------------------------- 翻译

def _resolve(provider: str | None, source_lang: str | None,
             target_lang: str | None, text: str):
    s = load_settings()
    pid = provider or s["active"]
    if pid not in PROVIDER_MAP:
        raise HTTPException(400, f"未知服务商：{pid}")
    if pid != "mock":
        try:
            validate_provider(pid, s)
        except ValueError as e:
            raise HTTPException(400, str(e))
    src = source_lang or s["source_lang"]
    tgt = target_lang or s["target_lang"]
    cleaned = clean_text(text)
    if not cleaned:
        raise HTTPException(400, "选中文本为空")
    return s, pid, build(pid, s), src, tgt, cleaned


def _translate_args(body: dict) -> tuple[str | None, str | None, str | None, str, bool]:
    text = body.get("text")
    if not isinstance(text, str) or not text:
        raise HTTPException(400, "text 不能为空")
    if len(text) > MAX_TEXT:
        raise HTTPException(400, f"text 过长（最多 {MAX_TEXT} 字符）")
    return (_opt_str(body, "provider"), _opt_str(body, "source_lang"),
            _opt_str(body, "target_lang"), text, bool(body.get("no_cache")))


async def translate(request: Request):
    provider, src_lang, tgt_lang, text, no_cache = _translate_args(await _json(request))
    s, pid, adapter, src, tgt, text = _resolve(provider, src_lang, tgt_lang, text)
    model = adapter.model
    k = cache.key(pid, model, src, tgt, text)
    if not no_cache:
        hit = cache.get(k)
        if hit is not None:
            return JSONResponse({"text": hit, "provider": pid, "model": model,
                                 "cached": True, "ms": 0})

    started = time.time()
    try:
        out = await asyncio.wait_for(adapter.translate(text, src, tgt), timeout=120)
    except asyncio.TimeoutError:
        raise HTTPException(504, "翻译超时（120s）")
    except ProviderError as e:
        raise HTTPException(502, f"{e.message}｜{e.detail}" if e.detail else e.message)
    except Exception as e:
        raise HTTPException(502, f"{type(e).__name__}: {e}")

    if not out.strip():
        raise HTTPException(502, "服务商返回空结果")
    cache.put(k, out, pid, model)
    return JSONResponse({
        "text": out,
        "provider": pid,
        "model": model,
        "cached": False,
        "ms": int((time.time() - started) * 1000),
    })


def _sse(obj: dict) -> str:
    return f"data: {json.dumps(obj, ensure_ascii=False)}\n\n"


def _sse_headers() -> dict:
    return {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}


def _error_stream(message: str) -> StreamingResponse:
    async def err_gen():
        yield _sse({"type": "error", "message": message})
    return StreamingResponse(err_gen(), media_type="text/event-stream",
                             headers=_sse_headers())


async def translate_stream(request: Request):
    try:
        provider, src_lang, tgt_lang, text, no_cache = _translate_args(await _json(request))
        s, pid, adapter, src, tgt, text = _resolve(provider, src_lang, tgt_lang, text)
    except HTTPException as e:
        return _error_stream(str(e.detail))

    model = adapter.model
    k = cache.key(pid, model, src, tgt, text)

    async def gen():
        started = time.time()
        if not no_cache:
            hit = cache.get(k)
            if hit is not None:
                yield _sse({"type": "start", "provider": pid, "model": model, "cached": True})
                yield _sse({"type": "delta", "text": hit})
                yield _sse({"type": "done", "provider": pid, "model": model,
                            "cached": True, "ms": 0})
                return

        parts: list[str] = []
        try:
            yield _sse({"type": "start", "provider": pid, "model": model, "cached": False})
            guard = asyncio.timeout(180)
            async with guard:
                async for delta in adapter.stream(text, src, tgt):
                    parts.append(delta)
                    yield _sse({"type": "delta", "text": delta})
        except TimeoutError:
            yield _sse({"type": "error", "message": "翻译超时（180s）"})
            return
        except ProviderError as e:
            msg = f"{e.message}｜{e.detail}" if e.detail else e.message
            yield _sse({"type": "error", "message": msg})
            return
        except Exception as e:
            yield _sse({"type": "error", "message": f"{type(e).__name__}: {e}"})
            return

        out = "".join(parts).strip()
        if not out:
            yield _sse({"type": "error", "message": "服务商返回空结果"})
            return
        cache.put(k, out, pid, model)
        yield _sse({"type": "done", "provider": pid, "model": model,
                    "cached": False, "ms": int((time.time() - started) * 1000)})

    return StreamingResponse(gen(), media_type="text/event-stream", headers=_sse_headers())


# ---------------------------------------------------------------- AI 问答

def _resolve_chat(provider: str | None, context: str, question: str):
    s = load_settings()
    pid = provider or s["active"]
    if pid not in PROVIDER_MAP:
        raise HTTPException(400, f"未知服务商：{pid}")
    if pid != "mock":
        try:
            validate_provider(pid, s)
        except ValueError as e:
            raise HTTPException(400, str(e))
    if not PROVIDER_MAP[pid].get("chat"):
        raise HTTPException(
            400,
            f"{NAMES.get(pid, pid)} 是传统机翻服务，不支持 AI 问答；"
            "请改用星火 / 智谱 / 硅基流动 / 书生端砚 / Index-Translate / 星辰 MaaS / 自定义 OpenAI",
        )
    return pid, build(pid, s), context, question


def _chat_args(body: dict) -> tuple[str | None, str, str]:
    context = body.get("context") or ""
    question = body.get("question")
    if not isinstance(context, str):
        raise HTTPException(400, "context 必须是字符串")
    if len(context) > MAX_CONTEXT:
        context = context[:MAX_CONTEXT]
    if not isinstance(question, str) or not question.strip():
        raise HTTPException(400, "question 不能为空")
    if len(question) > MAX_QUESTION:
        raise HTTPException(400, f"question 过长（最多 {MAX_QUESTION} 字符）")
    return _opt_str(body, "provider"), context, question


async def chat_stream(request: Request):
    try:
        provider, context, question = _chat_args(await _json(request))
        pid, adapter, context, question = _resolve_chat(provider, context, question)
    except HTTPException as e:
        return _error_stream(str(e.detail))

    async def gen():
        started = time.time()
        parts: list[str] = []
        try:
            yield _sse({"type": "start", "provider": pid, "model": adapter.model})
            async with asyncio.timeout(180):
                async for delta in adapter.stream_chat(context, question):
                    parts.append(delta)
                    yield _sse({"type": "delta", "text": delta})
        except TimeoutError:
            yield _sse({"type": "error", "message": "问答超时（180s）"})
            return
        except ProviderError as e:
            msg = f"{e.message}｜{e.detail}" if e.detail else e.message
            yield _sse({"type": "error", "message": msg})
            return
        except Exception as e:
            yield _sse({"type": "error", "message": f"{type(e).__name__}: {e}"})
            return

        out = "".join(parts).strip()
        if not out:
            yield _sse({"type": "error", "message": "服务商返回空结果"})
            return
        yield _sse({"type": "done", "provider": pid, "model": adapter.model,
                    "ms": int((time.time() - started) * 1000)})

    return StreamingResponse(gen(), media_type="text/event-stream", headers=_sse_headers())


# ---------------------------------------------------------------- 缓存

async def cache_stats(request: Request):
    return JSONResponse(cache.stats())


async def cache_clear(request: Request):
    cache.clear()
    return JSONResponse({"ok": True, "cache": cache.stats()})


# ---------------------------------------------------------------- 静态资源

async def no_cache_assets(request: Request, call_next):
    """前端代码改动后浏览器必须拿到新版本，别用缓存的旧 JS。"""
    path = request.url.path
    nocache = path == "/" or (
        path.startswith("/static/")
        and "/vendor/" not in path
        and path.endswith((".js", ".mjs", ".css", ".html"))
    )
    if nocache:
        # 丢掉条件请求头：否则服务器会回 304，浏览器继续用缓存里的旧文件
        # （Edge 上实测出现过，Ctrl+F5 也救不回来）。
        request.scope["headers"] = [
            (k, v) for k, v in request.scope["headers"]
            if k.lower() not in (b"if-none-match", b"if-modified-since")
        ]

    resp = await call_next(request)
    if nocache:
        resp.headers["Cache-Control"] = "no-store, must-revalidate"
        for h in ("etag", "last-modified"):
            if h in resp.headers:
                del resp.headers[h]
    return resp


async def index(request: Request):
    return FileResponse(STATIC_DIR / "index.html")


async def _http_exception(request: Request, exc: HTTPException):
    """统一错误体为 {"detail": ...}，前端按这个字段读。"""
    return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)


routes = [
    Route("/api/meta", meta),
    Route("/api/settings", get_settings, methods=["GET"]),
    Route("/api/settings", post_settings, methods=["POST"]),
    Route("/api/health", health),
    Route("/api/providers/{pid}/test", test_provider, methods=["POST"]),
    Route("/api/translate", translate, methods=["POST"]),
    Route("/api/translate/stream", translate_stream, methods=["POST"]),
    Route("/api/chat/stream", chat_stream, methods=["POST"]),
    Route("/api/cache/stats", cache_stats),
    Route("/api/cache", cache_clear, methods=["DELETE"]),
    Mount("/static", app=StaticFiles(directory=str(STATIC_DIR)), name="static"),
    Route("/", index),
]

app = Starlette(
    routes=routes,
    middleware=[Middleware(BaseHTTPMiddleware, dispatch=no_cache_assets)],
    exception_handlers={HTTPException: _http_exception},
)
