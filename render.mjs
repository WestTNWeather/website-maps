// Takes a still picture of every map on westtnweather.com and writes them to OUT_DIR,
// with index.json (the list the website reads) and index.html (a page to look them over).
// The maps are built by the live site itself, so a site update needs no change here.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

const SITE = process.env.SITE_URL || 'https://westtnweather.com/';
const OUT = process.env.OUT_DIR || 'out';
const WORKERS = +(process.env.WORKERS || 4);
const ONLY = (process.env.KEYS || '').split(/[ ,]+/).filter(Boolean);
const MIN_OK = +(process.env.MIN_OK || 0.5);          // publish only if at least this share of maps came out
const BUDGET = +(process.env.BUDGET_MS || 9 * 60e3);  // stop starting new maps after this long
const W = 1280, H = 720;
const T0 = Date.now();
const log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6), ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isGL = k => /^[gnl]_/.test(k), isW = k => k.startsWith('w_');

async function openSite(ctx) {
  const page = await ctx.newPage();
  // the pictures need none of the site's video and social embeds
  await page.route(/(youtube|ytimg|googlevideo|facebook|fbcdn|doubleclick|google-analytics)\./, r => r.abort());
  // a site build from before the picture job has no window.WTWC_MAPS: put the same hook in as the page loads
  await page.route(u => u.href.split('#')[0].split('?')[0] === SITE, async r => {
    try {
      const resp = await r.fetch(); let body = await resp.text();
      if (!body.includes('window.WTWC_MAPS=')) {
        const a = 'const CMPH=matchMedia(';
        if (body.split(a).length !== 2) throw new Error('the site has no map hook and no place to add one');
        body = body.replace(a, () => 'window.WTWC_MAPS={url:cmUrl,titles:CMT,img:CMIMG};' + a);
      }
      await r.fulfill({ response: resp, body });
    } catch (e) { console.error(String(e.message || e)); await r.abort(); }
  });
  await page.goto(SITE + '#privacy', { waitUntil: 'domcontentloaded', timeout: 90e3 });
  await page.waitForFunction(() => !!window.WTWC_MAPS, null, { timeout: 60e3 });
  return page;
}

async function listKeys(page) {
  return page.evaluate(() => {
    const s = new Set();
    document.querySelectorAll('[data-maps]').forEach(e => e.dataset.maps.split(/\s+/).forEach(k => s.add(k)));
    return [...s].filter(k => /^([wgnl]_[a-z0-9]+|90|R2|R3)$/.test(k) && Object.prototype.hasOwnProperty.call(WTWC_MAPS.titles, k) && !WTWC_MAPS.img[k]);
  });
}

// ready when the map's own downloads have gone quiet (West TN maps and boards),
// or when a regional / national map has taken its own still picture
async function waitReady(frame, k) {
  const t0 = Date.now(), max = isGL(k) ? 100e3 : 45e3;
  let last = -1, same = 0;
  for (;;) {
    await sleep(800);
    const age = Date.now() - t0;
    let s = null;
    try {
      s = await frame.evaluate(() => {
        const o = { done: document.readyState === 'complete', n: performance.getEntriesByType('resource').length,
          snapped: window.WTWC_SNAPPED === true, stage: !!document.getElementById('stage'),
          trk: typeof window.__wp === 'number', quiet: true, wait: false };
        if (o.trk) o.quiet = window.__wp <= 0 && Date.now() - window.__wl > 3000;
        try { o.wait = !!(0, eval)("(function(){try{var l=CUR&&LOOPS[CUR.id];return !!l&&!l.o.frames.some(function(x){return x.L.good()})}catch(e){return false}})()"); } catch (e) {}
        return o;
      });
    } catch (e) {}
    if (s) {
      if (isGL(k)) { if (s.snapped) { await sleep(400); return { ok: true }; } }
      else {
        same = s.n === last ? same + 1 : 0; last = s.n;
        if (s.done && (s.stage || !isW(k)) && age > 6000 && same >= 4 && s.quiet && !s.wait) return { ok: true };
      }
    }
    if (age > max) return isGL(k) ? { ok: false, why: 'map never finished drawing' } : { ok: true, late: true };
  }
}

async function shoot(page, k) {
  await page.evaluate(async ({ k, W, H }) => {
    const old = document.getElementById('__shot'); if (old) { old.src = 'about:blank'; old.remove(); }
    const u = await WTWC_MAPS.url(k, false);
    const f = document.createElement('iframe'); f.id = '__shot';
    f.style.cssText = 'position:fixed;left:0;top:0;width:' + W + 'px;height:' + H + 'px;border:0;z-index:2147483647;background:#0c0f13';
    f.src = u; document.body.appendChild(f);
  }, { k, W, H });
  const frame = await (await page.$('#__shot')).contentFrame();
  const r = await waitReady(frame, k);
  if (!r.ok) return r;
  if (isW(k)) {
    // a looping map (radar, lightning) is stopped on its newest picture; futurecast on its first
    await frame.evaluate(() => { try { (0, eval)("(function(){try{var id=CUR&&CUR.id,l=LOOPS[id];if(!l)return;var ok=l.o.frames.filter(function(x){return x.L.good()});if(!ok.length)return;l.stop();var p=/^(fc|future)/.test(id)?ok[0]:ok[ok.length-1];l.o.frames.forEach(function(x){x.L.el.style.opacity=x===p?1:0});if(l.o.onFrame)l.o.onFrame(p)}catch(e){}})()"); } catch (e) {} }).catch(() => {});
    await sleep(250);
  }
  const buf = await page.screenshot({ type: 'jpeg', quality: 84, clip: { x: 0, y: 0, width: W, height: H }, animations: 'disabled', caret: 'hide' });
  await page.evaluate(() => { const f = document.getElementById('__shot'); if (f) { f.src = 'about:blank'; f.remove(); } });
  if (buf.length < 12000) return { ok: false, why: 'blank picture' };
  await fs.writeFile(path.join(OUT, k + '.jpg'), buf);
  return { ok: true, late: r.late, bytes: buf.length };
}

const browser = await chromium.launch({
  channel: process.env.CHROME_CHANNEL || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--disable-dev-shm-usage'],
});
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await fs.mkdir(OUT, { recursive: true });

let first = await openSite(ctx);
let keys = await listKeys(first);
const titles = await first.evaluate(ks => Object.fromEntries(ks.map(k => [k, WTWC_MAPS.titles[k]])), keys);
if (ONLY.length) keys = keys.filter(k => ONLY.includes(k));
// West TN maps first: they are the ones that cannot hold a picture of their own
keys.sort((a, b) => (isW(b) - isW(a)) || a.localeCompare(b));
log('site open,', keys.length, 'maps');

const queue = [...keys], res = {};
async function worker(i, page) {
  for (;;) {
    const k = queue.shift(); if (!k) break;
    if (Date.now() - T0 > BUDGET) { res[k] = { ok: false, why: 'out of time' }; continue; }
    const t = Date.now();
    try {
      if (!page || page.isClosed()) page = await openSite(ctx);
      res[k] = await Promise.race([shoot(page, k), sleep(130e3).then(() => ({ ok: false, why: 'timed out' }))]);
      if (res[k].why === 'timed out') { await page.close().catch(() => {}); page = null; }
    } catch (e) {
      res[k] = { ok: false, why: String(e.message || e).split('\n')[0].slice(0, 160) };
      await page?.close().catch(() => {}); page = null;
    }
    log(res[k].ok ? 'ok  ' : 'FAIL', k.padEnd(18), ((Date.now() - t) / 1000).toFixed(1) + 's', res[k].ok ? (res[k].late ? '(waited the full time) ' : '') + Math.round(res[k].bytes / 1024) + ' KB' : res[k].why);
  }
  await page?.close().catch(() => {});
}
await Promise.all(Array.from({ length: Math.min(WORKERS, keys.length) }, (_, i) => worker(i, i === 0 ? first : null)));
await browser.close();

const good = keys.filter(k => res[k]?.ok), bad = keys.filter(k => !res[k]?.ok);
const t = Date.now();
await fs.writeFile(path.join(OUT, 'index.json'), JSON.stringify({ t, w: W, h: H, maps: good }));
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
await fs.writeFile(path.join(OUT, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>West TN Weather map pictures</title>
<style>body{font:15px system-ui,sans-serif;margin:16px;background:#0b1a33;color:#fff}h1{font-size:20px}p{color:#c9d6f0}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px}figure{margin:0}img{width:100%;aspect-ratio:16/9;border-radius:8px;display:block;background:#000}figcaption{font-weight:700;margin:0 0 4px}</style>
<h1>West TN Weather map pictures</h1><p>Taken ${new Date(t).toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'medium', timeStyle: 'short' })} Central. ${good.length} of ${keys.length} maps.${bad.length ? ' Not taken this time: ' + esc(bad.map(k => titles[k] || k).join(', ')) + '.' : ''}</p>
<div class="g">${good.map(k => `<figure><figcaption>${esc(titles[k] || k)}</figcaption><img loading="lazy" src="${k}.jpg?v=${t}" alt=""></figure>`).join('')}</div></html>`);
log('done:', good.length, 'ok,', bad.length, 'failed', bad.length ? '(' + bad.map(k => k + ': ' + res[k]?.why).join('; ') + ')' : '');
if (!keys.length || good.length / keys.length < MIN_OK) { console.error('Too few maps came out; not publishing this run.'); process.exit(1); }
