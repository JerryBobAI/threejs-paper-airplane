// 极简静态服务器：Cache-Control: no-store 防缓存旧版；绑 0.0.0.0 供局域网手机访问
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const ROOT = new URL('.', import.meta.url).pathname;
const PORT = 8461; // threejs-paper-airplane 固定端口，禁漂移

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.hdr': 'application/octet-stream',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
    if (p.split('/').some((seg) => seg.startsWith('.'))) throw new Error('forbidden');
    const file = normalize(join(ROOT, p).normalize('NFC'));
    if (!file.startsWith(ROOT)) throw new Error('forbidden');
    const buf = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  } catch {
    res.writeHead(404, { 'Cache-Control': 'no-store' });
    res.end('404');
  }
}).listen(PORT, '0.0.0.0', () => console.log(`threejs-paper-airplane serving :${PORT} (no-store, 0.0.0.0)`));
