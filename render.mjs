// Takes still pictures of the maps on westtnweather.com and writes them to OUT_DIR, with a shots-*.json report.
// publish.mjs then puts the pictures from every runner together. The maps are built by the live site itself,
// so a site update needs no change here.
//   GROUP=fast  West TN maps and boards (every run)      GROUP=mid  regional radar and temperatures (every run)   GROUP=slow  other regional / national / local-severe maps (every 2 hours)
//   SHARD=i/n   this runner takes every n-th map, starting at i
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

const SITE = process.env.SITE_URL || 'https://westtnweather.com/';
const OUT = process.env.OUT_DIR || 'out';
const GROUP = process.env.GROUP || 'all';
const [SH_I, SH_N] = (process.env.SHARD || '0/1').split('/').map(Number);
const WORKERS = +(process.env.WORKERS || (GROUP === 'slow' || GROUP === 'mid' ? 2 : 3));
const ONLY = (process.env.KEYS || '').split(/[ ,]+/).filter(Boolean);
const BUDGET = +(process.env.BUDGET_MS || 7 * 60e3);  // stop starting new maps after this long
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
  const t0 = Date.now(), max = isGL(k) ? 150e3 : 45e3;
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
        if (s.done && (s.stage || !isW(k)) && age > (isW(k) ? 6000 : 9000) && same >= 4 && s.quiet && !s.wait) return { ok: true };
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
  const buf = await page.screenshot({ type: 'jpeg', quality: 84, clip: { x: 0, y: 0, width: W, height: H }, animations: 'disabled', caret: 'hide', timeout: 90e3 });
  await page.evaluate(() => { const f = document.getElementById('__shot'); if (f) { f.src = 'about:blank'; f.remove(); } });
  if (buf.length < 12000) return { ok: false, why: 'blank picture' };
  await fs.writeFile(path.join(OUT, k + '.jpg'), buf);
  return { ok: true, late: r.late, bytes: buf.length };
}

const browser = await chromium.launch({
  channel: process.env.CHROME_CHANNEL || undefined,
  // regional / national maps are WebGL: drawn in software. The West TN maps are plain canvas and are quicker without it.
  args: GROUP === 'fast' ? ['--disable-gpu', '--disable-dev-shm-usage']
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--disable-dev-shm-usage'],
});
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
// every page and map frame counts its data downloads still under way (the site does the same for West TN maps)
await ctx.addInitScript(() => {
  if (typeof window.__wp === 'number' || !window.fetch) return;
  window.__wp = 0; window.__wl = Date.now(); const F = window.fetch;
  window.fetch = function () { window.__wp++; const d = () => { window.__wp--; window.__wl = Date.now(); }; let p; try { p = F.apply(this, arguments); } catch (e) { d(); throw e; } p.then(d, d); return p; };
});
await fs.mkdir(OUT, { recursive: true });

let first = await openSite(ctx);
let keys = await listKeys(first);
const titles = await first.evaluate(ks => Object.fromEntries(ks.map(k => [k, WTWC_MAPS.titles[k]])), keys);
const siteKeys = [...keys].sort();
// regional radar and regional temperature maps are WebGL but change every few minutes, so they get their own 15-minute group
const isMid = k => /^g_(radar|temperatures|feelslike|tempchange)$/.test(k);
const groupOf = k => isMid(k) ? 'mid' : isGL(k) ? 'slow' : 'fast';
keys = siteKeys.filter(k => GROUP === 'all' || groupOf(k) === GROUP).filter((k, i) => i % SH_N === SH_I);
if (ONLY.length) keys = keys.filter(k => ONLY.includes(k));
// Maps that only change on a known day are retaken only then (a push or manual run takes all of them).
//   drought maps: the Drought Monitor comes out Thursday, so they are retaken Wednesday and Thursday (Central time)
//   monthly outlooks (30-day, 3-month, temperature and precipitation): CPC issues them on the third Thursday
//   and on the last day of the month, so they are retaken that day and the day after
if (process.env.ALL !== '1') {
  const ct = new Date(Date.now()).toLocaleString('en-US', { timeZone: 'America/Chicago' });
  const d = new Date(ct), dow = d.getDay(), dom = d.getDate();
  const dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const thirdThu = dow === 4 && dom >= 15 && dom <= 21, dayAfterThirdThu = dow === 5 && dom >= 16 && dom <= 22;
  const monthEnd = dom === dim || dom === 1;
  const droughtDay = dow === 3 || dow === 4, outlookDay = thirdThu || dayAfterThirdThu || monthEnd;
  const isDrought = k => /drought/i.test(k), isMonthly = k => /^[wnlg]_(temp|precip)(30|90)$/.test(k);
  // 6-10 and 8-14 day outlooks: CPC issues them daily between 3 and 4 PM Eastern (2 to 3 PM Central), so retake them after 3:30 PM Central
  const isShort = k => /^[wnlg]_(temp|precip)(610|814)$/.test(k), afterIssue = d.getHours() * 60 + d.getMinutes() >= 15 * 60 + 30;
  keys = keys.filter(k => (!isDrought(k) || droughtDay) && (!isMonthly(k) || outlookDay) && (!isShort(k) || afterIssue));
}
log('site open,', siteKeys.length, 'maps on the site,', keys.length, 'for this runner');

const queue = [...keys], res = {}, tries = {};
async function worker(i, page) {
  for (;;) {
    const k = queue.shift(); if (!k) break;
    if (Date.now() - T0 > BUDGET) { res[k] = { ok: false, why: 'out of time' }; continue; }
    const t = Date.now();
    try {
      if (!page || page.isClosed()) page = await openSite(ctx);
      res[k] = await Promise.race([shoot(page, k), sleep(190e3).then(() => ({ ok: false, why: 'timed out' }))]);
      if (res[k].why === 'timed out') { await page.close().catch(() => {}); page = null; }
    } catch (e) {
      res[k] = { ok: false, why: String(e.message || e).split('\n')[0].slice(0, 160) };
      await page?.close().catch(() => {}); page = null;
    }
    log(res[k].ok ? 'ok  ' : 'FAIL', k.padEnd(18), ((Date.now() - t) / 1000).toFixed(1) + 's', res[k].ok ? (res[k].late ? '(waited the full time) ' : '') + Math.round(res[k].bytes / 1024) + ' KB' : res[k].why);
    if (!res[k].ok && !tries[k] && res[k].why !== 'out of time') { tries[k] = 1; queue.push(k); }   // one more go at the end
  }
  await page?.close().catch(() => {});
}
await Promise.all(Array.from({ length: Math.min(WORKERS, keys.length) }, (_, i) => worker(i, i === 0 ? first : null)));
await browser.close();

const good = keys.filter(k => res[k]?.ok), bad = keys.filter(k => !res[k]?.ok);
await fs.writeFile(path.join(OUT, `shots-${GROUP}-${SH_I}.json`), JSON.stringify({ t: Date.now(), group: GROUP, siteKeys, titles, tried: keys, good, why: Object.fromEntries(bad.map(k => [k, res[k]?.why || ''])) }));
log('done:', good.length, 'ok,', bad.length, 'failed', bad.length ? '(' + bad.map(k => k + ': ' + res[k]?.why).join('; ') + ')' : '');
process.exit(0);   // do not wait on the per-map time limits still counting down
