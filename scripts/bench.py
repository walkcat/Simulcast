"""scripts/bench.py —— 用真实音频量首屏延迟 / 定稿延迟 / 字错误率

用法:
  uv run python scripts/bench.py --wav samples/en.wav
  uv run python scripts/bench.py --wav samples/en.wav --ref samples/en.txt --model small
"""
import argparse
import asyncio
import sys
import time
import wave
from pathlib import Path

import numpy as np

sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from server.align import tokenize, join_tokens          # noqa: E402
from server.asr import Asr                              # noqa: E402
from server.config import Config                        # noqa: E402
from server.mt import Translator                        # noqa: E402
from server.pipeline import Session                     # noqa: E402

SR = 16000


def load_wav(path: str) -> np.ndarray:
    with wave.open(path) as w:
        assert w.getnchannels() == 1, "只支持单声道，请先用 ffmpeg/sox 转单声道"
        sr, n = w.getframerate(), w.getnframes()
        raw = w.readframes(n)
    x = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if sr != SR:  # 线性重采样，够用来测延迟
        idx = np.linspace(0, len(x) - 1, int(len(x) * SR / sr))
        x = np.interp(idx, np.arange(len(x)), x).astype(np.float32)
    return x


class CollectHub:
    def __init__(self):
        self.events: list[tuple[float, dict]] = []
        self._n = 0

    def new_id(self) -> str:
        self._n += 1
        return f"e{self._n}"

    async def broadcast(self, ev: dict):
        self.events.append((time.monotonic(), ev))


def wer(ref: str, hyp: str) -> float:
    r, h = tokenize(ref.lower()), tokenize(hyp.lower())
    if not r:
        return 0.0
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = d[j]
            d[j] = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev = cur
    return d[len(h)] / len(r)


async def run(args, cfg: Config):
    model = args.model or cfg.asr_model
    asr = Asr(model, "cpu", "int8")
    tr = Translator()
    await asyncio.to_thread(tr.prewarm)      # 先预热翻译模型，别把冷启动算进第一句
    hub = CollectHub()
    sess = Session(hub, asr, tr, cfg)
    pcm = load_wav(args.wav)
    print(f"音频 {len(pcm) / SR:.1f}s | 模型 {model} | 句末静音 {cfg.hang_ms}ms | 云端MT "
          f"{'开' if tr.default_model else '关'}")

    starts: dict[str, float] = {}
    ends: dict[str, float] = {}          # VAD 判停时刻（含 hang_ms 静音）
    orig_feed = sess.ep.feed

    def timed_feed(frame):
        ev, utt = orig_feed(frame)
        if ev == "end" and sess.uid:
            ends[sess.uid] = time.monotonic()
        return ev, utt

    sess.ep.feed = timed_feed
    t0 = time.monotonic()
    chunk = 640  # 40ms
    for i in range(0, len(pcm), chunk):
        c = pcm[i:i + chunk]
        await sess.on_audio((c * 32767).astype(np.int16).tobytes())
        if sess.uid and sess.uid not in starts:
            starts[sess.uid] = time.monotonic()
        await asyncio.sleep(max(0.0, t0 + (i + len(c)) / SR - time.monotonic()))
    await asyncio.sleep(4.0)  # 等最后一句收尾

    by_id: dict[str, list[tuple[float, dict]]] = {}
    for t, ev in hub.events:
        if ev.get("type") == "subtitle":
            by_id.setdefault(ev["id"], []).append((t, ev))

    first, final, tails, rows = [], [], [], []
    for uid, evs in by_id.items():
        s = starts.get(uid, evs[0][0])
        drafts = [t - s for t, e in evs if e["state"] == "draft"]
        comm = [t - s for t, e in evs if e["state"] == "committed"]
        src = next((e["src"] for _, e in evs if e["state"] == "committed"), "")
        tgt = next((e["tgt"] for _, e in evs if e["state"] == "committed"), "")
        if drafts:
            first.append(drafts[0])
        # 定稿延迟 = committed 时刻 - 语音真正结束时刻（VAD 判停时刻 - hang_ms）
        tail = None
        if comm and uid in ends:
            tail = comm[0] - ((ends[uid] - s) - cfg.hang_ms / 1000.0)
            tails.append(tail)
        rows.append((uid, drafts[0] if drafts else 0.0, tail, src, tgt))

    print("\n== 逐句")
    for uid, f, c, src, tgt in rows:
        c_txt = f"{c:5.2f}s" if c is not None else "  n/a"
        print(f"{uid:>4}  首屏 {f:5.2f}s  句末→定稿 {c_txt}")
        print(f"     src: {src}")
        print(f"     tgt: {tgt}")

    def stat(xs, label):
        if not xs:
            print(f"{label}: 无数据")
            return
        xs = sorted(xs)
        p = lambda q: xs[min(len(xs) - 1, int(q * len(xs)))]
        print(f"{label}: n={len(xs)}  avg={sum(xs)/len(xs):.2f}s  p50={p(.5):.2f}s  p95={p(.95):.2f}s  max={xs[-1]:.2f}s")

    print("\n== 汇总")
    stat(first, "首屏草稿 (句首→首条 draft)")
    stat(tails, "定稿     (语音结束→committed)")

    if args.ref:
        ref = Path(args.ref).read_text(encoding="utf-8")
        hyp = " ".join(e["src"] for _, e in hub.events if e.get("state") == "committed")
        print(f"\n源语 WER = {wer(ref, hyp):.1%}")
    if args.out:
        Path(args.out).write_text("\n".join(r[4] for r in rows), encoding="utf-8")
        print(f"译文已写入 {args.out}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wav", required=True)
    ap.add_argument("--ref", default="")
    ap.add_argument("--out", default="")
    ap.add_argument("--model", default="")
    ap.add_argument("--hang-ms", type=int, default=480)
    args = ap.parse_args()
    cfg = Config()
    cfg.hang_ms = args.hang_ms
    asyncio.run(run(args, cfg))


if __name__ == "__main__":
    main()
