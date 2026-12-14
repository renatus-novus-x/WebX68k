// 試作検証: dist を配信し、Human68k 起動+スーパーインポーズ有効化で
// ゲスト canvas の透明化を確認する(背景の窓キャプチャは実デスクトップ要)。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const root = path.join(import.meta.dirname, 'dist');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.png': 'image/png', '.json': 'application/json',
  '.dat': 'application/octet-stream', '.xdf': 'application/octet-stream',
  '.sys': 'application/octet-stream', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let file = path.join(root, decodeURIComponent(url.pathname));
  if (url.pathname === '/') file = path.join(root, 'index.html');
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/home/hatch/workspace/tools/chrome/opt/google/chrome/chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 960 });
page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text()); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

const crop = process.env.CROP ? `&crop=${process.env.CROP}` : '';
await page.goto(`http://127.0.0.1:${port}/?system=1&run=1&superimpose=1${crop}`, { waitUntil: 'load' });
// Human68k のプロンプトが出るまで待つ(テキスト画面ダンプが読めるようになるまで+余裕)
for (let i = 0; i < 30; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  const opaque = await page.evaluate(() => {
    const c = document.getElementById('screen');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let j = 3; j < d.length; j += 16) if (d[j] === 255) n++;
    return n;
  });
  console.log(`poll ${i}: opaque(sampled)=${opaque}`);
  if (opaque > 200) break;
}

const stats = await page.evaluate(() => {
  const canvas = document.getElementById('screen');
  const ctx = canvas.getContext('2d');
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let transparent = 0, opaque = 0, semi = 0;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] === 0) transparent++;
    else if (d[i] === 255) opaque++;
    else semi++;
  }
  const bg = document.getElementById('superimpose-bg');
  const sharp = document.getElementById('screen-sharp');
  return {
    canvas: [canvas.width, canvas.height],
    transparent, opaque, semi,
    total: canvas.width * canvas.height,
    bgHidden: bg?.hidden, bgChild: bg?.firstElementChild?.tagName,
    stageClass: document.querySelector('.stage')?.className,
    sharpHidden: sharp?.hidden,
    bgTransform: bg?.firstElementChild?.style.transform,
  };
});
console.log(JSON.stringify(stats, null, 2));
await page.screenshot({ path: path.join(import.meta.dirname, process.env.SHOT ?? 'superimpose-demo.png') });

// 設定ダイアログも撮影する
await page.evaluate(() => document.getElementById('btn-settings')?.click());
await new Promise((r) => setTimeout(r, 600));
await page.screenshot({ path: path.join(import.meta.dirname, 'superimpose-settings.png') });

await browser.close();
server.close();
