// Serve only the built app on this computer, including its offline worker.
import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const defaultProject = fileURLToPath(new URL('./source/', import.meta.url));
const mime = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

export async function serve(port = 0, project = defaultProject) {
  const root = await realpath(resolve(project, 'dist'));
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const file = resolve(root, path === '/' ? 'index.html' : '.' + path);
      const type = mime[extname(file)];
      if (
        !type ||
        !['GET', 'HEAD'].includes(req.method) ||
        !file.startsWith(root + sep) ||
        (await realpath(file)) !== file
      ) {
        res.writeHead(404).end();
        return;
      }
      const body = await readFile(file);
      res.writeHead(200, {
        'Content-Type': type + (type.startsWith('text/') ? '; charset=utf-8' : ''),
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': body.length,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done));
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/',
    close: () => new Promise((done) => server.close(done)),
  };
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log((await serve(Number(process.argv[2] ?? 41783), process.argv[3])).url);
}
