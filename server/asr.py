import numpy as np
from faster_whisper import WhisperModel


class Asr:
    def __init__(self, name: str = "small", device: str = "cpu", compute_type: str = "int8"):
        self.model = WhisperModel(name, device=device, compute_type=compute_type,
                                  cpu_threads=8, num_workers=1)

    def _run(self, audio: np.ndarray, words: bool = False, language: str | None = None):
        segs, info = self.model.transcribe(
            audio, language=language, task="transcribe", beam_size=1,
            word_timestamps=words, vad_filter=False,
            condition_on_previous_text=False, no_speech_threshold=0.6,
        )
        text = "".join(s.text for s in segs).strip()
        return text, info.language

    def partial(self, audio: np.ndarray, language: str | None = None):
        return self._run(audio, words=False, language=language)

    def final(self, audio: np.ndarray, language: str | None = None):
        return self._run(audio, words=True, language=language)
