#!/usr/bin/env node
// 零依赖静态服务器：node serve.js [port] [host]
// 默认 http://127.0.0.1:8081 ，host 传 0.0.0.0 可供局域网访问。
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PORT = Number(process.argv[2] || process.env.PORT || 8081);
const HOST = process.argv[3] || process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

const server = http.createServer((req, res) => {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end('Bad Request');
    return;
  }

  // 目录穿越防护
  let filePath = path.normalize(path.join(ROOT, urlPath));
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, st) => {
    if (!err && st.isDirectory()) filePath = path.join(filePath, 'index.html');

    fs.readFile(filePath, (err2, buf) => {
      if (err2) {
        // 单页应用回退到 index.html（仅对无扩展名的路径）
        if (!path.extname(urlPath)) {
          fs.readFile(path.join(ROOT, 'index.html'), (err3, html) => {
            if (err3) return res.writeHead(404).end('Not Found');
            res.writeHead(200, {
              'Content-Type': MIME['.html'],
              'Cache-Control': 'no-cache',
              'Content-Length': html.length
            });
            res.end(html);
          });
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not Found: ' + urlPath);
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const isHtml = ext === '.html' || ext === '.htm';
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        // 开发期避免缓存旧构建
        'Cache-Control': isHtml ? 'no-cache, must-revalidate' : 'public, max-age=3600',
        'Content-Length': buf.length,
        'Access-Control-Allow-Origin': '*'
      });
      if (req.method === 'HEAD') return res.end();
      res.end(buf);
    });
  });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`[serve] 端口 ${PORT} 已被占用，换一个：node serve.js ${PORT + 1}`);
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, HOST, () => {
  console.log(`[serve] 根目录  ${ROOT}`);
  console.log(`[serve] 监听    http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
  if (HOST === '0.0.0.0') console.log(`[serve] 局域网  http://<本机IP>:${PORT}`);
});
