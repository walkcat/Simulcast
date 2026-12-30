from collections import deque

import numpy as np
from silero_vad import load_silero_vad, VADIterator

FRAME = 512  # 16k 下 32ms，silero v5 只接受这个窗口


class Endpoint:
    """语音活动 → utterance 切分。每次喂 512 点，返回 (事件, 整段音频)。"""

    def __init__(self, hang_ms: int = 480, thresh: float = 0.5, sr: int = 16000, pre_ms: int = 300, max_s: float | None = None):
        self.sr = sr
        # torch>=2.16 移除了 torch.jit.load，走 ONNX 分支；不依赖 torch 模型加载
        self.it = VADIterator(
            load_silero_vad(onnx=True), threshold=thresh, sampling_rate=sr,
            min_silence_duration_ms=hang_ms, speech_pad_ms=60,
        )
        self.active = False
        self.max_frames = max(1, int(max_s * sr / FRAME)) if max_s else None
        self.audio: list[np.ndarray] = []
        self.pre: deque = deque(maxlen=max(1, pre_ms * sr // 1000 // FRAME))

    def feed(self, frame: np.ndarray):
        ev = self.it(frame, return_seconds=False)
        if not self.active:
            self.pre.append(frame)
        else:
            self.audio.append(frame)

        if isinstance(ev, dict) and "start" in ev and not self.active:
            self.active = True
            self.audio = list(self.pre)
            return "start", None

        limit_reached = self.max_frames is not None and len(self.audio) >= self.max_frames
        if self.active and (limit_reached or isinstance(ev, dict) and "end" in ev):
            return "end", self.flush()

        return None, None

    def flush(self):
        utterance = np.concatenate(self.audio) if self.audio else None
        self.active = False
        self.audio = []
        self.pre.clear()
        self.it.reset_states()
        return utterance
