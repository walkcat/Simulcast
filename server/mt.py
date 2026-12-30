import asyncio
import os
import threading
import time

import httpx

# argos 默认用 stanza 分句，但 stanza 的旧 checkpoint 在 torch 2.16 上 load 失败
# （weights_only 默认值变更）。我们每条字幕都是短句，直接用 MiniSBD 更稳也更快。
os.environ.setdefault("ARGOS_STANZA_AVAILABLE", "false")
os.environ.setdefault("ARGOS_CHUNK_TYPE", "MINISBD")

ARGOS = {"zh": "zh", "en": "en", "ja": "ja", "ko": "ko"}

SYS = (
    "You are a simultaneous-interpreter subtitle translator. "
    "Translate the user's {src} text into {tgt}. "
    "Output ONLY the translation, no quotes, no notes. Keep it short and natural like a subtitle."
)


class LocalMT:
    """argostranslate（CTranslate2 离线推理），首次使用自动下载语言包。"""

    def __init__(self):
        self.install_lock = threading.Lock()

    def _ensure(self, src: str, tgt: str):
        import argostranslate.package as pkg

        installed = {(p.from_code, p.to_code) for p in pkg.get_installed_packages()}
        if (src, tgt) in installed:
            return
        pkg.update_package_index()
        cand = [p for p in pkg.get_available_packages() if p.from_code == src and p.to_code == tgt]
        if not cand:
            raise RuntimeError(f"argos 没有 {src}->{tgt} 语言包")
        pkg.install_from_path(cand[0].download())

    def translate(self, text: str, src: str, tgt: str) -> str:
        import argostranslate.translate as tr

        with self.install_lock:
            self._ensure(src, tgt)
            return tr.translate(text, src, tgt)

    def prewarm(self, pair=("en", "zh")):
        """启动时把语言包下好、模型载入，避免第一句卡 7 秒。"""
        try:
            self.translate("warming up", *pair)
        except Exception as e:
            print(f"[mt] prewarm skipped: {type(e).__name__}: {e}")


class CloudMT:
    def __init__(self, base: str, key: str, model: str):
        self.base = base.rstrip("/")
        self.key = key
        self.model = model

    async def translate(self, text: str, src: str, tgt: str) -> str:
        payload = {
            "model": self.model,
            "temperature": 0,
            "messages": [
                {"role": "system", "content": SYS.format(src=src, tgt=tgt)},
                {"role": "user", "content": text},
            ],
        }
        async with httpx.AsyncClient(timeout=8) as c:
            r = await c.post(f"{self.base}/chat/completions", json=payload,
                             headers={"Authorization": f"Bearer {self.key}"})
            r.raise_for_status()
            return r.json()["choices"][0]["message"]["content"].strip()


class Translator:
    """本地出草稿（毫秒级），云端出定稿（质量高），云端挂了自动熔断 30s 只用本地。"""

    def __init__(self, cfg):
        self.local = LocalMT()
        self.cloud = CloudMT(cfg.cloud_base, cfg.cloud_key, cfg.cloud_model) \
            if cfg.cloud_base and cfg.cloud_key else None
        self.dead_until = 0.0

    def prewarm(self, pair=("en", "zh")):
        self.local.prewarm(pair)

    async def draft(self, text: str, src: str, tgt: str):
        try:
            return await asyncio.to_thread(self.local.translate, text, src, tgt), "local"
        except Exception:
            return text, "none"

    async def final(self, text: str, src: str, tgt: str, *, allow_cloud: bool = True):
        if allow_cloud and self.cloud and time.monotonic() > self.dead_until:
            try:
                return await self.cloud.translate(text, src, tgt), "cloud"
            except Exception:
                self.dead_until = time.monotonic() + 30
        try:
            return await asyncio.to_thread(self.local.translate, text, src, tgt), "local"
        except Exception:
            return text, "none"
