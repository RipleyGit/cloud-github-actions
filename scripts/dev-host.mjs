// 本地模拟宿主：不装 CloudCLI 也能在浏览器里调试插件。
// 用法：npm run build && node scripts/dev-host.mjs [项目路径] [端口]
// 行为与宿主一致：启动 dist/backend.js 并等待 ready 信号，把 /rpc/* 转发到插件后端，
// 页面通过 import() 加载 dist/frontend.js 并调用 mount(container, api)。
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectPath = path.resolve(process.argv[2] ?? process.cwd());
const hostPort = Number(process.argv[3] ?? 5174);

function startBackend() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'dist/backend.js')], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'development', PLUGIN_NAME: 'cloud-github-actions' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const timer = setTimeout(() => reject(new Error('backend did not report ready within 10s')), 10000);
    let buf = '';
    child.stdout.on('data', d => {
      buf += d;
      for (const line of buf.split('\n')) {
        try {
          const msg = JSON.parse(line);
          if (msg.ready && typeof msg.port === 'number') {
            clearTimeout(timer);
            resolve({ child, port: msg.port });
          }
        } catch { /* 还没收到完整的一行 */ }
      }
    });
    child.on('exit', code => reject(new Error(`backend exited with code ${code}`)));
  });
}

const page = () => `<!doctype html>
<html><head><meta charset="utf-8"><title>cloud-github-actions dev host</title>
<style>html,body{margin:0;height:100%;background:#000}#bar{font:12px sans-serif;color:#aaa;padding:4px 8px}
#root{height:calc(100% - 26px)}</style></head>
<body><div id="bar">dev host · project: ${projectPath.replace(/</g, '&lt;')} ·
<button onclick="__setTheme('dark')">dark</button><button onclick="__setTheme('light')">light</button></div>
<div id="root"></div>
<script type="module">
import { mount } from '/frontend.js';
const listeners = new Set();
let ctx = { theme: 'dark', project: { name: 'dev', path: ${JSON.stringify(projectPath)} }, session: null };
const api = {
  get context() { return ctx; },
  onContextChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  async rpc(method, p, body) {
    const res = await fetch('/rpc/' + String(p).replace(/^\\//, ''), {
      method: method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error('RPC error ' + res.status);
    return res.json();
  },
};
window.__setTheme = t => { ctx = { ...ctx, theme: t }; listeners.forEach(cb => cb(ctx)); };
mount(document.getElementById('root'), api);
</script></body></html>`;

const { child, port } = await startBackend();

const server = http.createServer((req, res) => {
  const url = req.url ?? '/';
  if (url === '/' || url.startsWith('/?')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page());
    return;
  }
  if (url === '/frontend.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' });
    fs.createReadStream(path.join(root, 'dist/frontend.js')).pipe(res);
    return;
  }
  if (url.startsWith('/rpc/')) {
    const upstream = http.request({
      hostname: '127.0.0.1', port, path: url.slice('/rpc'.length), method: req.method,
      headers: { 'content-type': req.headers['content-type'] ?? 'application/json' },
    }, up => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    upstream.on('error', e => res.writeHead(502).end(String(e)));
    req.pipe(upstream);
    return;
  }
  res.writeHead(404).end();
});

server.listen(hostPort, '127.0.0.1', () => {
  console.log(`dev host: http://127.0.0.1:${hostPort}/  (plugin backend on ${port}, project ${projectPath})`);
});

const stop = () => { child.kill(); server.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
