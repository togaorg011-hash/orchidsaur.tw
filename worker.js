// Cloudflare Worker 的入口：/api/… 交給後台程式，其他（網頁、圖片）直接給靜態檔案
import { handleApi } from './server/api.js';

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/api' || path.startsWith('/api/')) return handleApi(request, env);
    return env.ASSETS.fetch(request);
  }
};
