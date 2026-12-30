import time, numpy as np, wave, sys
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
ROOT = Path(__file__).resolve().parent.parent
from server.asr import Asr
with wave.open(str(ROOT / "samples/en.wav")) as w:
    raw = w.readframes(w.getnframes()); sr = w.getframerate()
x = np.frombuffer(raw, np.int16).astype(np.float32)/32768.0
if sr != 16000:
    import numpy as np
    idx = np.linspace(0, len(x)-1, int(len(x)*16000/sr)); x = np.interp(idx, np.arange(len(x)), x).astype(np.float32)
seg = x[16000:16000*5]   # 4s 音频
for name in ["tiny", "base", "small"]:
    a = Asr(name, "cpu", "int8")
    a.partial(seg[:16000])                 # 预热
    t0 = time.time(); a.partial(seg); t1 = time.time()
    a.final(seg); t2 = time.time()
    print(f"{name:6} 4s音频 partial {t1-t0:.2f}s  final {t2-t1:.2f}s")
