/**
 * 2026-12-02 实机（假阵亡 / 2s 薄预估）日志与黑匣子埋点守卫（源文本断言）。
 *
 * 为什么用源文本：这些点位的运行时行为依赖浮窗/协议会话，headless 跑不到；
 * 源文本断言防「后续重构把埋点删了但没人发现」。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const mirror = readFileSync(
  new URL('../src/lib/assistantBattleMirror.ts', import.meta.url),
  'utf8',
);
const feed = readFileSync(
  new URL('../src/lib/protocolTruthFeed.ts', import.meta.url),
  'utf8',
);
const poller = readFileSync(
  new URL('../src/lib/assistantAutoPoller.ts', import.meta.url),
  'utf8',
);

test('薄预估 miss 必须留「哪一项键变了」的指纹日志', () => {
  assert.match(mirror, /\[薄预估·键\] miss：变=/);
  assert.match(mirror, /quickDamageKeyParts\(/);
  assert.match(mirror, /const QUICK_KEY_LABELS = \[/);
  assert.match(mirror, /quickDamagePrevParts = __keyParts/);
});

test('假阵亡黑匣子：I1/I2 与 death_hp_conflict 计数必须可读', () => {
  assert.match(feed, /export function getProtocolInvariantCounts\(\)/);
  assert.match(feed, /\[death_hp_conflict\]/);
  assert.match(feed, /invariantDeadActing \+= 1/);
  assert.match(feed, /invariantDeadDamaged \+= 1/);
  assert.match(mirror, /\[dead_pet_acting\]/);
  assert.match(mirror, /\[death_hp_conflict\]/);
});

test('伤害观测必须把原始行锚点送进 diag（19 vs 模型那类可对回协议行）', () => {
  assert.match(mirror, /skill_id: r\.skillId/);
  assert.match(mirror, /actor_slot: r\.actorSlot/);
  assert.match(mirror, /target_cluster: r\.targetCluster/);
  assert.match(mirror, /unmapped_effects: unmappedEffects/);
});

test('实测对位侧别必须走基感知解码（2026-12-02 水炮 286 被硬编码 1..6=my 拒掉）', () => {
  // 唯一解码口：pair 匹配用 decodedClusterOf → decodeClusterSlot（base 感知）。
  assert.match(feed, /function decodedClusterOf\(/);
  assert.match(feed, /const rActor = decodedClusterOf\(r\.actorSlot\)/);
  assert.match(feed, /const rTarget = decodedClusterOf\(r\.targetCluster\)/);
  // 不得再出现硬编码两段映射（旧 bug 位）。
  assert.doesNotMatch(feed, /n >= 1 && n <= 6/);
  assert.doesNotMatch(feed, /n >= 401 && n <= 406/);
  // 未命中审计必须可读（side/slot/skill 哪层拒的）。
  assert.match(feed, /auditProtocolObservedDamageForPair/);
  assert.match(mirror, /\[实测·对位\] 未命中/);
});

test('ADR-447 P1a：预览键/路径/分段/直方图必须可读（先量后改）', () => {
  // 键逐项 diff + 路径/变体/耗时
  assert.match(mirror, /\[预估·键\] miss cause=/);
  assert.match(mirror, /path=\$\{pathInfo\.path\}/);
  assert.match(mirror, /variants=\$\{pathInfo\.variants\}/);
  assert.match(mirror, /变=\$\{changed\.length/);
  // per-build 分段必须覆盖 legal/sacrifice/switch/advice/speed
  assert.match(mirror, /legal \$\{__legalMs/);
  assert.match(mirror, /牺牲 \$\{__sacrificeMs/);
  assert.match(mirror, /换人 \$\{__switchMs/);
  assert.match(mirror, /advice \$\{__adviceMs/);
  assert.match(mirror, /speed \$\{__speedMs/);
  // 直方图/总次数 + 淘汰计数（去重会掩盖真实装配次数）
  assert.match(mirror, /\[预估·计数\] builds=/);
  assert.match(mirror, /previewStats\.evict/);
  assert.match(mirror, /dtoBuildHist\[/);
  // P1a.1（mimo v3 M5）：byCause/byTurn/keyHash 必须真正打出来
  assert.match(mirror, /byCause=\[/);
  assert.match(mirror, /byTurn=\[/);
  assert.match(mirror, /key=\$\{__buildKeyHash\}/);
  // 构建入口带 cause（mirrorTick/pushCurrent/snapshot）
  assert.match(mirror, /snapshotToMirrorJson\(lastSnapshot, 'mirrorTick'\)/);
  assert.match(mirror, /snapshotToMirrorJson\(lastSnapshot, 'pushCurrent'\)/);
  assert.match(mirror, /snapshotToMirrorJson\(snap, 'snapshot'\)/);
  // 观测/fixDamage 路径也带 cause
  assert.match(mirror, /previewsFor\(lastSnapshot, 'observation'\)/);
  assert.match(mirror, /previewsFor\(lastSnapshot, 'fixDamage'\)/);
});

test('ADR-448 L0：技能面选源/键碰撞/使用率缺失/epoch 审计必须可读', () => {
  // 技能面选源：簇/实体/名字/来源/合成分
  assert.match(feed, /\[skill-face\] side=/);
  assert.match(feed, /faceCluster=\$\{skillsFaceCluster\}/);
  assert.match(feed, /faceEntity=\$\{faceEntity/);
  // 身份键碰撞（entity 当 cluster / 面簇跨侧）
  assert.match(feed, /\[identity·键碰撞\]/);
  assert.match(feed, /entity\/cluster 键空间混用/);
  // ADR-448 L0.1：协议池 entry 的 name/ids/owner 同源审计（串面写入口的直接证据）
  assert.match(feed, /\[技能池·键\]/);
  assert.match(feed, /\[技能池·键冲突\]/);
  assert.match(feed, /idsOwnerSide=\$\{idsOwnerSide\}/);
  assert.match(feed, /lastPoolKeyAudit\.clear\(\)/);
  // 协议池逐条目 + 技能面校正入口
  assert.match(poller, /\[技能池·条目\]/);
  assert.match(poller, /\[技能面·校正\]/);
  // 面板预估缺失（quick 已算未合并 / 无预览）与性格推断缺失
  assert.match(mirror, /\[预估·缺失\]/);
  assert.match(mirror, /quick-present-not-merged/);
  assert.match(mirror, /\[性格推断·缺失\]/);
  // 预览代次自增原因
  assert.match(mirror, /\[epoch\] bump=/);
  assert.match(poller, /invalidateDamagePreviewCache\('post-restore-skill-face'\)/);
});
