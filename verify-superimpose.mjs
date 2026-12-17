// 試作検証: dist を配信し、Human68k 起動後に背景カメラ(既定ソース)を開始し、
// ゲスト canvas の透明化と背景合成を確認する。
// 実カメラは使えないため、getUserMedia / getDisplayMedia を合成 canvas の
// captureStream で差し替える(実デバイスの確認は実機で行う)。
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

// 背景窓の代役: 青い地球風の合成映像を getDisplayMedia として返す。
await page.evaluateOnNewDocument(() => {
  const c = document.createElement('canvas');
  c.width = 960; c.height = 720;
  const x = c.getContext('2d');
  let t = 0;
  const draw = () => {
    t += 1;
    const g = x.createLinearGradient(0, 0, 0, 720);
    g.addColorStop(0, '#06204a'); g.addColorStop(1, '#0a4d8f');
    x.fillStyle = g; x.fillRect(0, 0, 960, 720);
    x.fillStyle = '#2e8b57';
    x.beginPath(); x.arc(480 + Math.sin(t / 30) * 60, 360, 210, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#ffffff';
    for (let i = 0; i < 60; i++) x.fillRect((i * 173) % 960, (i * 97) % 720, 2, 2);
  };
  draw();
  setInterval(draw, 100);
  const stream = c.captureStream(30);
  Object.defineProperty(navigator, 'mediaDevices', {
    value: {
      getDisplayMedia: async () => stream,
      getUserMedia: async () => stream,
      enumerateDevices: async () => [
        { kind: 'videoinput', deviceId: 'fake-hdmi', label: 'Fake HDMI Capture' },
      ],
    },
    configurable: true,
  });
});

const crop = process.env.CROP ? `&crop=${process.env.CROP}` : '';
await page.goto(`http://127.0.0.1:${port}/?system=1&run=1&superimpose=1${crop}`, { waitUntil: 'load' });
// Human68k の起動文字(明るい画素)が出るまで待つ
for (let i = 0; i < 30; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  const bright = await page.evaluate(() => {
    const c = document.getElementById('screen');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let j = 0; j < d.length; j += 16) if (d[j] + d[j + 1] + d[j + 2] > 300) n++;
    return n;
  });
  console.log(`poll ${i}: bright(sampled)=${bright}`);
  if (bright > 200) break;
}

async function collectStats(label) {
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
  console.log(label, JSON.stringify(stats));
  return stats;
}

// 背景未選択の間はキーイングされず通常表示(透明画素なし)であること
const before = await collectStats('before-pick');

// 設定から「カメラを開始」(差し替え済み getUserMedia が即座に返す)
await page.evaluate(() => document.getElementById('btn-settings')?.click());
await new Promise((r) => setTimeout(r, 400));
await page.evaluate(() => document.getElementById('cfg-superimpose-pick')?.click());
await new Promise((r) => setTimeout(r, 800));
await page.evaluate(() => document.getElementById('settings-close')?.click());
await new Promise((r) => setTimeout(r, 1500));

const after = await collectStats('after-pick');
await page.screenshot({ path: path.join(import.meta.dirname, process.env.SHOT ?? 'superimpose-demo.png') });

// 設定ダイアログも撮影する
await page.evaluate(() => document.getElementById('btn-settings')?.click());
await new Promise((r) => setTimeout(r, 600));
await page.screenshot({ path: path.join(import.meta.dirname, 'superimpose-settings.png') });

const ok = before.transparent === 0 && after.transparent > after.total * 0.9
  && after.bgHidden === false && after.bgChild === 'VIDEO';
console.log(ok ? 'VERIFY OK' : 'VERIFY FAILED');

await browser.close();
server.close();
process.exit(ok ? 0 : 1);
