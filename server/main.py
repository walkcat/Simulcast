import asyncio
import os
import pathlib
import re
import threading

import uvicorn
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .asr import Asr
from .config import Config
from .mt import Translator
from .pipeline import TARGET, Session
from .store import Hub
from .vision import router as vision_router, vision_available

ROOT = pathlib.Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
CERTS = ROOT / "certs"

cfg = Config()
app = FastAPI()
pages_origins = [
    origin for value in os.getenv("SIMULCAST_WEB_ORIGINS", "").split(",")
    if (origin := value.strip().rstrip("/")).startswith("https://")
]
if pages_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=pages_origins,
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type"],
    )
app.include_router(vision_router)
hub = Hub()
app.mount("/static", StaticFiles(directory=WEB), name="static")

_asr = None
_tr = None
_asr_lock = asyncio.Lock()


def get_asr():
    global _asr
    if _asr is None:
        _asr = Asr(cfg.asr_model, cfg.asr_device, cfg.asr_compute)
    return _asr


def get_tr():
    global _tr
    if _tr is None:
        _tr = Translator(cfg)
    return _tr


@app.get("/")
async def index():
    return FileResponse(WEB / "index.html")


@app.get("/subs")
async def subs():
    return FileResponse(WEB / "subs.html")


@app.get("/ca.crt")
async def ca():
    p = CERTS / "rootCA.pem"
    if not p.exists():
        return {"error": "把 mkcert 的 rootCA.pem 拷到 certs/ 下即可让手机安装信任"}
    return FileResponse(p, media_type="application/x-x509-ca-cert", filename="rootCA.pem")


class TextRequest(BaseModel):
    text: str = Field(min_length=1, max_length=3000)
    source: str = "auto"
    cloud: bool = False


@app.get("/api/capabilities")
async def capabilities():
    return {"cloud": bool(cfg.cloud_base and cfg.cloud_key), "vision": vision_available()}


@app.post("/api/translate")
async def translate(request: TextRequest):
    text = request.text.strip()
    if not text or request.source not in {*TARGET, "auto"}:
        raise HTTPException(422, "请输入文字并选择支持的原文语言。")
    source = request.source
    if source == "auto":
        source = "en"
        for language, pattern in [("ko", r"[가-힣]"), ("ja", r"[ぁ-ヿ]"), ("zh", r"[㐀-鿿]")]:
            if re.search(pattern, text):
                source = language
                break
    target = TARGET[source]
    translated, engine = await get_tr().final(text, source, target, allow_cloud=request.cloud)
    if engine == "none":
        raise HTTPException(503, "当前语言对翻译不可用。请检查本地语言包或云端翻译配置。")
    return {"src": text, "tgt": translated, "lang": f"{source}->{target}", "engine": engine}


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    origin = ws.headers.get("origin")
    same_host = {f"http://{ws.url.netloc}", f"https://{ws.url.netloc}"}
    if origin and origin not in same_host and origin not in pages_origins:
        await ws.close(code=1008)
        return
    await ws.accept()
    query = ws.query_params
    monitor = query.get("monitor") == "1"
    workspace = query.get("workspace") == "1"
    if monitor:
        hub.monitors.add(ws)
    elif not workspace:
        hub.clients.add(ws)
    session = None
    try:
        while True:
            msg = await ws.receive()
            if msg.get("type") == "websocket.disconnect":
                break
            if monitor:
                continue
            if msg.get("text") == "finish":
                if session:
                    await session.finish()
                await ws.send_json({"type": "finished"})
                break
            if msg.get("bytes"):
                if session is None:
                    language = query.get("source")
                    async with _asr_lock:
                        asr = await asyncio.to_thread(get_asr)
                    session = await asyncio.to_thread(
                        Session, hub, asr, get_tr(), cfg,
                        language=language if language in TARGET else None,
                        profile=query.get("profile"),
                        allow_cloud=not workspace or query.get("cloud") == "1",
                        audience=ws if workspace else None,
                    )
                await session.on_audio(msg["bytes"])
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        print(f"[ws] {type(exc).__name__}: {exc}")
        if ws.client_state.name == "CONNECTED":
            await ws.send_json({"type": "error", "message": "声音识别连接失败，请检查本地模型后重试。"})
    finally:
        hub.clients.discard(ws)
        hub.monitors.discard(ws)
    if ws.client_state.name == "CONNECTED":
        await ws.close()


def main():
    cert, key = CERTS / "cert.pem", CERTS / "key.pem"
    kw = {}
    port = 8000
    if cert.exists() and key.exists():
        kw = {"ssl_certfile": str(cert), "ssl_keyfile": str(key)}
        port = 8443
    threading.Thread(target=get_tr().prewarm, daemon=True).start()  # 后台预热翻译模型
    uvicorn.run(app, host="0.0.0.0", port=port, log_level="info", **kw)


if __name__ == "__main__":
    main()
