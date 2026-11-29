// 诊断：proxy 指向与多实例排查
import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();

// 1. 直接测 8787（默认 proxy target）
await page.goto('http://localhost:1421/', { waitUntil: 'domcontentloaded' });
const res8787 = await page.evaluate(async () => {
  try {
    const r = await fetch('http://localhost:8787/analytics/pets?season_id=1');
    const t = await r.text();
    return { status: r.status, body: t.slice(0, 150) };
  } catch (e) { return { err: String(e).slice(0, 150) }; }
});

// 2. 经 proxy（/api/analytics）请求
const resProxy = await page.evaluate(async () => {
  try {
    const r = await fetch(location.origin + '/api/analytics/pets?season_id=1');
    const t = await r.text();
    return { status: r.status, body: t.slice(0, 150) };
  } catch (e) { return { err: String(e).slice(0, 150) }; }
});

await browser.close();
const { writeFileSync } = await import('node:fs');
writeFileSync('_diag.json', JSON.stringify({ res8787, resProxy }, null, 2), 'utf8');
console.log('done');
