// 浏览器内 Whisper 推理 worker：库和权重首次使用时从 CDN 拉取，之后由浏览器缓存。
// 只在本 worker 内加载模型，主线程负责采集、断句和渲染。

const LIB_SOURCES = [
  "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0/+esm",
  "https://fastly.jsdelivr.net/npm/@huggingface/transformers@4.4.0/+esm",
];

// 权重按设备选精度：WebGPU 用 fp16，纯 CPU 用 int8，两者体积差约一半。
const DTYPES = { webgpu: "fp16", wasm: "q8" };

let lib = null;
let transcriber = null;
async function importLib(onProgress) {
  if (lib) return lib;
  for (const [index, url] of LIB_SOURCES.entries()) {
    try {
      onProgress({ status: "library", source: index });
      lib = await import(url);
      lib.env.allowLocalModels = false;
      lib.env.useBrowserCache = true;
      return lib;
    } catch {
      // Try the next CDN endpoint.
    }
  }
  throw new Error("无法加载推理库，请检查网络或更换 CDN。");
}

async function load(message, onProgress) {
  const transformers = await importLib(onProgress);
  if (message.mirror) transformers.env.remoteHost = "https://hf-mirror.com/";

  const wanted = message.device === "auto" ? (typeof navigator.gpu === "undefined" ? "wasm" : "webgpu") : message.device;
  const order = wanted === "webgpu" ? ["webgpu", "wasm"] : [wanted];
  let lastError;
  for (const device of order) {
    try {
      const started = performance.now();
      transcriber = await transformers.pipeline("automatic-speech-recognition", message.model, {
        device,
        dtype: DTYPES[device],
        progress_callback: onProgress,
      });
      await transcriber(new Float32Array(1600), { language: "en", max_new_tokens: 2 });
      return { device, ms: Math.round(performance.now() - started) };
    } catch (error) {
      lastError = error;
      await transcriber?.dispose().catch(() => {});
      transcriber = null;
      if (device === "webgpu") onProgress({ status: "fallback", device });
    }
  }
  throw new Error(`模型加载失败：${lastError?.message ?? "设备不支持该精度"}`);
}

function onProgress(event) {
  self.postMessage({ type: "progress", ...event });
}

self.onmessage = async ({ data }) => {
  const { id } = data;
  if (data.type === "load") {
    try {
      const info = await load(data, onProgress);
      self.postMessage({ type: "ready", id, ...info });
    } catch (error) {
      self.postMessage({ type: "fatal", message: error.message });
    }
  } else if (data.type === "transcribe") {
    try {
      const options = data.language ? { language: data.language, task: "transcribe" } : {};
      const output = await transcriber(data.samples, options);
      const text = output.text.replace(/\s+/g, " ").trim();
      self.postMessage({ type: "result", id, text });
    } catch (error) {
      self.postMessage({ type: "failure", id, message: error.message });
    }
  }
};
