import { pages, backendOrigin } from './deployment.js';

export const backendConfigured = !pages || Boolean(backendOrigin);

export function backendUrl(path) {
  return new URL(path, backendOrigin || location.origin);
}

export function socketUrl(path) {
  const url = backendUrl(path);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url;
}
