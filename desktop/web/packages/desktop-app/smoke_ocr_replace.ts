/**
 * ADR-100 错字替换表冒烟（纯函数，node 直跑，零桩依赖）。
 * 覆盖：bannerOcrReplace 五规则 + 幂等性 + battleBannerParser 门控/normalize 过表联动。
 * 运行：node build_smoke_ocr_replace.mjs && node smoke_ocr_replace.out.mjs
 */
import * as assert from 'node:assert';
import { applyBannerOcrReplace, BANNER_OCR_REPLACE } from './src/lib/bannerOcrReplace';
import { isBannerText, parseBannerText, type BannerPetRef } from './src/lib/battleBannerParser';

// ── 规则逐条（JSONL 实测家族） ──
assert.equal(applyBannerOcrReplace('棒棒糖味猫貓召晚了完美的地甲虫！'), '棒棒糖味猫貓召唤了完美的地甲虫！');
assert.equal(applyBannerOcrReplace('棒棒糖味菇召映了完关的地甲虫！'), '棒棒糖味菇召唤了完关的地甲虫！');
assert.equal(applyBannerOcrReplace('XX召酸了YY'), 'XX召唤了YY');
assert.equal(applyBannerOcrReplace('XX召膜了YY'), 'XX召唤了YY');
assert.equal(applyBannerOcrReplace('XX召換了YY'), 'XX召唤了YY'); // 繁体中间字同规则吸收
assert.equal(applyBannerOcrReplace('宠物目的恶红钴使使出了虫市！'), '宠物目的恶红钴使出了虫市！');
assert.equal(applyBannerOcrReplace('XX使便出了YY'), 'XX使出了YY');
assert.equal(applyBannerOcrReplace('XX便出了YY'), 'XX使出了YY');
// 规则 5：使字丢失 + 星级前缀紧随（「武者鸡出了食3回照」家族）
assert.equal(applyBannerOcrReplace('武者鸡出了食3回照'), '武者鸡使出了食3回照');
assert.equal(applyBannerOcrReplace('武者鸡出了會2应对!虫结阵!'), '武者鸡使出了會2应对!虫结阵!');

// ── 边界：不误伤 ──
assert.equal(applyBannerOcrReplace('完美的召唤了幻影灵菇！'), '完美的召唤了幻影灵菇！'); // 已正确不自激
assert.equal(applyBannerOcrReplace('他走出了房间'), '他走出了房间'); // 普通「出了」无星级不误伤
assert.equal(applyBannerOcrReplace('使出了力量增效'), '使出了力量增效'); // 正确文本不动

// ── 幂等（替换表核心纪律） ──
for (const sample of [
  '棒棒糖味猫貓召晚了完美的地甲虫！',
  '武者鸡出了食3回照',
  '宠物目的恶红钴使使出了虫市！',
  'XX召喚了YY',
  '完全不相关的文本',
]) {
  const once = applyBannerOcrReplace(sample);
  assert.equal(applyBannerOcrReplace(once), once, `幂等失败: ${sample}`);
}
console.log(`[1] 规则表 ${BANNER_OCR_REPLACE.length} 条 + 幂等 ✓`);

// ── 门控过表联动：错字标记文本应判为横幅（修前整条被丢） ──
assert.equal(isBannerText('棒棒糖味猫貓召晚了完美的地甲虫！'), true, '召晚了 门控不过表 = 换人整条丢失');
assert.equal(isBannerText('武者鸡出了食3回照！'), true, '使字丢失 门控不过表 = 技能整条丢失');
assert.equal(isBannerText('随便一句没有标记的话'), false);

// ── 解析联动：错字标记文本应解析出正确事件 ──
const pets: BannerPetRef[] = [
  { name: '地甲虫', candidateNames: ['地甲虫'] },
  { name: '回照', candidateNames: ['回照'] },
];
const sw = parseBannerText('my', '棒棒糖味猫貓召晚了完美的地甲虫！', pets, []);
assert.equal(sw.type, 'switch', `召晚了 应解析为 switch，得 ${sw.type}`);
if (sw.type === 'switch') assert.equal(sw.pet?.name, '地甲虫');

const sk = parseBannerText('my', '武者鸡出了食3回照！', pets, [], ['回照']);
assert.equal(sk.type, 'use_skill', `使字丢失 应解析为 use_skill，得 ${sk.type}`);
if (sk.type === 'use_skill') {
  assert.equal(sk.star, 3);
  assert.equal(sk.skillName, '回照');
}

console.log('[2] 门控+解析过表联动 ✓');
console.log('smoke_ocr_replace: ALL PASS');
