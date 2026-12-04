// e2e/server.js — tiny static server for mocked browser tests (no deps).
// Serves the repo root over HTTP so pages can fetch() templates + assets.
// All /api/* calls are intercepted by Playwright route mocks (see e2e/*.spec.js)
// and NEVER reach a real backend — these are mocked-provider tests.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p === '/customize') p = '/customize.html';
    if (p === '/checkout') p = '/checkout.html';
    if (p === '/generator') p = '/generator.html';
    if (p === '/admin') p = '/admin.html';
    const file = path.normalize(path.join(ROOT, p));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    res.writeHead(500);
    res.end('error');
  }
});

const PORT = Number(process.env.E2E_PORT || 1987);
server.listen(PORT, () => console.log(`e2e static server on http://localhost:${PORT}`));
