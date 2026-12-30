import os
from dataclasses import dataclass


@dataclass
class Config:
    # 实测：这台 CPU 只有 tiny 跟得上 0.4s 的 partial 节奏，base/small 要云端或 Vulkan
    asr_model: str = os.getenv("ASR_MODEL", "tiny")
    asr_device: str = os.getenv("ASR_DEVICE", "cpu")
    asr_compute: str = os.getenv("ASR_COMPUTE", "int8")
    partial_interval: float = float(os.getenv("PARTIAL_INTERVAL", "0.4"))
    hang_ms: int = int(os.getenv("HANG_MS", "480"))        # 远场拾音，句末静音放宽
    vad_thresh: float = float(os.getenv("VAD_THRESH", "0.5"))
    max_window_s: float = float(os.getenv("MAX_WINDOW_S", "8.0"))  # 窗口小于句长会截断，WER 飙到 40%
    # 云端 MT（OpenAI 兼容接口）；留空则纯本地
    cloud_base: str = os.getenv("CLOUD_MT_BASE", "")
    cloud_key: str = os.getenv("CLOUD_MT_KEY", "")
    cloud_model: str = os.getenv("CLOUD_MT_MODEL", "gpt-4o-mini")
