// Puts the pictures from every runner together in OUT_DIR and writes index.json (the list the website reads)
// and index.html (a page to look them over). A map that was not taken this time keeps its published picture
// while that picture is still new enough.
import fs from 'node:fs/promises';
import path from 'node:path';

const OUT = process.env.OUT_DIR || 'out';
const LIVE = process.env.PAGES_URL || 'https://westtnweather.github.io/website-maps/';
const W = 1280, H = 720, now = Date.now();
const isGL = k => /^[gnl]_/.test(k);
const keepFor = k => (/^[wnlg]_(temp|precip)(610|814)$/.test(k) ? 30 * 60 : /drought/i.test(k) ? 9 * 1440 : /^[wnlg]_(temp|precip)(30|90)$/.test(k) ? 45 * 1440 : /^g_(radar|temperatures|feelslike|tempchange)$/.test(k) ? 50 : isGL(k) ? 330 : 50) * 60e3;   // drought maps weekly, monthly outlooks monthly   // regional / national maps are retaken every 2 hours, the rest every 15 minutes

const reports = [];
for (const f of await fs.readdir(OUT)) if (/^shots-.*\.json$/.test(f)) { reports.push(JSON.parse(await fs.readFile(path.join(OUT, f), 'utf8'))); await fs.rm(path.join(OUT, f)); }
if (!reports.length) { console.error('No pictures were taken.'); process.exit(1); }
const siteKeys = [...new Set(reports.flatMap(r => r.siteKeys))].sort();
const titles = Object.assign({}, ...reports.map(r => r.titles));
const v = {}, why = {};
for (const r of reports) { for (const k of r.good) v[k] = r.t; Object.assign(why, r.why); }

const fast = siteKeys.filter(k => !isGL(k)), fastOk = fast.filter(k => v[k]).length;
if (fastOk < fast.length * 0.5) { console.error(`Only ${fastOk} of ${fast.length} West TN maps came out; not publishing this run.`); process.exit(1); }

let prev = null;
try { const r = await fetch(LIVE + 'index.json?m=' + now); if (r.ok) prev = await r.json(); } catch (e) {}
const kept = [];
for (const k of siteKeys) {
  if (v[k]) continue;
  const pt = prev && prev.v && prev.v[k];
  if (!pt || now - pt > keepFor(k)) continue;
  try {
    const r = await fetch(LIVE + k + '.jpg?v=' + pt); if (!r.ok) continue;
    const b = Buffer.from(await r.arrayBuffer()); if (b.length < 12000) continue;
    await fs.writeFile(path.join(OUT, k + '.jpg'), b); v[k] = pt; kept.push(k);
  } catch (e) {}
}
const maps = siteKeys.filter(k => v[k]), missing = siteKeys.filter(k => !v[k]);
await fs.writeFile(path.join(OUT, 'index.json'), JSON.stringify({ t: now, w: W, h: H, maps, v: Object.fromEntries(maps.map(k => [k, v[k]])) }));
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const at = t => new Date(t).toLocaleString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
await fs.writeFile(path.join(OUT, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>West TN Weather map pictures</title>
<style>body{font:15px system-ui,sans-serif;margin:16px;background:#0b1a33;color:#fff}h1{font-size:20px}p{color:#c9d6f0}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px}figure{margin:0}img{width:100%;aspect-ratio:16/9;border-radius:8px;display:block;background:#000}figcaption{font-weight:700;margin:0 0 4px}small{font-weight:400;color:#c9d6f0}</style>
<h1>West TN Weather map pictures</h1><p>Updated ${new Date(now).toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'medium', timeStyle: 'short' })} Central. ${maps.length} of ${siteKeys.length} maps have a picture.${missing.length ? ' No picture right now (the website loads these live): ' + esc(missing.map(k => titles[k] || k).join(', ')) + '.' : ''}</p>
<div class="g">${maps.map(k => `<figure><figcaption>${esc(titles[k] || k)} <small>${at(v[k])}</small></figcaption><img loading="lazy" src="${k}.jpg?v=${v[k]}" alt=""></figure>`).join('')}</div></html>`);
console.log(`${maps.length} of ${siteKeys.length} maps published (${kept.length} kept from before).`);
if (missing.length) console.log('No picture: ' + missing.map(k => k + (why[k] ? ' (' + why[k] + ')' : '')).join(', '));
