# SimulCast 实时翻译

## 启动

```powershell
uv sync
uv run python -m server.main
```

桌面访问 `http://127.0.0.1:8000/`。默认 ASR 是 faster-whisper `tiny`，翻译使用本地 Argos。首次使用可能需要联网下载 ASR 模型或相应语言包。独立字幕窗位于 `/subs`。

- **声音翻译**支持麦克风和可选摄像预览。支持共享音频的桌面浏览器可选择「共享系统声音」，再勾选共享标签页或屏幕的音频。采集的 PCM 发送给 SimulCast 后端，摄像预览留在浏览器本地。
- **分段方式**的快速模式在约 400 ms 静音或连续约 2.5 s 后提交。完整句优先使用约 750 ms 静音及后端最大窗口。停止采集会提交尚未定稿的最后一段。
- **文字翻译**沿用顶部原文语言。自动检测模式下，中文译为英文，英文、日文和韩文译为简体中文。手动指定语言可避免短文本和纯汉字日文的歧义。
- **字幕设置与记录**支持显示原文、上一段和调整字号。声音定稿和手动文字译文保留在当前页面，可一键复制。耗时以 VAD 切段到后端产出译文计。

## Cloudflare Pages 部署

将源码推送到 GitHub 或 GitLab。进入 Cloudflare 控制台的 **Workers & Pages → Create application → Pages → Connect to Git**（界面也可能显示 **Import an existing Git repository**），选择仓库并填写下表。

| 设置 | 值 |
|---|---|
| 项目名 | `simulcast`，以实际可用名称为准 |
| 生产分支 | `main` |
| Framework preset | `None` |
| Root directory | 仓库根目录（留空） |
| Build command | `node scripts/build-pages.mjs` |
| Build output directory | `dist` |
| Pages 环境变量 | `SIMULCAST_BACKEND_URL`，填写浏览器可访问的后端 HTTPS origin，如 `https://asr.example.com` |

保存并部署后，访问 Cloudflare 分配的 `https://<项目名>.pages.dev`。后续 push 到 `main` 会触发生产部署。若使用预览部署，按需单独配置预览环境变量和后端允许的预览域名。`pages.dev` 从国内各网络的可达性以实际测试为准。

Pages 提供静态前端。运行 ASR、翻译和 WebSocket 的 Python 服务需要独立的主机或局域网设备，并提供浏览器信任的 HTTPS 证书。反向代理须支持 WebSocket 升级。后端启动前允许实际 Pages 域名，多个值用逗号分隔。

```powershell
$env:SIMULCAST_WEB_ORIGINS = "https://<项目名>.pages.dev"
uv run python -m server.main
```

部署变量会随静态网页公开，里面只填写服务地址。`VISION_KEY` 和 `CLOUD_MT_KEY` 只设置在 Python 主机。跨域允许列表控制浏览器访问，后端的网络访问机制仍由部署环境负责。个人部署可在专用网络内提供后端，使独立字幕窗和模型接口只对获准的设备开放。

未设置 `SIMULCAST_BACKEND_URL` 时，Pages 仍可展示界面，并会提示配置后端。FastAPI 直接托管时自动使用当前站点的 `/api` 和 `/ws`。

## 画面文字翻译

启用一个支持图片输入的 OpenAI 兼容 Chat Completions 模型后重启服务。环境变量仅由 SimulCast 后端读取。

```powershell
$env:VISION_BASE = "https://api.openai.com/v1"
$env:VISION_KEY = "填写你的 API 密钥"
$env:VISION_MODEL = "填写供应商提供的视觉模型名"
uv run python -m server.main
```

切换「画面文字」，勾选发送画面的授权后开始。浏览器逐次发送低分辨率 JPEG，后端从模型取得文字、译文和相对坐标，再把译文叠到画面对应位置。模型输出的坐标精度决定覆盖位置。停止采集后，浏览器停止发送新帧。

## iPhone 要 HTTPS（getUserMedia 硬要求）

```powershell
winget install FiloSottile.mkcert
mkcert -install
mkdir certs
mkcert -cert-file certs/cert.pem -key-file certs/key.pem <PC局域网IP> localhost 127.0.0.1
copy (mkcert -CAROOT)\rootCA.pem certs\rootCA.pem
uv run python -m server.main             # 有证书时自动改用 8443 + https
```

iPhone：先访问 `https://<PC-IP>:8443/ca.crt` 装描述文件 →
设置 → 通用 → 关于本机 → 证书信任设置 → 给 mkcert 根证书打勾；
然后访问 `https://<PC-IP>:8443/`，选择音频来源后点「开始翻译」。

## 云端 MT（可选）

```powershell
$env:CLOUD_MT_BASE="https://api.openai.com/v1"
$env:CLOUD_MT_KEY="sk-..."
$env:CLOUD_MT_MODEL="gpt-4o-mini"
```
配置后，可在声音翻译中选择云端定稿模型，由本地生成草稿、云端生成定稿。文字翻译也可单独选模型。云端请求失败时回退 Argos。

## 自定义模型与 API

在 Python 后端配置多个 OpenAI 兼容 Chat Completions 模型后重启服务。`text` 模型用于手动文字翻译和语音定稿，`vision` 模型用于画面文字，需要支持图片输入。语音识别使用 `ASR_MODEL` 指定的本地 faster-whisper 模型，远程文本模型接收识别文本。

```powershell
$env:MY_MODEL_KEY = "填写供应商密钥"
$env:SIMULCAST_MODELS_JSON = @'
[
  {"id":"my-text","label":"我的文本模型","kind":"text","base_url":"https://provider.example/v1","model":"供应商文本模型名","key_env":"MY_MODEL_KEY"},
  {"id":"my-vision","label":"我的视觉模型","kind":"vision","base_url":"https://provider.example/v1","model":"供应商视觉模型名","key_env":"MY_MODEL_KEY"}
]
'@
uv run python -m server.main
```

`id` 由小写字母、数字、连字符或下划线组成，长度为 1–48 个字符，第一个字符为字母或数字。`local` 和 `default-` 前缀保留。无需鉴权的兼容服务可省略 `key_env`。旧 `CLOUD_MT_*` 和 `VISION_*` 配置仍受支持。Pages 只读取公开的模型名称和能力，模型地址和密钥设置在后端。

| 接口 | 用法 |
|---|---|
| `GET /api/models` | 获取已配置模型的 `id`、`label`、`kind` |
| `POST /api/translate` | JSON 传入 `text`、可选的 `source` 与 `model_id`，`local` 代表本地 Argos |
| `POST /api/vision` | JSON 传入 JPEG data URL `image`、`source`、`target` 及可选的视觉 `model_id` |
| `WS /ws?workspace=1&model_id=my-text` | 发送 16 kHz 单声道 PCM16，接收 `subtitle` 事件。发送文本 `finish` 收取最后一段定稿 |

```powershell
Invoke-RestMethod http://127.0.0.1:8000/api/models
Invoke-RestMethod http://127.0.0.1:8000/api/translate -Method Post -ContentType 'application/json' -Body (@{
  text = 'Good morning.'; source = 'en'; model_id = 'my-text'
} | ConvertTo-Json)
```

远程文本请求出错时回退到 Argos。文字翻译响应和声音定稿包含实际使用的 `engine` 与 `model_id`。视觉接口返回 `regions`，内含每块文字、译文和归一化坐标。未知模型 ID 或模型类型不匹配返回 HTTP 422，WebSocket 则返回 `error` 事件。

## 基准与自测

```powershell
uv run python scripts/bench.py --wav samples/en.wav --ref samples/en.txt   # 延迟 + WER
uv run python scripts/ws_client.py --wav samples/en.wav                    # 端到端 WS（需先起服务）
uv run python scripts/time_asr.py                                          # 纯解码耗时
```

实测（Core Ultra 5 225H，CPU int8，4s 音频）：

| 模型 | partial | final | 首屏 p50 | 语音结束→定稿 p50 | WER |
|---|---|---|---|---|---|
| tiny | 0.40s | 0.43s | 1.5s | 1.3s | 6.9%~10% |
| base | 0.69s | 0.77s | 3.3s | 2.5s | 6.9% |
| small | 2.28s | 2.45s | 无草稿 | 7.4s | 34.5% |

结论：本机只有 tiny 跟得上 0.4s 的 partial 节奏，所以默认 tiny；要质量走云端 ASR 或 whisper.cpp Vulkan。

## 排障

- `torch.jit.load` 不存在 → torch 2.16 移除了它，silero VAD 已改走 `load_silero_vad(onnx=True)`
- argos 分句报 stanza load 失败 → 已在 `mt.py` 里设 `ARGOS_STANZA_AVAILABLE=false` + `ARGOS_CHUNK_TYPE=MINISBD`
- Windows 控制台中文乱码 → 跑之前设 `$env:PYTHONUTF8="1"`

## 轮询点

| 环境变量 | 默认 | 作用 |
|---|---|---|
| ASR_MODEL | tiny | tiny/base/small/medium |
| PARTIAL_INTERVAL | 0.4 | partial 重解码间隔（秒） |
| HANG_MS | 480 | 旧版 WebSocket 客户端的句末静音阈值（ms） |
| VAD_THRESH | 0.5 | VAD 阈值，环境吵就调高 |
| MAX_WINDOW_S | 8.0 | 单次解码窗口上限 |
