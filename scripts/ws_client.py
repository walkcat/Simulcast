"""scripts/ws_client.py —— 把一段 wav 按实时节奏推给正在运行的 server，验证端到端链路

用法: uv run python scripts/ws_client.py --wav samples/en.wav [--url ws://127.0.0.1:8000/ws]
"""
import argparse
import asyncio
import json
import sys
import time
import wave

import numpy as np
import websockets

SR = 16000
sys.stdout.reconfigure(encoding="utf-8")


def load_wav(path: str) -> np.ndarray:
    with wave.open(path) as w:
        sr, raw = w.getframerate(), w.readframes(w.getnframes())
    x = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if sr != SR:
        idx = np.linspace(0, len(x) - 1, int(len(x) * SR / sr))
        x = np.interp(idx, np.arange(len(x)), x).astype(np.float32)
    return x


async def main(url: str, wav: str):
    pcm = load_wav(wav)
    t0 = time.monotonic()
    async with websockets.connect(url, max_size=2 ** 22) as ws:
        async def reader():
            async for raw in ws:
                ev = json.loads(raw)
                if ev.get("type") == "subtitle":
                    print(f"[{time.monotonic() - t0:5.2f}s] {ev['state']:<9} {ev['engine']:<6} "
                          f"{ev['id']} | {ev['tgt']}")

        task = asyncio.create_task(reader())
        for i in range(0, len(pcm), 640):
            c = pcm[i:i + 640]
            await ws.send((c * 32767).astype(np.int16).tobytes())
            await asyncio.sleep(max(0.0, t0 + (i + len(c)) / SR - time.monotonic()))
        await asyncio.sleep(3.0)
        task.cancel()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--wav", required=True)
    ap.add_argument("--url", default="ws://127.0.0.1:8000/ws")
    a = ap.parse_args()
    asyncio.run(main(a.url, a.wav))
