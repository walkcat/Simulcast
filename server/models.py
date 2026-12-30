import json
import os
import re
from dataclasses import dataclass

import httpx


@dataclass(frozen=True)
class Model:
    id: str
    label: str
    kind: str
    name: str
    endpoint: httpx.URL
    key_env: str

    def headers(self) -> dict[str, str]:
        key = os.getenv(self.key_env, "").strip() if self.key_env else ""
        return {"Authorization": f"Bearer {key}"} if key else {}

    def public(self) -> dict[str, str]:
        return {"id": self.id, "label": self.label, "kind": self.kind}


def _endpoint(base: str) -> httpx.URL:
    url = httpx.URL(base.strip())
    if url.scheme not in {"http", "https"} or not url.host or url.userinfo or url.fragment:
        raise ValueError("模型 base_url 必须是有效的 HTTP 或 HTTPS 地址")
    path = url.raw_path.partition(b"?")[0].rstrip(b"/")
    if not path.endswith(b"/chat/completions"):
        path += b"/chat/completions"
    if url.query:
        path += b"?" + url.query
    return url.copy_with(raw_path=path)


def model_catalog() -> dict[str, Model]:
    models = {}
    for kind, prefix, label in (("text", "CLOUD_MT", "默认云端翻译"), ("vision", "VISION", "默认视觉模型")):
        base = os.getenv(f"{prefix}_BASE", "").strip()
        name = os.getenv(f"{prefix}_MODEL", "gpt-4o-mini" if kind == "text" else "").strip()
        key_env = f"{prefix}_KEY"
        if base and name and (kind == "vision" or os.getenv(key_env)):
            try:
                models[f"default-{kind}"] = Model(f"default-{kind}", label, kind, name, _endpoint(base), key_env)
            except (httpx.InvalidURL, ValueError):
                print(f"[models] {prefix}_BASE 无效，已跳过该模型。")

    raw = os.getenv("SIMULCAST_MODELS_JSON", "").strip()
    if not raw:
        return models
    try:
        entries = json.loads(raw)
        if not isinstance(entries, list):
            raise ValueError
        for entry in entries:
            if not isinstance(entry, dict):
                raise ValueError
            id_, label, kind, name, base, key_env = (entry.get(field, "") for field in (
                "id", "label", "kind", "model", "base_url", "key_env",
            ))
            if not all(isinstance(value, str) for value in (id_, label, kind, name, base, key_env)):
                raise ValueError
            if (not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,47}", id_) or id_.startswith("default-")
                    or id_ in {"local", *models} or kind not in {"text", "vision"}
                    or not label.strip() or not name.strip()
                    or (key_env and not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key_env))):
                raise ValueError
            if key_env and not os.getenv(key_env, "").strip():
                raise ValueError
            models[id_] = Model(id_, label.strip(), kind, name.strip(), _endpoint(base), key_env)
    except (ValueError, httpx.InvalidURL):
        raise RuntimeError("SIMULCAST_MODELS_JSON 无效。请检查模型字段、ID 和密钥环境变量。") from None
    return models


def choose_model(models: dict[str, Model], kind: str, model_id: str | None = None) -> Model | None:
    if model_id is not None:
        model = models.get(model_id)
        return model if model and model.kind == kind else None
    return next((model for model in models.values() if model.kind == kind), None)
