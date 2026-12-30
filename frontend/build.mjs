// Cloudflare Pages 构建脚本：把仓库的 web/ 源码编译成 dist/ 静态站点。
// 本目录刻意不含 pyproject.toml，因此 Pages 的依赖检测只会走 Node，不会尝试安装 Python 后端。
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '../web');
const dist = join(here, 'dist');

const backend = process.env.SIMULCAST_BACKEND_URL?.trim() ?? '';
let backendOrigin = '';
if (backend) {
  const url = new URL(backend);
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error('SIMULCAST_BACKEND_URL 必须是 HTTPS origin，例如 https://asr.example.com');
  }
  backendOrigin = url.origin;
}

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, 'static'), { recursive: true });
await mkdir(join(dist, 'subs'), { recursive: true });

// 部署配置注入 deployment.js：未配置后端时，前端会给出明确提示而不是静默失败。
const deployment = `export const pages = true;\nexport const backendOrigin = ${JSON.stringify(backendOrigin)};\n`;
await writeFile(join(dist, 'static/deployment.js'), deployment);

const copies = [
  [join(web, 'index.html'), join(dist, 'index.html')],
  [join(web, 'subs.html'), join(dist, 'subs/index.html')],
  [join(web, 'app.js'), join(dist, 'static/app.js')],
  [join(web, 'backend.js'), join(dist, 'static/backend.js')],
  [join(web, 'local.js'), join(dist, 'static/local.js')],
  [join(web, 'local-asr-worker.js'), join(dist, 'static/local-asr-worker.js')],
  [join(web, 'studio.css'), join(dist, 'static/studio.css')],
];
await Promise.all(copies.map(([from, to]) => copyFile(from, to)));

const html = await readFile(join(dist, 'index.html'), 'utf8');
if (!/id="audio-model"/.test(html)) throw new Error('index.html 缺少模型选择控件，前端源码可能不完整');

const built = [...copies.map(([, to]) => to), join(dist, 'static/deployment.js')];
console.log(`Cloudflare Pages build ready (${backendOrigin ? '后端 ' + backendOrigin : '未配置后端'}):`);
for (const file of built) console.log('  ', file.replace(here, 'frontend'));
