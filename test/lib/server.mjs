// Two local origins: the page on http://localhost:<port> and a "CDN" on http://127.0.0.1:<port>.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IMAGES, SVG_ICON } from './images.mjs';
import { makePdf } from '../fixtures/pdf.mjs';

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function serve() {
  const servers = [];
  let cdn = '';
  const handler = async (request, response) => {
    const url = new URL(request.url, 'http://fixtures');
    const name = url.pathname.slice(1);
    await sleep(Number(url.searchParams.get('delay') || 0));
    response.setHeader('cache-control', 'no-store');
    if (name.startsWith('cors/')) response.setHeader('access-control-allow-origin', '*');
    const file = name.replace(/^cors\//, '');
    if (url.searchParams.has('csp')) response.setHeader('content-security-policy', url.searchParams.get('csp'));

    if (file.startsWith('img/')) {
      const image = file.slice(4);
      if (image === 'icon.svg') {
        response.setHeader('content-type', 'image/svg+xml');
        return response.end(SVG_ICON);
      }
      if (IMAGES[image]) {
        response.setHeader('content-type', 'image/png');
        return response.end(IMAGES[image]);
      }
    }
    if (file === 'huge.css') {
      // too many rules to rewrite in one go; the last one must make it too
      response.setHeader('content-type', 'text/css');
      let css = '';
      for (let i = 0; i < 8000; i++) css += `.h${i} { color: #333; background: #fff; border: 1px solid #ddd }\n`;
      return response.end(css + '.last { background: #fafafa }');
    }
    if (file === 'unreadable.css') {
      // no CORS, and larger than the worker copies: Dusk can neither read it nor mirror it
      response.setHeader('content-type', 'text/css');
      const rules = url.searchParams.has('harmless') ? '.nowhere { color: red }'
        : 'body { background: #fff } .card { background: #f4f4f4 }';
      return response.end(`${rules}\n/*${' '.repeat(4.5 * 1024 * 1024)}*/`);
    }
    if (file.endsWith('.pdf')) {
      response.setHeader('content-type', 'application/pdf');
      return response.end(makePdf());
    }
    const target = path.join(FIXTURES, path.basename(file));
    if (!fs.existsSync(target)) {
      response.statusCode = 404;
      return response.end('not found');
    }
    response.setHeader('content-type', TYPES[path.extname(target)] || 'application/octet-stream');
    const body = fs.readFileSync(target, 'utf8').replaceAll('{{CDN}}', cdn);
    // ?stream=ms sends the head and the first part of the body, then the rest later.
    const stream = Number(url.searchParams.get('stream') || 0);
    if (stream) {
      const cut = body.indexOf('<!--stream-->');
      response.write(body.slice(0, cut) + ' '.repeat(4096));
      await sleep(stream);
      return response.end(body.slice(cut));
    }
    response.end(body);
  };

  const listen = () =>
    new Promise((resolve) => {
      const server = http.createServer(handler);
      servers.push(server);
      server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
  const port = await listen();
  cdn = `http://127.0.0.1:${await listen()}`;
  return {
    url: `http://localhost:${port}`,
    ip: `http://127.0.0.1:${port}`,
    cdn,
    close() {
      for (const server of servers) {
        server.closeAllConnections();
        server.close();
      }
    },
  };
}
