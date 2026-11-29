/**
 * 8B 批纯函数冒烟（node 直跑；esbuild 打包时 alias 桩掉 @tauri-apps/api/core）。
 * 覆盖：battleBannerParser（ADR-012 句法全集）+ BannerTurnDriver（consumeBannerEvents/
 * tryAdvanceTurn 语义）+ parseFieldFromResults 数字 NCC 后处理 + digitTemplates 数学。
 * 运行：esbuild smoke_8b.ts --bundle --format=esm --platform=node
 *   "--alias:@tauri-apps/api/core=<stub.mjs>" --outfile=<tmp>.mjs && node <tmp>.mjs
 */
import * as assert from 'node:assert';
import {
  isBannerText,
  parseBannerText,
  BANNER_MARKERS,
} from './src/lib/battleBannerParser';
import {
  BannerTurnDriver,
  parseFieldFromResults,
  probeRandomIndicators,
  type RecognitionPreviewResult,
} from './src/lib/battleFieldRecognition';
import {
  DigitMatcher,
  matchDigitLine,
  nccGray,
  resizeBilinear,
} from './src/lib/digitTemplates';

let pass = 0;
function ok(name: string, cond: boolean): void {
  if (!cond) {
    console.error(`FAIL ${name}`);
    process.exitCode = 1;
  } else {
    pass += 1;
  }
}
void assert;

const MY = [{ name: '裴卡', candidateNames: ['裴卡'] }];
const ENEMY = [{ name: '幻影灵菇', candidateNames: ['完美的幻影灵菇', '幻影灵菇'] }];

// ── battleBannerParser ──
{
  // S0 白名单
  ok('noise rejected', parseBannerText('my', '防御塔剩余3秒', MY, ENEMY).type === 'unknown');
  const noise = parseBannerText('my', '防御塔剩余3秒', MY, ENEMY) as { droppedAsNoise: boolean };
  ok('noise flagged', noise.droppedAsNoise === true);
  ok('isBannerText whitelist', isBannerText('力竭') && !isBannerText('剩余3秒'));
  ok('markers count', BANNER_MARKERS.length === 6);

  // 使用技能（含奖牌前缀 + 星级 + 反查后缀匹配）
  const sk = parseBannerText('enemy', '完美的幻影灵菇使出了★4折射!', MY, ENEMY);
  ok('skill type', sk.type === 'use_skill');
  if (sk.type === 'use_skill') {
    ok('skill pet suffix match', sk.pet?.name === '幻影灵菇');
    ok('skill star', sk.star === 4);
    ok('skill name', sk.skillName === '折射');
    ok('not counter', sk.isCounter === false);
  }

  // 应对变体（G5 剥离类别标记）
  const counter = parseBannerText('my', '裴卡使出了★2应对!迅雷!', MY, ENEMY);
  if (counter.type === 'use_skill') {
    ok('counter flagged', counter.isCounter === true);
    ok('counter skill name', counter.skillName === '迅雷');
  } else ok('counter type', false);

  // OCR 变体归一化（使便出了 / 全角叹号）
  const typo = parseBannerText('my', '裴卡使便出了★1撞击！', MY, ENEMY);
  ok('normalize typo skill', typo.type === 'use_skill');

  // 换人
  const sw = parseBannerText('enemy', '对手召唤了裴卡!', MY, ENEMY);
  if (sw.type === 'switch') {
    ok('switch pet', sw.pet?.name === '裴卡');
    ok('switch player', sw.player === '对手');
  } else ok('switch type', false);

  // 特性（多行 G4：首行命中）
  const trait = parseBannerText('my', '特性：司\n叛逆的彩虹独角兽使出了★4折射!', MY, ENEMY);
  ok('multi-line first hit trait', trait.type === 'trait');
  if (trait.type === 'trait') ok('trait name', trait.traitName === '司');

  // 投降
  ok('surrender', parseBannerText('enemy', '对手已投降...', MY, ENEMY).type === 'surrender');
}

// ── BannerTurnDriver（consumeBannerEvents / tryAdvanceTurn 语义） ──
{
  const mkSkill = (side: 'my' | 'enemy', raw: string) =>
    ({ type: 'use_skill', side, raw, pet: null, star: 1, skillName: raw, isCounter: false }) as const;

  // 双侧凑齐立即推进 + 事件级去重
  const d1 = new BannerTurnDriver();
  let advances = 0;
  d1.onAdvance = () => { advances += 1; return true; };
  const r1 = d1.consumeFrame([mkSkill('my', 'A使出了撞击!')], false);
  ok('single side waits', r1.status === 'waiting');
  const r2 = d1.consumeFrame([mkSkill('enemy', 'B使出了折射!'), mkSkill('enemy', 'B使出了折射!')], false);
  ok('both sides advance', r2.status === 'advanced' && r2.placeholder === false);
  ok('advance callback once', advances === 1);
  // 去重：同 raw 残留帧不重复推进
  const r3 = d1.consumeFrame([mkSkill('my', 'A使出了撞击!')], false);
  ok('dup raw not reconsumed', r3.status === 'waiting' && advances === 1);

  // 同侧守卫：已有主操作，后到不覆盖（缓冲仍 1 项）
  const d2 = new BannerTurnDriver();
  d2.consumeFrame([mkSkill('my', 'A1')], false);
  const rg = d2.consumeFrame([mkSkill('my', 'A2')], false);
  ok('same-side guard waits', rg.status === 'waiting');

  // 占位推进：3 帧选择期信号 + 单侧已收集 → resonance_only 占位
  const d3 = new BannerTurnDriver();
  let placeholderSeen = false;
  d3.onAdvance = (_my, _enemy, placeholder) => { placeholderSeen = placeholder; return true; };
  d3.consumeFrame([mkSkill('my', 'A')], false);
  d3.consumeFrame([], true);
  d3.consumeFrame([], true);
  const rp = d3.consumeFrame([], true);
  ok('placeholder advance at 3rd frame', rp.status === 'advanced' && rp.placeholder === true);
  ok('placeholder flag seen', placeholderSeen);

  // 占位降级：累计 3 次 → degraded；双侧真实主操作重现可复位（P0-5 同场可复位）
  const d4 = new BannerTurnDriver();
  d4.onAdvance = () => true;
  for (let i = 0; i < 3; i++) {
    d4.consumeFrame([mkSkill('my', `A${i}`)], false);
    d4.consumeFrame([], true);
    d4.consumeFrame([], true);
    d4.consumeFrame([], true);
  }
  const rs = d4.consumeFrame([mkSkill('my', 'Z')], false);
  ok('single-side real action keeps degraded', rs.status === 'degraded');
  const rd = d4.consumeFrame([], true);
  ok('degrade after 3 placeholders', rd.status === 'degraded');
  // P0-5 回升：双侧真实主操作（换人/技能使用 = 回合推进真判据）重现 → 复位降级并续推
  const rd2 = d4.consumeFrame([mkSkill('my', 'Z2'), mkSkill('enemy', 'E2')], false);
  ok('recover on bilateral real actions', rd2.status === 'advanced' && !d4.isDegraded);
  // 复位含占位累计清零：回升后再占位推进仍是第 1 次（不会沿用旧计数立刻二次降级）
  d4.consumeFrame([mkSkill('my', 'Z3')], false);
  d4.consumeFrame([], true);
  d4.consumeFrame([], true);
  const rp2 = d4.consumeFrame([], true);
  ok('placeholder counter reset after recovery', rp2.status === 'advanced' && rp2.placeholder === true);

  // 推进失败连击计数（回调 false）+ reset 自愈
  const d5 = new BannerTurnDriver();
  d5.onAdvance = () => false;
  const rf = d5.consumeFrame([mkSkill('my', 'A'), mkSkill('enemy', 'B')], false);
  ok('fail counted', rf.status === 'waiting' && d5.lastError.includes('推进失败'));
  d5.reset();
  ok('reset clears state', !d5.isDegraded && d5.consumedEvents.length === 0);
}

// ── parseFieldFromResults（8B-2 后处理） ──
{
  const R = (regionId: string, recognizedText?: string): RecognitionPreviewResult => ({
    regionId, regionName: regionId, type: 'text', recognizedText,
    confidence: 1, success: true, suggestions: [], confidenceSource: 'none',
  });
  const results = [
    R('ally_pet_name', '裴卡'),
    R('enemy_pet_name', '幻影灵菇'),
    R('ally_hp_percent', '55'),            // OCR 兜底
    R('enemy_hp_percent', 'bad'),          // OCR 失败
    R('skill_1_name', '撞击'),
    R('skill_1_damage', ''),               // OCR 空 → NCC 补
    R('enemy_pet_energy', '30'),
    R('enemy_pet_alive_indicator', '??'),  // 图案误 OCR 成文本
    R('ally_skill_banner', '裴卡使出了★2撞击!'),
  ];
  const parsed = parseFieldFromResults(results, {
    scene: 'battle',
    myRosterNames: ['裴卡', '裘卡'],
    enemyRosterNames: ['幻影灵菇'],
    digitValues: {
      enemy_hp_percent: '73',      // backfillHpPercent：NCC 优先于 OCR
      skill_1_damage: '379',       // 数字 NCC 伤害
      enemy_pet_energy: '88',      // NCC 能量优先
      ally_hp_percent: '999',      // 我方为**绝对值**：不设 0-100 上限，NCC 直接采纳
    },
  });
  ok('my hp NCC absolute (no 0-100 clamp)', parsed.myHp === 999);
  ok('enemy hp NCC backfill', parsed.enemyHpPercent === 73);
  // 我方无 NCC 时回退 OCR（同侧「NCC 优先、OCR 兜底」链路仍须成立）
  const parsedOcrHp = parseFieldFromResults(results, { scene: 'battle' });
  ok('my hp OCR fallback when NCC absent', parsedOcrHp.myHp === 55);
  ok('skill damage from NCC', parsed.mySkillDamages['撞击'] === 379);
  ok('enemy energy NCC', parsed.enemyEnergy === 88);
  ok('my energy null when absent', parsed.myEnergy === null);
  ok('my active idx roster match', parsed.myActiveIdx === 0);
  ok('banner event parsed in field result', parsed.bannerEvents.length === 1 && parsed.bannerEvents[0].type === 'use_skill');
  ok('digit values passthrough', parsed.digitValues['skill_1_damage'] === '379');

  // 随机槽探针（保守：只报 presentKeys）
  const probe = probeRandomIndicators('battle', results);
  ok('random indicator probe', probe.presentKeys.length === 1 && probe.presentKeys[0] === 'enemy_pet_alive_indicator');

  // battle7 前缀
  const p7 = parseFieldFromResults([
    R('battle7_enemy_hp_percent', ''),
    R('battle7_ally_skill_banner', '裴卡召唤了裘卡!'),
  ], {
    scene: 'battle_7skills',
    myRosterNames: ['裴卡', '裘卡'],
    digitValues: { battle7_enemy_hp_percent: '42' },
  });
  ok('battle7 hp digit', p7.enemyHpPercent === 42);
  ok('battle7 banner prefix', p7.bannerEvents.some((e) => e.type === 'switch'));
}

// ── digitTemplates 数学（Rust 单测同构） ──
{
  // resize_bilinear 常量场恒等
  const src = new Uint8Array(32).fill(10);
  const half = resizeBilinear(src, 4, 8, 2, 4);
  ok('resize half constant', half.every((v) => v === 10));
  // NCC 自比 = 1
  const a = new Uint8Array(16).map((_, i) => (i % 2 === 0 ? 255 : 0));
  ok('ncc self = 1', Math.abs(nccGray(a, 4, 4, a, 4, 4) - 1.0) < 1e-6);

  // 合成模板 '1'（竖条）'2'（折线）→ match_line 序列 [0,1]（Rust test_match_line_12 同款）
  const shapes = [
    [ // '1'
      0,0,0,0,0,0,0,0,0,0,
      0,0,0,255,255,255,0,0,0,0,
      0,0,0,255,255,255,0,0,0,0,
      0,0,0,255,255,255,0,0,0,0,
      0,0,0,255,255,255,0,0,0,0,
      0,0,0,255,255,255,0,0,0,0,
      0,0,0,255,255,255,0,0,0,0,
      0,0,0,0,0,0,0,0,0,0,
    ],
    [ // '2'
      0,0,0,0,0,0,0,0,0,0,
      0,255,255,255,255,255,255,0,0,0,
      0,0,0,0,0,0,255,0,0,0,
      0,0,0,0,0,255,0,0,0,0,
      0,0,0,0,255,0,0,0,0,0,
      0,0,0,255,0,0,0,0,0,0,
      0,255,255,255,255,255,255,0,0,0,
      0,0,0,0,0,0,0,0,0,0,
    ],
  ] as const;
  const m = new DigitMatcher();
  m.templates = shapes.map((s, i) => ({ label: i, w: 10, h: 8, gray: new Uint8Array([...s]) }));
  const gray = new Uint8Array(30 * 16);
  for (let y = 0; y < 8; y++) {
    gray.set(shapes[0].slice(y * 10, y * 10 + 10), (y + 4) * 30 + 2);
    gray.set(shapes[1].slice(y * 10, y * 10 + 10), (y + 4) * 30 + 16);
  }
  const out = m.matchLineThreshold(gray, 30, 16, 96, 0.0).map(([d]) => d);
  ok('cut+match sequence [0,1]', out.length === 2 && out[0] === 0 && out[1] === 1);
  ok('matchDigitLine joins', matchDigitLine(m, gray, 30, 16).length >= 2);

  // load 契约：templateSize 校验 + label 映射
  const bin = new Uint8Array(10 * 48 * 2).fill(200);
  const entries = ['0', '7'].map((label, i) => ({ label, w: 10, h: 48, offset: i * 10 * 48, length: 10 * 48 }));
  const m2 = new DigitMatcher();
  m2.load(JSON.stringify({ templateSize: 48, entries }), bin);
  ok('load count', m2.templates.length === 2 && m2.templates[1].label === 7);
  let threw = false;
  try { new DigitMatcher().load(JSON.stringify({ templateSize: 32, entries }), bin); } catch { threw = true; }
  ok('templateSize mismatch throws', threw);
}

console.log(`smoke: ${pass} assertions passed${process.exitCode ? ' (WITH FAILURES)' : ''}`);
