import re

_CJK = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]")


def tokenize(text: str) -> list[str]:
    """拉丁按词、CJK 按字切，便于跨轮比较稳定前缀。"""
    out, buf = [], ""
    for ch in text:
        if _CJK.match(ch):
            if buf.strip():
                out.append(buf.strip())
                buf = ""
            out.append(ch)
        elif ch.isalnum() or ch in "'-":
            buf += ch
        else:
            if buf.strip():
                out.append(buf.strip())
                buf = ""
    if buf.strip():
        out.append(buf.strip())
    return out


def join_tokens(tokens: list[str]) -> str:
    if any(_CJK.match(t) for t in tokens):
        return "".join(tokens)
    return " ".join(tokens)


class StablePrefix:
    """LocalAgreement-2：连续两次解码的相同前缀才算稳定，其余留在原文里不动。"""

    def __init__(self):
        self.prev: list[str] = []

    def update(self, hyp: list[str]) -> list[str]:
        n = 0
        while n < min(len(self.prev), len(hyp)) and self.prev[n] == hyp[n]:
            n += 1
        self.prev = hyp
        return hyp[:n]

    def reset(self):
        self.prev = []
