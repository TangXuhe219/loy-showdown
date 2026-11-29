/**
 * 单测：视图三态机 0x3bc 证据不再被「事件漏接自愈」路径消费（2026-11-10 18:08 局 spectate 误判）。
 *
 * 运行：`node --test tests/view_mode_epoch_evidence.test.ts`（模块零依赖）
 *
 * 事故形态：0x3bc 事件漏接 ⇒ 靠读面发现纪元自增（1→2）触发自愈复位；旧实现
 * `epochAtBattleStart = epochHighWater` 把基线抬到高水位 ⇒ `highWater > baseline`
 * 恒 false——自愈恰好消费掉了「纪元自增」这个 0x3bc 定义性证据。三项正向证据
 * （0x3bc 被吞 / 0x130b=0 / identity 未出）同时缺席 ⇒ roundsClosed≥2 落 spectate
 * （军师停算 + 观战文案 + 首发建议不发）。
 *
 * 注：模块态是单例（纪元只升不降），测试用**单调递增基线**隔离各用例，不互相污染。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getViewMode,
  getViewModeEvidence,
  noteEpochForViewMode,
  noteEvidence0x130b,
  noteRoundClosed,
  resetViewModeForNewBattle,
  viewModeEvidenceDigest,
} from '../src/lib/assistantViewMode.ts';

let nextBase = 0;
/** 回到「上一局已开、本局未开」的干净态：纪元单调抬到新基线并复位（消费掉自增证据）。 */
function fresh(): number {
  nextBase += 10;
  noteEpochForViewMode(nextBase);
  resetViewModeForNewBattle();
  return nextBase;
}

test('自愈路径（事件漏接，读面发现纪元自增）：0x3bc 证据保留，不再落 spectate', () => {
  const base = fresh();
  noteRoundClosed();
  noteRoundClosed();
  // 新局 0x3bc 事件漏接 —— 读面才发现纪元自增（自愈复位）
  noteEpochForViewMode(base + 1);
  resetViewModeForNewBattle(); // 旧实现在这里把证据连同基线一起消费
  // 新局再收束两回合（0x130b 缺席、identity 未出——18:08 局同形态）
  noteRoundClosed();
  noteRoundClosed();
  assert.equal(getViewMode(), 'participate', '纪元自增 = 0x3bc 证据 ⇒ participate（旧实现此处=spectate）');
  assert.equal(getViewModeEvidence().saw0x3bc, true);
  assert.match(viewModeEvidenceDigest(), /saw3bc=1/);
});

test('直收 0x3bc 事件路径（复位先于水位抬升）：高水位差仍判 participate', () => {
  const base = fresh();
  noteRoundClosed();
  noteRoundClosed();
  resetViewModeForNewBattle(); // 事件先复位（baseline=base，pending 无）
  noteEpochForViewMode(base + 1); // 水位后抬
  noteRoundClosed();
  noteRoundClosed();
  assert.equal(getViewMode(), 'participate');
});

test('结算/停止复位（无纪元自增）：saw0x3bc 诚实为 false，纯负向证据可判 spectate', () => {
  fresh(); // 上一局经 0x3bc 开局（saw0x3bc=true）
  resetViewModeForNewBattle(); // 结算复位：无纪元自增 ⇒ pending=false ⇒ saw0x3bc 归 false
  noteRoundClosed();
  noteRoundClosed(); // 无 0x3bc/0x130b/identity —— 真实观战回放形态
  assert.equal(getViewMode(), 'spectate');
  assert.equal(getViewModeEvidence().saw0x3bc, false);
});

test('0x130b 铁证仍最高优先（不被本修复影响）', () => {
  fresh();
  noteRoundClosed();
  noteRoundClosed();
  noteEvidence0x130b();
  assert.equal(getViewMode(), 'participate');
  assert.match(viewModeEvidenceDigest(), /0x130b=1/);
});
