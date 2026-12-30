import { backendConfigured, backendUrl, socketUrl } from './backend.js';

import {
  ASR_MODELS, CLOUD_ASR, asrKey, cloudTranscribe, PROVIDERS, AsrWorker, Segmenter, loadSettings, saveSettings,
  hasMt, detectSource, targetFor, translateText, translateImage, testMt,
} from './local.js';

const $ = (id) => document.getElementById(id);
const video = $('video');
const stage = $('stage');
const capture = $('capture');
const configureMt = '请在推理设置填写并保存接口地址、文本模型和 API Key。';
const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
const history = [];
const drafts = new Map();
const recentCaptions = [];
const cameraOptions = { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } };
const languages = { auto: '中文 / 英文', zh: '英语', en: '简体中文', ja: '简体中文', ko: '简体中文' };
const modelLabels = new Map();
let mode = new URLSearchParams(location.search).get('view') === 'image' ? 'image' : 'audio';
let active = null;
let latencyTotal = 0;
let latencyCount = 0;
let latencyLast = 0;
const tokenTotals = { input: 0, output: 0, estimated: false, missingImageInputs: 0 };
let settings = loadSettings();
let backendModels = { text: 0, vision: 0 };
let backendError = '';
let translatingText = false;
const localAsr = new AsrWorker();
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('simulcast-subtitles') : null;
const browserMode = () => !backendConfigured || (settings.engine || 'backend') === 'browser';

$('engine').querySelector('[value="backend"]').disabled = !backendConfigured;
$('engine').value = browserMode() ? 'browser' : 'backend';
$('asr-model').replaceChildren(...ASR_MODELS.map(({ id, label }) => new Option(label, id)));
$('asr-model').value = settings.model;
$('cloud-key').value = settings.asrKey || '';
function showAsrFields() {
  const cloud = $('asr-model').value === CLOUD_ASR;
  $('cloud-key-row').hidden = !cloud;
  for (const id of ['asr-device', 'asr-mirror']) $(id).closest('label').hidden = cloud;
}
$('asr-model').onchange = showAsrFields;
showAsrFields();
$('asr-device').value = settings.device;
$('asr-mirror').checked = settings.mirror;
$('provider').replaceChildren(...PROVIDERS.map(({ id, label }) => new Option(label, id)));
$('provider').value = settings.provider;
$('api-base').value = settings.mt.base;
$('api-model').value = settings.mt.model;
$('api-vision').value = settings.vision.model;
$('api-key').value = settings.mt.key;
$('provider').onchange = () => {
  const provider = PROVIDERS.find(({ id }) => id === $('provider').value);
  $('api-base').value = provider.base;
  $('api-model').value = provider.model;
  $('api-vision').value = provider.vision;
  $('api-key').value = '';
};
$('engine-form').onsubmit = (event) => {
  event.preventDefault();
  try {
    settings = saveSettings({
      engine: $('engine').value, provider: $('provider').value, model: $('asr-model').value,
      asrKey: $('cloud-key').value.trim(), device: $('asr-device').value, mirror: $('asr-mirror').checked,
      mt: { base: $('api-base').value.trim(), model: $('api-model').value.trim(), key: $('api-key').value.trim() },
      vision: { model: $('api-vision').value.trim() },
    });
    $('engine-feedback').textContent = '已保存。';
    $('feedback').textContent = '';
    renderControls();
  } catch {
    $('engine-feedback').textContent = '浏览器无法保存设置。';
  }
};
$('test-api').onclick = async () => {
  if (!hasMt(settings)) { $('engine-feedback').textContent = configureMt; return; }
  $('test-api').disabled = true;
  $('engine-feedback').textContent = '正在测试…';
  try { $('engine-feedback').textContent = `连接成功 · ${await testMt(settings, recordTokenUsage)}`; }
  catch (error) { $('engine-feedback').textContent = error.message; }
  finally { $('test-api').disabled = false; }
};

function recordTokenUsage({ input, output, estimated }) {
  tokenTotals.input += input ?? 0;
  tokenTotals.output += output;
  tokenTotals.estimated ||= estimated;
  if (input === null) tokenTotals.missingImageInputs++;
  const inputCount = tokenTotals.input.toLocaleString();
  const outputCount = tokenTotals.output.toLocaleString();
  const estimatedLabel = tokenTotals.estimated ? ' · 含估算' : '';
  const missing = tokenTotals.missingImageInputs ? ` · ${tokenTotals.missingImageInputs} 次图片请求缺输入用量` : '';
  $('token-usage').textContent = `本页翻译 Token · 输入 ${inputCount} · 输出 ${outputCount}${estimatedLabel}${missing}`;
}

function status(text, live = false) {
  $('status-text').textContent = text;
  $('status').classList.toggle('live', live);
}

function renderControls() {
  const image = mode === 'image';
  $('audio-controls').hidden = image;
  $('image-controls').hidden = !image;
  $('target').textContent = image && $('source').value === 'auto' ? '简体中文' : languages[$('source').value];
  $('stage-title').textContent = image ? '画面文字' : '声音字幕';
  $('stage-hint').textContent = image ? '将摄像头对准招牌、菜单或书页。' : '开启音频采集后，译文会显示在这里。';
  $('mode-panel').setAttribute('aria-labelledby', `${mode}-tab`);
  for (const tab of tabs) {
    const selected = tab.dataset.mode === mode;
    tab.setAttribute('aria-selected', selected);
    tab.tabIndex = selected ? 0 : -1;
  }
  $('source').disabled = Boolean(active);
  for (const id of ['profile', 'input', 'camera', 'audio-model', 'vision-model', 'vision-consent']) $(id).disabled = Boolean(active);
  const local = browserMode();
  $('profile-hint').textContent = $('profile').value === 'fast'
    ? (local ? '连续说话约 1 秒先识别并翻译草稿，约 2.5 秒切段。停顿约 0.4 秒定稿。' : '停顿约 0.4 秒提交，连续说话约 2.5 秒切段。')
    : '停顿约 0.75 秒提交，连续说话按引擎的最大窗口切段。';
  const cloud = local && !image && settings.model === CLOUD_ASR;
  $('cloud-warning').hidden = !cloud;
  const asrError = cloud ? (asrKey(settings) ? '' : '请在推理设置填写百炼语音 Key。')
    : !image && !AsrWorker.supported ? '此浏览器不支持本地识别，可选择千问云端。' : '';
  $('token-usage').hidden = !local;
  $('audio-model-label').hidden = $('text-model-label').hidden = local || backendModels.text < 2;
  $('vision-model-label').hidden = local || !backendModels.vision;
  $('audio-model-hint').hidden = local || $('audio-model').value === 'local';
  $('vision-hint').textContent = local
    ? (settings.vision.model ? `当前视觉模型 · ${settings.vision.model}` : '请在推理设置填写视觉模型。')
    : (backendModels.vision ? '画面会发送给所选视觉模型，译文叠在原文字的位置。' : '尚未配置后端视觉模型。');
  $('translate').disabled = translatingText || (local ? !hasMt(settings) : Boolean(backendError));
  if (!active && !$('feedback').textContent) {
    $('feedback').textContent = local ? (!hasMt(settings) ? configureMt : asrError) : backendError;
  }
  for (const field of $('engine-form').querySelectorAll('input, select, button[type="submit"]')) field.disabled = Boolean(active);
  capture.disabled = active ? active.phase === 'stopping'
    : (local ? !hasMt(settings) || Boolean(asrError) : Boolean(backendError))
      || (image && (!(local ? settings.vision.model : $('vision-model').value) || !$('vision-consent').checked));
  capture.textContent = active ? { starting: '取消开启', running: '停止翻译', stopping: '正在定稿…' }[active.phase] : image ? '开始画面翻译' : '开始翻译';
  renderCaptions();
}

function switchMode(next) {
  if (next === mode) return;
  if (active) stop(active, '已停止');
  mode = next;
  const url = new URL(location.href);
  if (mode === 'image') url.searchParams.set('view', 'image');
  else url.searchParams.delete('view');
  window.history.replaceState(null, '', url);
  $('feedback').textContent = '';
  status('等待开启');
  renderControls();
}

for (const tab of tabs) {
  tab.onclick = () => switchMode(tab.dataset.mode);
  tab.onkeydown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : tabs.find((item) => item !== tab);
    switchMode(next.dataset.mode);
    next.focus();
  };
}
$('source').onchange = $('audio-model').onchange = renderControls;
$('vision-consent').onchange = renderControls;
$('profile').onchange = renderControls;
for (const id of ['show-source', 'show-previous']) $(id).onchange = renderCaptions;
$('size').oninput = () => {
  const size = $('size').value;
  $('size-value').textContent = size;
  document.documentElement.style.setProperty('--caption-size', `${size}px`);
};

capture.onclick = async () => {
  if (active) {
    const session = active;
    if (session.phase === 'starting') {
      stop(session, '已取消');
    } else if (session.segmenter) {
      session.phase = 'stopping';
      cleanupMedia(session);
      status('正在处理最后一段');
      renderControls();
      session.segmenter.flush();
      await session.finalWork;
      stop(session, '已停止', session.translationError || '');
    } else if (session.mode === 'audio' && session.socket?.readyState === WebSocket.OPEN) {
      session.phase = 'stopping';
      cleanupMedia(session);
      status('正在处理最后一段');
      renderControls();
      session.socket.send('finish');
      session.finishTimer = setTimeout(() => stop(session, '等待定稿超时'), 20000);
    } else stop(session, '已停止');
    return;
  }

  const session = { mode, local: browserMode(), settings, phase: 'starting', streams: [], abort: new AbortController() };
  active = session;
  drafts.clear();
  if (mode === 'audio') recentCaptions.length = 0;
  $('feedback').textContent = '';
  status('正在开启设备');
  renderControls();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('请通过 HTTPS 或本机 localhost 打开页面，再授权采集。');
    if (mode === 'image') await startVision(session);
    else await startAudio(session);
    if (active !== session) return;
    session.phase = 'running';
    status(session.mode === 'image' ? '正在识别画面' : session.local && settings.model === CLOUD_ASR ? '正在监听 · 千问云端' : '正在监听', true);
    renderControls();
    if (session.mode === 'image') void scanFrames(session);
    if (navigator.wakeLock) {
      navigator.wakeLock.request('screen').then((lock) => {
        if (active === session && session.phase === 'running') session.wakeLock = lock;
        else void lock.release();
      }).catch(() => {});
    }
  } catch (error) {
    if (active !== session) return;
    const denied = error.name === 'NotAllowedError';
    stop(session, '未能启动', denied ? '请授予所选音频或摄像设备的访问权限。' : error.message);
  }
};

async function retainStream(session, request, required = true) {
  const stream = await request;
  if (active !== session) {
    stream.getTracks().forEach((track) => track.stop());
    throw new DOMException('采集已取消', 'AbortError');
  }
  session.streams.push(stream);
  if (required) {
    for (const track of stream.getTracks()) track.onended = () => stop(session, '采集已结束', '音频或摄像设备已停止共享。');
  }
  return stream;
}

async function showVideo(stream) {
  video.srcObject = stream;
  video.hidden = false;
  await video.play();
}

async function startAudio(session) {
  const useSystem = $('input').value === 'system';
  if (useSystem && !navigator.mediaDevices.getDisplayMedia) throw new Error('此浏览器不支持共享系统声音，请使用麦克风。');
  const context = new AudioContext();
  session.context = context;
  const resume = context.resume();
  resume.catch(() => {});
  const stream = await retainStream(session, useSystem
    ? navigator.mediaDevices.getDisplayMedia({ video: true, audio: true, systemAudio: 'include' })
    : navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } }));
  if (!stream.getAudioTracks().length) throw new Error('共享源没有音轨。请选择带音频的标签页或屏幕，并勾选共享音频。');
  if ($('camera').checked) {
    try {
      const camera = await retainStream(session, navigator.mediaDevices.getUserMedia({ video: cameraOptions }), false);
      await showVideo(camera);
      camera.getVideoTracks()[0].onended = () => {
        if (active !== session) return;
        video.srcObject = null;
        video.hidden = true;
        renderCaptions();
      };
    } catch (error) {
      if (active !== session) throw error;
      if (video.srcObject) video.srcObject.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
      video.hidden = true;
      $('feedback').textContent = '摄像预览不可用，仍可翻译声音。';
    }
  }
  await resume;
  if (active !== session) return;
  if (session.local) await startLocalAudio(session);
  else await connectAudioSocket(session);
  if (active !== session) return;
  connectAudioInput(session, context, stream);
}

async function connectAudioSocket(session) {
  const websocket = socketUrl('/ws');
  websocket.search = new URLSearchParams({
    workspace: '1', source: $('source').value, profile: $('profile').value, model_id: $('audio-model').value,
  });
  const socket = new WebSocket(websocket);
  session.socket = socket;
  socket.onmessage = (event) => {
    if (active !== session) return;
    const result = JSON.parse(event.data);
    if (result.type === 'subtitle') receiveSubtitle(result);
    if (result.type === 'finished') stop(session, '已停止');
    if (result.type === 'error') stop(session, '识别失败', result.message);
  };
  socket.onclose = () => stop(session, '连接已断开', '可以重新开始翻译。');
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('连接翻译服务超时。')), 8000);
    socket.addEventListener('open', () => { clearTimeout(timeout); resolve(); }, { once: true });
    socket.addEventListener('close', () => { clearTimeout(timeout); reject(new Error('连接翻译服务失败。')); }, { once: true });
  });
}

function connectAudioInput(session, context, stream) {
  const { socket, segmenter } = session;
  const audioSource = context.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
  const processor = context.createScriptProcessor(2048, 1, 1);
  const mute = context.createGain();
  mute.gain.value = 0;
  session.audioSource = audioSource;
  session.processor = processor;
  session.mute = mute;
  const resample = makeResampler(context.sampleRate);
  processor.onaudioprocess = (event) => {
    if (session.phase !== 'running' || (socket && socket.readyState !== WebSocket.OPEN)) return;
    const samples = event.inputBuffer.getChannelData(0);
    if (socket && socket.bufferedAmount > 16000 * 2 * 4) {
      stop(session, '音频连接过慢', '缓冲已超过 4 秒，请重新开始。');
      return;
    }
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    const rms = Math.sqrt(energy / samples.length);
    const level = Math.max(.05, Math.min(1.1, rms * 12));
    if (segmenter && !session.heardSpeech && !session.inputChecked && context.currentTime > 4) {
      session.inputChecked = true;
      status('尚未检测到说话，请靠近麦克风或检查音频来源', true);
    }
    $('signal').style.transform = `scaleY(${level})`;
    resample(samples, (buffer) => {
      if (socket) socket.send(buffer);
      else segmenter.push(Float32Array.from(new Int16Array(buffer), (sample) => sample / 32768));
    });
  };
  audioSource.connect(processor);
  processor.connect(mute);
  mute.connect(context.destination);
}

async function startLocalAudio(session) {
  const source = $('source').value;
  const cloud = session.settings.model === CLOUD_ASR;
  if (cloud) {
    localAsr.dispose();
  } else {
    status('正在加载语音模型');
    session.loadingModel = true;
    const info = await localAsr.load(session.settings, ({ status: step, progress }) => {
      if (active !== session) return;
      if (step === 'progress_total' && Number.isFinite(progress)) status(`正在下载语音模型 ${Math.round(progress)}%`);
      if (step === 'fallback') status('正在切换至 WASM');
    }).catch(error => {
      throw new Error(error.message + ' 可在推理设置选择千问云端免下载识别。');
    });
    session.loadingModel = false;
    if (active !== session) return;
    $('feedback').textContent = `语音识别运行在 ${info.device === 'webgpu' ? 'WebGPU' : 'WASM'}。`;
  }
  const fast = $('profile').value === 'fast';
  session.finalWork = Promise.resolve();
  session.pendingFinals = 0;
  session.asrWork = Promise.resolve();
  let segment;
  let draftInFlight = false;
  const language = result => source === 'auto' ? (result.language || detectSource(result.text)) : source;
  const show = (part, text, tgt, engine) => {
    if (active !== session || part.done) return;
    const current = drafts.get(part.id);
    if (current?.engine === 'cloud' && current.tgt.startsWith(tgt)) return;
    receiveSubtitle({ id: part.id, state: 'draft', src: text, tgt, engine });
  };
  session.segmenter = new Segmenter({
    hangMs: fast ? 400 : 760, maxS: fast ? 2.5 : 8,
    draftMs: fast ? 1000 : 2200,
    onStart: () => {
      session.heardSpeech = true;
      segment = { id: crypto.randomUUID(), preview: new AbortController() };
      if (!session.pendingFinals) status('检测到说话', true);
    },
    onSegment: (samples, { state }) => {
      const part = segment;
      const segmentId = part.id;
      const cutAt = performance.now();
      const preview = state === 'draft';
      if (preview && ((cloud && !fast) || (fast && part.sent) || draftInFlight || session.pendingFinals)) return;
      if (preview) {
        draftInFlight = true;
        part.sent = true;
      }
      else if (++session.pendingFinals > 8) {
        stop(session, '处理速度低于采集速度', cloud ? '请检查网络或切换完整句模式。' : '可以切换到 Whisper tiny 后重新开始。');
        return;
      }
      const signal = preview ? AbortSignal.any([session.abort.signal, part.preview.signal]) : session.abort.signal;
      status('正在识别语音', true);
      const transcription = (cloud && preview ? Promise.resolve() : session.asrWork).then(async () => {
        if (active !== session || signal.aborted) return;
        if (cloud) return cloudTranscribe(session.settings, samples, source, signal);
        session.asrBusy = true;
        try { return await localAsr.transcribe(samples, source === 'auto' ? undefined : source); }
        finally { session.asrBusy = false; }
      });
      if (!cloud || !preview) session.asrWork = transcription.catch(() => {});
      if (preview) {
        void transcription.then(async result => {
          if (signal.aborted || !result?.text) return;
          const text = result.text;
          show(part, text, text, 'none');
          if (!fast) return;
          status('正在翻译草稿', true);
          const update = tgt => { if (!signal.aborted) show(part, text, tgt, 'cloud'); };
          const item = await localTranslation(session.settings, text, language(result), signal, update);
          if (!signal.aborted) {
            part.translated = item;
            update(item.tgt);
          }
        }).catch(error => {
          if (!signal.aborted) $('feedback').textContent = '草稿暂不可用 · ' + error.message;
        }).finally(() => { draftInFlight = false; });
        return;
      }
      transcription.catch(() => {});
      session.finalWork = session.finalWork.then(async () => {
        const result = await transcription;
        if (active !== session) return;
        part.preview.abort();
        if (!result?.text) {
          part.done = true;
          status('未识别到文字，继续监听', true);
          drafts.delete(segmentId);
          channel?.postMessage({ type: 'clear-draft', id: segmentId });
          renderCaptions();
          return;
        }
        const lang = language(result);
        status('正在翻译定稿', true);
        if (!drafts.has(segmentId)) show(part, result.text, result.text, 'none');
        let item = { src: result.text, tgt: result.text, lang: `${lang}->${targetFor(lang)}`, engine: 'none' };
        try {
          item = part.translated?.src === result.text && part.translated.lang === item.lang
            ? part.translated : await localTranslation(session.settings, result.text, lang, session.abort.signal,
              tgt => show(part, result.text, tgt, 'cloud'));
          if (active !== session) return;
          session.translationError = '';
          $('feedback').textContent = '';
        } catch (error) {
          if (active !== session) return;
          session.translationError = error.message;
          $('feedback').textContent = error.message;
        }
        part.done = true;
        if (active === session) status(session.pendingFinals > 1 ? '正在识别语音' : '正在监听', true);
        if (active === session) receiveSubtitle({ ...item, id: segmentId, state: 'committed', latency_ms: Math.round(performance.now() - cutAt) });
      }).catch((error) => stop(session, '识别失败', error.message)).finally(() => { session.pendingFinals--; });
    },
  });
}

async function localTranslation(config, text, source, signal, onPartial) {
  const lang = source === 'auto' ? detectSource(text) : source;
  const target = targetFor(lang);
  const tgt = await translateText(config, { text, source: lang, target, signal, onPartial, onUsage: recordTokenUsage });
  return { src: text, tgt, lang: `${lang}->${target}`, engine: 'cloud', model_id: config.mt.model };
}

function makeResampler(inputRate) {
  const ratio = inputRate / 16000;
  let phase = 0, sum = 0, count = 0, position = 0;
  let packet = new Int16Array(640);
  return (input, send) => {
    for (const sample of input) {
      sum += sample;
      count++;
      if (++phase < ratio) continue;
      phase -= ratio;
      const value = Math.max(-1, Math.min(1, sum / count));
      packet[position++] = value * (value < 0 ? 32768 : 32767);
      sum = count = 0;
      if (position === packet.length) {
        send(packet.buffer);
        packet = new Int16Array(640);
        position = 0;
      }
    }
  };
}

function cleanupMedia(session) {
  for (const stream of session.streams.splice(0)) stream.getTracks().forEach((track) => track.stop());
  if (session.processor) session.processor.onaudioprocess = null;
  for (const node of [session.audioSource, session.processor, session.mute]) node?.disconnect();
  if (session.context && session.context.state !== 'closed') void session.context.close().catch(() => {});
  if (session.wakeLock) void session.wakeLock.release().catch(() => {});
  session.audioSource = session.processor = session.mute = session.context = session.wakeLock = null;
  video.srcObject = null;
  video.hidden = true;
  $('signal').style.transform = '';
}

function stop(session, label, message = '') {
  if (active !== session) return;
  active = null;
  session.abort.abort();
  if (session.loadingModel || session.asrBusy) localAsr.dispose();
  if (session.local) for (const id of drafts.keys()) channel?.postMessage({ type: 'clear-draft', id });
  clearTimeout(session.finishTimer);
  clearTimeout(session.visionTimer);
  if (session.socket && session.socket.readyState < WebSocket.CLOSING) session.socket.close();
  cleanupMedia(session);
  $('regions').replaceChildren();
  drafts.clear();
  status(label);
  $('feedback').textContent = message;
  renderControls();
}

async function startVision(session) {
  const stream = await retainStream(session, navigator.mediaDevices.getUserMedia({ video: cameraOptions }));
  await showVideo(stream);
  session.canvas = document.createElement('canvas');
  session.lastRegions = [];
}

async function scanFrames(session) {
  let delay = 1800;
  try {
    if (!video.videoWidth || !video.videoHeight) return;
    const canvas = session.canvas;
    const scale = Math.min(1, 1024 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    const source = $('source').value;
    const dataUrl = canvas.toDataURL('image/jpeg', .78);
    const target = source === 'zh' ? 'en' : 'zh';
    const signal = session.abort.signal;
    const payload = session.local
      ? await translateImage(session.settings, { dataUrl, source, target, signal, onUsage: recordTokenUsage })
      : await request('/api/vision', { image: dataUrl, source, target, model_id: $('vision-model').value }, signal);
    if (active !== session) return;
    session.lastRegions = payload.regions;
    renderRegions();
    $('feedback').textContent = payload.regions.length ? '' : '当前画面还没有识别到文字。';
  } catch (error) {
    if (active !== session) return;
    session.lastRegions = [];
    renderRegions();
    $('feedback').textContent = error.message;
    delay = 4500;
  } finally {
    if (active === session) session.visionTimer = setTimeout(() => scanFrames(session), delay);
  }
}

function renderRegions() {
  if (mode !== 'image' || !active?.lastRegions || !video.videoWidth) return;
  const box = stage.getBoundingClientRect();
  const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
  const width = video.videoWidth * scale;
  const height = video.videoHeight * scale;
  $('regions').replaceChildren(...active.lastRegions.map((region) => {
    const node = document.createElement('span');
    node.className = 'region';
    node.textContent = region.translation;
    node.title = region.text;
    node.style.left = `${(box.width - width) / 2 + region.x * width}px`;
    node.style.top = `${(box.height - height) / 2 + region.y * height}px`;
    node.style.maxWidth = `${width - region.x * width}px`;
    node.style.minWidth = `${region.width * width}px`;
    node.style.minHeight = `${region.height * height}px`;
    return node;
  }));
}
new ResizeObserver(renderRegions).observe(stage);

function receiveSubtitle(item) {
  if (active?.local) channel?.postMessage({ ...item, type: 'subtitle' });
  if (item.state === 'draft') {
    drafts.set(item.id, item);
    while (drafts.size > 3) drafts.delete(drafts.keys().next().value);
  } else {
    drafts.delete(item.id);
    recentCaptions.push(item);
    if (recentCaptions.length > 2) recentCaptions.shift();
    addRecord(item);
    if (typeof item.latency_ms === 'number') {
      latencyTotal += item.latency_ms;
      latencyCount++;
      latencyLast = item.latency_ms;
      $('metrics').textContent = `${latencyCount} 段定稿 · 平均 ${Math.round(latencyTotal / latencyCount)} ms · 最近 ${latencyLast} ms`;
    }
  }
  renderCaptions();
}

function renderCaptions() {
  $('captions').replaceChildren();
  const recent = mode === 'audio' ? recentCaptions : [];
  const latest = drafts.size && mode === 'audio' ? Array.from(drafts.values()).at(-1) : null;
  const current = latest ?? recent.at(-1);
  const previous = latest ? recent.at(-1) : recent.at(-2);
  $('idle').hidden = !video.hidden || Boolean(current);
  for (const [item, style] of [[previous, 'previous'], [current, latest ? 'draft' : 'committed']]) {
    if (!item || (style === 'previous' && !$('show-previous').checked)) continue;
    const node = document.createElement('div');
    node.className = `caption ${style}`;
    if ($('show-source').checked && item.engine !== 'none') {
      const original = document.createElement('small');
      original.textContent = item.src;
      node.append(original);
    }
    node.append(item.tgt);
    $('captions').append(node);
  }
}

function addRecord(item) {
  history.push(item);
  $('history-empty').hidden = true;
  $('copy').disabled = false;
  const record = document.createElement('li');
  const original = document.createElement('p');
  original.className = 'entry-source';
  original.textContent = item.src;
  const translation = document.createElement('p');
  translation.textContent = item.engine === 'none' ? '译文不可用' : item.tgt;
  const details = document.createElement('p');
  details.className = 'entry-meta';
  const engine = { local: '本地', cloud: '云端', none: '仅原文' }[item.engine];
  details.textContent = `${item.lang.replace('->', ' → ')} · ${modelLabels.get(item.model_id) ?? item.model_id ?? engine}`;
  record.append(original, translation, details);
  $('entries').append(record);
  $('entries').scrollTop = $('entries').scrollHeight;
}

$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(history.map((item) => `${item.src}\n${item.engine === 'none' ? '译文不可用' : item.tgt}`).join('\n\n'));
    $('copy-status').textContent = '已复制翻译记录。';
  } catch {
    $('copy-status').textContent = '浏览器未允许访问剪贴板，请手动选中记录复制。';
  }
};

async function request(url, data, signal) {
  const response = await fetch(backendUrl(url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal });
  const body = await response.json();
  if (!response.ok) throw new Error(typeof body.detail === 'string' ? body.detail : '翻译请求失败，请稍后重试。');
  return body;
}

$('text-form').onsubmit = async (event) => {
  event.preventDefault();
  const output = $('text-result');
  translatingText = true;
  $('translate').disabled = true;
  output.hidden = false;
  output.textContent = '正在翻译…';
  try {
    const text = $('text-input').value.trim();
    if (!text) throw new Error('请输入待翻译文字。');
    const source = $('source').value;
    const item = browserMode() ? await localTranslation(settings, text, source)
      : await request('/api/translate', { text, source, model_id: $('text-model').value });
    addRecord(item);
    output.textContent = item.tgt;
  } catch (error) {
    output.textContent = error.message;
  } finally {
    translatingText = false;
    renderControls();
  }
};

$('fullscreen').onclick = async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  else if (stage.classList.contains('expanded')) stage.classList.remove('expanded');
  else if (stage.requestFullscreen) {
    try { await stage.requestFullscreen(); }
    catch { stage.classList.add('expanded'); }
  } else stage.classList.add('expanded');
  updateFullscreenLabel();
};
function updateFullscreenLabel() {
  $('fullscreen').textContent = document.fullscreenElement || stage.classList.contains('expanded') ? '退出全屏' : '全屏';
}
document.addEventListener('fullscreenchange', updateFullscreenLabel);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    stage.classList.remove('expanded');
    updateFullscreenLabel();
  }
});
window.addEventListener('pagehide', () => { if (active) stop(active, '已停止'); });

renderControls();
if (backendConfigured) fetch(backendUrl('/api/models')).then((response) => {
  if (!response.ok) throw new Error('无法读取服务配置。');
  return response.json();
}).then(({ models }) => {
  const text = models.filter((model) => model.kind === 'text');
  const vision = models.filter((model) => model.kind === 'vision');
  for (const model of models) modelLabels.set(model.id, model.label);
  for (const [id, options] of [['audio-model', text], ['text-model', text], ['vision-model', vision]]) {
    $(id).replaceChildren(...options.map((model) => new Option(model.label, model.id)));
  }
  backendModels = { text: text.length, vision: vision.length };
  renderControls();
}).catch(() => {
  backendError = '无法连接推理后端，请检查服务地址和浏览器访问权限。';
  renderControls();
});
