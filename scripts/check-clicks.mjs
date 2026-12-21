// Real-input checks of the globe in a headless Chrome over the DevTools protocol.
// usage: node check.mjs <profile dir>
import { spawn } from 'node:child_process';

const [dir] = process.argv.slice(2);
const PORT = 9334;
const URL_ = 'http://localhost:5173/anking-globe/?theme=light';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${dir}`, '--window-size=1280,800',
  '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run', '--mute-audio', 'about:blank',
], { stdio: 'ignore' });
process.on('exit', () => chrome.kill());

let page;
for (let i = 0; i < 40 && !page; i++) {
  await sleep(250);
  page = await fetch(`http://127.0.0.1:${PORT}/json/list`).then(r => r.json()).then(l => l.find(t => t.type === 'page')).catch(() => null);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let seq = 0;
const waiting = new Map();
ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) waiting.get(m.id)?.(m.result ?? m); };
const send = (method, params = {}) => new Promise(res => { waiting.set(++seq, res); ws.send(JSON.stringify({ id: seq, method, params })); });
const js = async e => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.value;

const SHOWN = `[...document.querySelectorAll('.marker')].filter(m => !m.dataset.more && m.style.display !== 'none' && +m.style.opacity > 0.9)`;
const spot = name => js(`(() => { const m = ${SHOWN}.find(m => m.getAttribute('aria-label') === ${JSON.stringify(name)}); if (!m) return null; const r = m.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
// A clear photo with nothing drawn over its centre
const clear = () => js(`(() => { for (const m of ${SHOWN}) { const r = m.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; if (m.contains(document.elementFromPoint(x, y))) return m.getAttribute('aria-label'); } })()`);
const selected = () => js(`document.querySelector('.marker[aria-pressed="true"]')?.getAttribute('aria-label') || null`);
const pin = () => js(`parseFloat(getComputedStyle(document.querySelector('.markers')).getPropertyValue('--pin'))`);
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
const touch = (type, points) => send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id = 0]) => ({ x, y, id })) });

const log = [];
const say = (ok, label, detail) => log.push(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${detail}`);
const load = async () => {
  await send('Page.navigate', { url: URL_ });
  await sleep(6000);
  // Auto-rotate off, so a photo only moves when the test moves it
  await js(`[...document.querySelectorAll('button')].find(b => /pause|turning|rotat/i.test(b.getAttribute('aria-label') || b.title || ''))?.click()`);
  await sleep(500);
};

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await load();

// 1. A real mouse press on a photo opens its card, and a second press closes it
let name = await clear();
let [x, y] = await spot(name);
await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y); await sleep(60); await mouse('mouseReleased', x, y);
await sleep(2500);
say((await selected()) === name, 'mouse press on a photo', `pressed ${name}, selected ${await selected()}`);
await js(`document.querySelector('.member-card button')?.click()`);
await sleep(2500);

// 2. A mouse drag that starts on a photo turns the globe and selects nobody
await load();
name = await clear();
[x, y] = await spot(name);
await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y);
for (let i = 1; i <= 20; i++) { await mouse('mouseMoved', x + i * 10, y, { buttons: 1 }); await sleep(16); }
await mouse('mouseReleased', x + 200, y);
await sleep(800);
let after = await spot(name);
say(after && after[0] - x > 120 && !(await selected()), 'mouse drag from a photo', `photo moved ${after ? Math.round(after[0] - x) : '?'}px, selected ${await selected()}`);

// 3. A wheel over a photo zooms the globe and is cancelled for the page
await load();
name = await clear();
[x, y] = await spot(name);
await js(`window.__w = []; window.addEventListener('wheel', e => setTimeout(() => __w.push(e.defaultPrevented)), true)`);
const pinBefore = await pin();
await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: -300 });
await sleep(1200);
say((await js(`__w.length > 0 && __w.every(Boolean)`)) && (await pin()) > pinBefore, 'wheel over a photo', `cancelled ${await js('JSON.stringify(__w)')}, pin ${pinBefore} to ${await pin()}`);

// 4. A photo fading at the rim takes no presses
await load();
const rim = await js(`[...document.querySelectorAll('.marker')].filter(m => !m.dataset.more && m.style.display !== 'none' && +m.style.opacity < 0.5).map(m => m.style.pointerEvents)`);
say(rim.every(v => v === 'none'), 'rim photos take no presses', `${rim.length} faded photos, pointer-events ${[...new Set(rim)].join('/') || 'n/a'}`);

// 5. Phone: tap opens a card; a pinch with the second finger on a photo selects nobody and leaves one-finger turning intact
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await load();
name = await clear();
[x, y] = await spot(name);
await touch('touchStart', [[x, y]]); await sleep(60); await touch('touchEnd', []);
await sleep(2500);
say((await selected()) === name, 'tap on a photo', `tapped ${name}, selected ${await selected()}`);

await load();
name = await clear();
[x, y] = await spot(name);
const bare = [195, 120];
await touch('touchStart', [bare]); await sleep(40);
await touch('touchStart', [bare, [x, y, 1]]); await sleep(40);
for (let i = 1; i <= 10; i++) { await touch('touchMove', [[bare[0], bare[1] - i * 3], [x, y, 1]]); await sleep(16); }
await touch('touchEnd', [[x, y, 1]]); await sleep(40); await touch('touchEnd', []);
await sleep(1500);
const picked = await selected();
const ref = await clear();
const start = await spot(ref);
const from = await js(`(() => { const r = document.querySelector('canvas').getBoundingClientRect(); for (let y = r.top + 40; y < r.bottom; y += 20) for (let x = r.left + 40; x < r.right - 140; x += 20) if (document.elementFromPoint(x, y)?.tagName === 'CANVAS' && document.elementFromPoint(x + 100, y)?.tagName === 'CANVAS') return [x, y]; })()`);
const pinStart = await pin();
await touch('touchStart', [from]);
for (let i = 1; i <= 10; i++) { await touch('touchMove', [[from[0] + i * 10, from[1]]]); await sleep(16); }
await touch('touchEnd', []);
await sleep(800);
const end = await js(`(() => { const m = [...document.querySelectorAll('.marker')].find(m => m.getAttribute('aria-label') === ${JSON.stringify(ref)}); const r = m.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
// Stuck in two-finger mode, a one-finger swipe would zoom or tilt in place of turning
const pinEnd = await pin();
say(!picked && end[0] - start[0] > 50 && Math.abs(pinEnd - pinStart) < 1, 'pinch with a finger on a photo', `selected ${picked}; swipe from ${from}; next swipe moved a photo dx ${Math.round(end[0] - start[0])}, dy ${Math.round(end[1] - start[1])}, pin ${pinStart} to ${pinEnd}`);

console.log(log.join('\n'));
ws.close();
chrome.kill();
