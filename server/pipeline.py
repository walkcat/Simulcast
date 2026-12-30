import asyncio
import time

import numpy as np

from .align import StablePrefix, join_tokens, tokenize
from .vad import FRAME

SR = 16000
TARGET = {"en": "zh", "ja": "zh", "ko": "zh", "zh": "en"}


class Session:
    """一条 WebSocket 连接 = 一个手机音频流 → utterance → 字幕事件。"""

    def __init__(self, hub, asr, translator, cfg, *, language=None, profile=None, allow_cloud=True, audience=None, model=None):
        self.hub, self.asr, self.tr, self.cfg = hub, asr, translator, cfg
        from .vad import Endpoint

        hang_ms, max_s = {
            "fast": (400, min(2.5, cfg.max_window_s)),
            "sentence": (750, cfg.max_window_s),
        }.get(profile, (cfg.hang_ms, None))
        self.ep = Endpoint(hang_ms=hang_ms, thresh=cfg.vad_thresh, max_s=max_s)
        self.language = language
        self.allow_cloud = allow_cloud
        self.model = model
        self.audience = audience
        self.final_tasks = set()
        self.final_lock = asyncio.Lock()
        self.sp = StablePrefix()
        self.uplink = bytearray()
        self.frames: list[np.ndarray] = []
        self.uid = None
        self.lang = None
        self.src_shown = ""
        self.since_partial = 0
        self.busy = False
        self.partial_every = int(cfg.partial_interval * SR)
        self.max_samples = int(cfg.max_window_s * SR)

    async def on_audio(self, data: bytes):
        self.uplink.extend(data)
        while len(self.uplink) >= FRAME * 2:
            raw = bytes(self.uplink[: FRAME * 2])
            del self.uplink[: FRAME * 2]
            frame = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
            await self._feed(frame)

    async def _feed(self, frame: np.ndarray):
        ev, utt = self.ep.feed(frame)
        if ev == "start":
            self.frames = [frame]
            self.sp.reset()
            self.uid = self.hub.new_id()
            self.lang = None
            self.src_shown = ""
            self.since_partial = 0
        elif ev is None and self.ep.active:
            self.frames.append(frame)
            self.since_partial += len(frame)
            if self.since_partial >= self.partial_every and not self.busy:
                self.since_partial = 0
                self.busy = True
                # 快照音频 + 锁定 uid：解码期间即使换句也不会串行
                snap = np.concatenate(self.frames)[-self.max_samples:]
                asyncio.create_task(self._partial(self.uid, snap))
        elif ev == "end":
            self._commit(utt)

    def _commit(self, utterance):
        uid, lang = self.uid, self.lang
        self.uid, self.frames = None, []
        if uid:
            task = asyncio.create_task(self._final(uid, utterance, lang, time.perf_counter()))
            self.final_tasks.add(task)
            task.add_done_callback(self.final_tasks.discard)

    async def finish(self):
        if self.uplink:
            await self.on_audio(bytes(FRAME * 2 - len(self.uplink)))
        self._commit(self.ep.flush())
        if self.final_tasks:
            await asyncio.gather(*self.final_tasks)

    async def _partial(self, uid: str, audio: np.ndarray):
        try:
            args = (audio, self.language) if self.language else (audio,)
            text, lang = await asyncio.to_thread(self.asr.partial, *args)
            if not text or uid != self.uid:
                return  # 已经换句或已定稿，丢弃这次迟到结果
            if lang in TARGET:
                self.lang = lang
            self.lang = self.lang or "en"
            stable = self.sp.update(tokenize(text))
            src = join_tokens(stable)
            if not src or src == self.src_shown or len(src) <= len(self.src_shown):
                return
            self.src_shown = src
            tgt_lang = TARGET.get(self.lang, "zh")
            tgt, engine = await self.tr.draft(src, self.lang, tgt_lang)
            if tgt and uid == self.uid:
                await self._emit(uid, "draft", src, tgt, engine)
        except Exception as e:  # 单次 partial 失败不能拖垮整条流
            print(f"[partial] {type(e).__name__}: {e}")
        finally:
            self.busy = False

    async def _final(self, uid, utt, lang, ended):
        if utt is None or len(utt) < int(0.2 * SR):
            return
        async with self.final_lock:
            try:
                audio = utt[-self.max_samples:]
                args = (audio, self.language) if self.language else (audio,)
                text, det = await asyncio.to_thread(self.asr.final, *args)
                text = (text or "").strip()
                if not text:
                    return
                src_lang = self.language or (det if det in TARGET else lang or "en")
                tgt_lang = TARGET.get(src_lang, "zh")
                if self.allow_cloud:
                    kwargs = {"model": self.model} if self.model else {}
                    tgt, engine = await self.tr.final(text, src_lang, tgt_lang, **kwargs)
                else:
                    tgt, engine = await self.tr.draft(text, src_lang, tgt_lang)
                latency = round((time.perf_counter() - ended) * 1000)
                await self._emit(uid, "committed", text, tgt, engine, src_lang, tgt_lang, latency)
            except Exception as exc:
                print(f"[final] {type(exc).__name__}: {exc}")

    async def _emit(self, uid, state, src, tgt, engine, src_lang=None, tgt_lang=None, latency=None):
        src_lang = src_lang or self.lang or "en"
        tgt_lang = tgt_lang or TARGET.get(src_lang, "zh")
        model_id = "local" if engine == "local" else None
        if engine == "cloud" and self.model:
            model_id = self.model.id
        event = {
            "type": "subtitle", "id": uid, "state": state,
            "src": src, "tgt": tgt, "lang": f"{src_lang}->{tgt_lang}",
            "engine": engine, "model_id": model_id,
            "t_ms": int(time.time() * 1000), "latency_ms": latency,
        }
        if self.audience is None:
            await self.hub.broadcast(event)
        else:
            await self.hub.broadcast(event, self.audience)
