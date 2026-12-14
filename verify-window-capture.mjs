// 窓キャプチャ検証: Xvfb 上の demo_earth「EARTH (demo)」窓を
// Chrome の --auto-select-desktop-capture-source で自動選択し、
// WebX68k の背景に合成されることを撮影する(ピッカー操作の代替)。
// 前提: DISPLAY に Xvfb が立っていて demo_earth が起動済みであること。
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
  headless: false,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--window-size=1280,1000',
    '--window-position=0,0',
    '--autoplay-policy=no-user-gesture-required',
    '--auto-select-desktop-capture-source=EARTH (demo)',
  ],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 960 });
page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text()); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

await page.goto(`http://127.0.0.1:${port}/?system=1&run=1`, { waitUntil: 'load' });
// Human68k 起動待ち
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

// 設定UI経由で有効化+窓キャプチャ選択(実ユーザーの操作経路)
await page.evaluate(() => document.getElementById('btn-settings')?.click());
await new Promise((r) => setTimeout(r, 500));
await page.evaluate(() => {
  const enabled = document.getElementById('cfg-superimpose-enabled');
  if (!enabled.checked) enabled.click();
  const source = document.getElementById('cfg-superimpose-source');
  source.value = 'display';
  source.dispatchEvent(new Event('change', { bubbles: true }));
});
await new Promise((r) => setTimeout(r, 3000));

const stats = await page.evaluate(() => {
  const bg = document.getElementById('superimpose-bg');
  const video = bg?.querySelector('video');
  return {
    bgHidden: bg?.hidden,
    bgChild: bg?.firstElementChild?.tagName,
    videoSize: video ? [video.videoWidth, video.videoHeight] : null,
    videoReadyState: video?.readyState,
    stageClass: document.querySelector('.stage')?.className,
  };
});
console.log(JSON.stringify(stats, null, 2));

// 設定を閉じて合成結果を撮影
await page.evaluate(() => document.getElementById('settings-close')?.click());
await new Promise((r) => setTimeout(r, 1000));
await page.screenshot({ path: path.join(import.meta.dirname, 'superimpose-window-capture.png') });

await browser.close();
server.close();
