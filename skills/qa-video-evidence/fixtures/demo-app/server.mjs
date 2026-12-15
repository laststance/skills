/**
 * Demo app server for the qa-video-evidence e2e test.
 *
 * Serves index.html and answers /data.json with {"ok":true} after 500 ms, so
 * the video shows a real API call with a known duration. Listens on
 * 127.0.0.1 at $PORT (0 picks a free port) and prints its URL on stdout.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const html = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.html'));

const server = http.createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://127.0.0.1');
  if (pathname === '/' || pathname === '/index.html') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
    return;
  }
  if (pathname === '/data.json') {
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
    }, 500);
    return;
  }
  // No favicon: a 404 here would add a console error to the run.
  if (pathname === '/favicon.ico') {
    response.writeHead(204);
    response.end();
    return;
  }
  response.writeHead(404);
  response.end();
});

server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${server.address().port}/`);
});
