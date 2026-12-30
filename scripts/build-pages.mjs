import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'dist');
const backend = process.env.SIMULCAST_BACKEND_URL?.trim();
let backendOrigin = '';
if (backend) {
  const url = new URL(backend);
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error('SIMULCAST_BACKEND_URL 必须是 HTTPS origin，例如 https://asr.example.com');
  }
  backendOrigin = url.origin;
}

await mkdir(join(output, 'static'), { recursive: true });
await mkdir(join(output, 'subs'), { recursive: true });
await Promise.all([
  copyFile(join(root, 'web/index.html'), join(output, 'index.html')),
  copyFile(join(root, 'web/subs.html'), join(output, 'subs/index.html')),
  ...['app.js', 'backend.js', 'studio.css'].map((name) => copyFile(join(root, 'web', name), join(output, 'static', name))),
  writeFile(join(output, 'static/deployment.js'),
    `export const pages = true;\nexport const backendOrigin = ${JSON.stringify(backendOrigin)};\n`),
]);
console.log(`Cloudflare Pages build ready: ${output}`);
