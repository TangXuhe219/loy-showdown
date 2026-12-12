// smoke_viewmode · ADR-221 D2 显示层模式三态机向量（纯逻辑，零依赖叶子模块直测）。
// 覆盖：优先级链（手动锁定 > 正证粘滞 > 身份直接判定 > 置信推断）、纪元高水位防漏斗吞证据、
// 0x130b 兜底、复位语义、观战判定（收束≥2 且双证据皆无）、ADR-414 AD-3 稳定化（正证粘滞 /
// 单向升格 / 换局复位）。机器判据版单测见 tests/viewModeStateMachine.test.ts（npm test 内跑）。
// 运行：node build_smoke_viewmode.mjs && node smoke_viewmode.out.mjs
import {
  getViewMode,
  getViewModeOverride,
  applyViewModeOverride,
  noteEpochForViewMode,
  noteEvidence0x130b,
  noteRoundClosed,
  resetViewModeForNewBattle,
  viewModeEvidenceDigest,
  noteIdentityVerdict,
  getIdentityVerdict,
} from './src/lib/assistantViewMode';

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean): void {
  if (cond) {
    pass += 1;
    console.log(`  ok ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name}`);
  }
}

// ── ① 会话冷启动：unknown（无任何证据）──
resetViewModeForNewBattle();
ok('冷启动 unknown', getViewMode() === 'unknown');

// ── ② 纪元高水位：feed 先见纪元、漏斗后复位 ⇒ 证据不丢（ADR-221 时序设计 +
//    2026-11-10 修正：pending 0x3bc 在复位时先转成本局证据、再抬基线）──
noteEpochForViewMode(5, 'starter');
resetViewModeForNewBattle(); // 漏斗复位：pending 0x3bc 转成本局 saw0x3bc（证据不丢）
ok('复位后 0x3bc 证据转化 ⇒ participate（基线抬到高水位，证据随局保留）', getViewMode() === 'participate');
noteEpochForViewMode(6, 'starter'); // 新局 0x3bc ⇒ 纪元超基线
ok('纪元超基线 ⇒ participate（0x3bc 证据）', getViewMode() === 'participate');

// ── ③ 复位后再见同纪元 ⇒ 不误判（高水位幂等）──
resetViewModeForNewBattle(); // 消费 ② 的 pending 0x3bc
resetViewModeForNewBattle(); // 干净新局（无 0x3bc 证据）
ok('复位后同纪元 ⇒ unknown（不残留上局证据）', getViewMode() === 'unknown');
noteEpochForViewMode(6, 'starter'); // 同值回报不上抬水位 ⇒ 不是证据
ok('同纪元重报不产生证据', getViewMode() === 'unknown');

// ── ④ 0x130b 兜底（捕获漏 0x3bc 的参战局：首次锁招即升）──
noteEvidence0x130b();
ok('0x130b ⇒ participate', getViewMode() === 'participate');
resetViewModeForNewBattle();
ok('复位清 0x130b', getViewMode() === 'unknown');

// ── ⑤ 观战置信：收束 ≥2 且双证据皆无 ⇒ spectate；1 次收束仍 unknown（保守）──
noteRoundClosed();
ok('收束 1 次 ⇒ 仍 unknown', getViewMode() === 'unknown');
noteRoundClosed();
ok('收束 2 次 ⇒ spectate', getViewMode() === 'spectate');

// ── ⑥ 优先级链：spectate 置信下证据后到（0x130b）⇒ 热升 participate（只升不降）──
noteEvidence0x130b();
ok('spectate 下 0x130b 后到 ⇒ 升 participate', getViewMode() === 'participate');

// ── ⑦ 手动锁定 > 一切证据；锁定期间证据不翻转；'auto' 解除 ──
applyViewModeOverride('spectate');
ok('手动锁 spectate ⇒ 盖过 0x130b 证据', getViewMode() === 'spectate');
ok('锁定态读面一致', getViewModeOverride() === 'spectate');
noteEpochForViewMode(99, 'starter');
ok('锁定期间纪元证据不翻转', getViewMode() === 'spectate');
applyViewModeOverride('auto');
ok('auto 解除 ⇒ 回证据驱动（0x130b/纪元在）⇒ participate', getViewMode() === 'participate');

// ── ⑧ 复位清手动锁定（用户意图只对本局有效）──
applyViewModeOverride('spectate');
resetViewModeForNewBattle(); // 消费 ⑦ 的 pending 0x3bc（按设计转成本局正证）
resetViewModeForNewBattle(); // 干净新局
ok('复位清手动锁定', getViewMode() === 'unknown' && getViewModeOverride() === null);

// ── ⑪ ADR-414 AD-3 稳定化：正证粘滞不降级 + 单向升格 + 换局复位 ──
resetViewModeForNewBattle();
noteEvidence0x130b();
noteRoundClosed();
noteRoundClosed();
noteIdentityVerdict('spectate');
ok('ADR-414 ①：0x130b 正证粘滞，收束/身份判观战都不得降级', getViewMode() === 'participate');

resetViewModeForNewBattle();
noteRoundClosed();
noteRoundClosed();
ok('ADR-414 ②：收束≥2 零正证 ⇒ spectate', getViewMode() === 'spectate');
noteEvidence0x130b();
ok('ADR-414 ②：迟到 0x130b ⇒ 单向升格 participate', getViewMode() === 'participate');

resetViewModeForNewBattle();
ok('ADR-414 ④：换局复位回 unknown（粘滞/证据不跨局）', getViewMode() === 'unknown');

// ── ⑩ ADR-225 身份判定证据位（每局 Rust 判定 > 0x3bc 间接证据；0x130b 行动铁证最高）──
resetViewModeForNewBattle();
noteIdentityVerdict('participate');
ok('身份判参战 ⇒ participate', getViewMode() === 'participate');
ok('身份判定可读', getIdentityVerdict() === 'participate');

resetViewModeForNewBattle();
noteIdentityVerdict('spectate');
ok('身份判观战 ⇒ spectate（无需等收束≥2）', getViewMode() === 'spectate');

resetViewModeForNewBattle();
noteIdentityVerdict('unknown');
ok('身份判定 unknown 不写入证据（二义≠判非参战）', getIdentityVerdict() === null && getViewMode() === 'unknown');

resetViewModeForNewBattle();
noteIdentityVerdict('spectate');
noteEvidence0x130b();
ok('身份判观战后 0x130b ⇒ 自愈回 participate（行动铁证优先）', getViewMode() === 'participate');

resetViewModeForNewBattle();
noteIdentityVerdict('spectate');
applyViewModeOverride('participate');
ok('手动锁定仍压过身份判定', getViewMode() === 'participate');

resetViewModeForNewBattle();
noteIdentityVerdict('spectate');
resetViewModeForNewBattle();
ok('复位清身份判定', getIdentityVerdict() === null && getViewMode() === 'unknown');

// ── ⑨ digest 可读（诊断面冒烟）──
const d = viewModeEvidenceDigest();
ok('digest 含模式与证据键', d.includes('mode=') && d.includes('partEpoch=') && d.includes('0x130b=') && d.includes('identity='));

// ── ⑩ ADR-468 D1：fallback_1316 / turn_regression 抬边界纪元不记参证（观战不误判参战）──
resetViewModeForNewBattle();
noteEpochForViewMode(200, 'fallback_1316'); // 0x1316 兜底开局：边界纪元涨、参战水位不动
noteRoundClosed();
noteRoundClosed();
ok('fallback 纪元上涨 ≠ 参战证据（仍 spectate）', getViewMode() === 'spectate');
noteEpochForViewMode(201, 'turn_regression'); // 回合回归兜底：同不参证
ok('turn_regression 纪元上涨 ≠ 参战证据', getViewMode() === 'spectate');
noteEpochForViewMode(202, 'none'); // 旧壳无 epochSource：不记参证
ok('未知来源不记参证', getViewMode() === 'spectate');
noteEpochForViewMode(203, 'starter'); // 真 0x3bc（官方恢复/参战）⇒ 参战水位超基线
ok('starter 来源仍记参证（水位派生保留）', getViewMode() === 'participate');

console.log(fail === 0 ? `smoke_viewmode: ${pass} passed` : `smoke_viewmode: ${pass} passed, ${fail} FAILED`);
if (fail > 0) process.exitCode = 1;
