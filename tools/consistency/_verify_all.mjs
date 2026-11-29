// 本地验证：web 端真实数据渲染综合检查（服务端已灌测试数据）
// 分步 try/catch + 每步结果即时落盘，防止单步异常导致整体中断；每步截图留证。
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';

const BASE = 'http://localhost:1421';
const OUT = '_verify_result.json';
const SCREEN_DIR = '_verify_screens';
if (!existsSync(SCREEN_DIR)) mkdirSync(SCREEN_DIR);

const results = { startedAt: new Date().toISOString(), steps: {} };
let stepCount = 0;

function save() {
  try {
    writeFileSync(OUT, JSON.stringify(results, null, 2), 'utf8');
  } catch {}
}

async function step(name, fn) {
  stepCount += 1;
  try {
    const r = await fn();
    results.steps[name] = { status: 'ok', ...r };
  } catch (e) {
    results.steps[name] = { status: 'error', error: String(e).slice(0, 300) };
  }
  save();
  console.log(`[${stepCount}] ${name}: ${results.steps[name].status}`);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(20000);
const errs = [];
page.on('console', (m) => {
  if (m.type() === 'error') errs.push(m.text().slice(0, 150));
});
page.on('pageerror', (e) => errs.push('PAGEERR:' + String(e).slice(0, 150)));

try {
  // 1. DataHub 梯度（默认精灵 Tab + 梯度子 Tab）
  await step('dataHub_gradient', async () => {
    await page.goto(`${BASE}/data`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid=pet_content]', { timeout: 20000 });
    await page.waitForTimeout(2500);
    const body = await page.locator('body').innerText();
    const empty = (await page.locator('[data-testid=data_empty]').count()) > 0;
    await page.screenshot({ path: `${SCREEN_DIR}/1_datahub_tier.png` });
    return {
      hasT0: body.includes('T0'),
      petCount: ['迪莫', '圣光独角兽', '武极天'].filter((p) => body.includes(p)).length,
      empty,
    };
  });

  // 2. DataHub 胜率&使用率表格
  await step('dataHub_table', async () => {
    await page.goto(`${BASE}/data`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid=pet_subtabs]', { timeout: 20000 });
    await page.locator('[data-testid=pet_subtabs] button', { hasText: '胜率&使用率' }).click();
    await page.waitForTimeout(2000);
    const body = await page.locator('body').innerText();
    const rowCount = await page.locator('tbody tr').count();
    await page.screenshot({ path: `${SCREEN_DIR}/2_datahub_table.png` });
    return {
      hasCols: body.includes('胜率') && body.includes('使用率'),
      rowCount,
      hasPet: body.includes('迪莫'),
    };
  });

  // 3. 首页「最新攻略」轮播
  await step('home_articles', async () => {
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid=articles_section]', { timeout: 20000 });
    await page.waitForTimeout(2500);
    const cards = await page.locator('[data-testid=articles_carousel] a').count();
    const empty = (await page.locator('[data-testid=articles_empty]').count()) > 0;
    const body = await page.locator('body').innerText();
    await page.screenshot({ path: `${SCREEN_DIR}/3_home_articles.png` });
    return { cards, empty, hasGuide: body.includes('迪莫主 C 阵容入门攻略') };
  });

  // 4. 文章专区列表
  await step('articleZone', async () => {
    await page.goto(`${BASE}/articles`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid=article_list]', { timeout: 20000 });
    await page.waitForTimeout(2000);
    const cards = await page.locator('[data-testid=article_card]').count();
    const body = await page.locator('body').innerText();
    await page.screenshot({ path: `${SCREEN_DIR}/4_article_zone.png` });
    return {
      cards,
      hasGuide: body.includes('迪莫主 C 阵容入门攻略'),
      hasCol: body.includes('武极天战术拆解'),
    };
  });

  // 5. 文章详情（富文本渲染）
  await step('articleDetail', async () => {
    await page.goto(`${BASE}/articles/verify_a1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid=article_detail_title]', { timeout: 20000 });
    await page.waitForTimeout(1500);
    const body = await page.locator('body').innerText();
    const hasInput = (await page.locator('[data-testid=comment_input]').count()) > 0;
    await page.screenshot({ path: `${SCREEN_DIR}/5_article_detail.png` });
    return {
      hasTitle: body.includes('迪莫主 C 阵容入门攻略'),
      hasBody: body.includes('迪莫作为核心输出'),
      hasCommentInput: hasInput,
    };
  });

  // 6. 阵容广场列表（config → 阵容广场 Tab）
  await step('plazaLineup', async () => {
    await page.goto(`${BASE}/config`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid=config_tabs]', { timeout: 20000 });
    await page.locator('[data-testid=config_tabs] button', { hasText: '阵容广场' }).click();
    await page.waitForSelector('[data-testid=plaza_list]', { timeout: 20000 });
    await page.waitForTimeout(2000);
    const cards = await page.locator('[data-testid=lineup_card]').count();
    const body = await page.locator('body').innerText();
    await page.screenshot({ path: `${SCREEN_DIR}/6_plaza_lineup.png` });
    return { cards, hasL1: body.includes('迪莫速度线强攻队') };
  });
} finally {
  results.errors = errs.slice(0, 8);
  results.finishedAt = new Date().toISOString();
  save();
  await browser.close();
}
console.log('done');
