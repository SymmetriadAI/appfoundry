// Package the verified browser build as one file for local, serverless use.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { defaultProject } from './serve.mjs';
import assert from 'node:assert/strict';

export async function packageApp(project, output) {
  const dist = resolve(project, 'dist');
  const read = (file) => readFile(resolve(dist, file), 'utf8');
  const { outputFiles } = await build({
    entryPoints: [resolve(dist, 'assets/main.js')],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2022',
    charset: 'utf8',
    legalComments: 'none',
  });
  let js = outputFiles[0].text.replace(
    /"serviceWorker" in navigator/g,
    'location.protocol !== "file:" && "serviceWorker" in navigator'
  );
  let html = await read('index.html');
  const css = await read('assets/style.css');
  for (const file of ['mark.svg', 'harvest.svg', 'empty-fridge.svg']) {
    const data = 'data:image/svg+xml;base64,' + Buffer.from(await read(file)).toString('base64');
    html = html.replaceAll('/' + file, data);
    js = js.replaceAll('/' + file, data);
  }
  assert.ok(!/<\/script/i.test(js) && !/<\/style/i.test(css));
  const hash = (value) => "'sha256-" + createHash('sha256').update(value).digest('base64') + "'";
  const policy = [
    "default-src 'none'",
    'script-src ' + hash(js),
    'style-src ' + hash(css),
    'img-src data:',
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  html = html
    .replace(/(<meta http-equiv="Content-Security-Policy" content=")[^"]+"/, '$1' + policy + '"')
    .replace('<link rel="stylesheet" href="/assets/style.css">', () => '<style>' + css + '</style>')
    .replace(
      '<script type="module" src="/assets/main.js"></script>',
      () => '<script type="module">' + js + '</script>'
    );
  assert.ok(html.includes(policy) && html.includes(js) && html.includes(css));
  await writeFile(output, html);
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await packageApp(process.argv[2] ?? defaultProject, new URL('./鲜格.html', import.meta.url));
}
