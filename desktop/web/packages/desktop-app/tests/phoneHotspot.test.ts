/**
 * 热点采集模式批 1（ADR-355）· phoneHotspot 契约归一单测（node --test，裸环境可跑）。
 *
 * 覆盖：
 * | # | 场景 | 断言 |
 * |---|---|---|
 * | 1 | wire 全字段 | 原样透传（字段名 camelCase 契约） |
 * | 2 | 缺字段 / 类型漂移 | 机械补默认（string 空串 / bool false），不抛 |
 * | 3 | clients 非数组 | 归一为空数组 |
 * | 4 | clients 条目缺字段 | 条目字段补空串，不丢条目 |
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEGRADED_HOTSPOT_OFF,
  DEGRADED_HOTSPOT_UNSUPPORTED,
  DEGRADED_NO_WAN_IFACE,
  DEGRADED_PHONE_NOT_CONNECTED,
  extractHotspotErrorCode,
  normalizePhoneHotspotEnv,
  normalizePhoneHotspotState,
  phoneModeHintCode,
  phoneModeHintText,
} from '../src/lib/phoneHotspot.ts';

test('normalizePhoneHotspotState：wire 全字段透传（camelCase 契约）', () => {
  const wire = {
    ok: true,
    action: 'on',
    state: 'On',
    ssid: '多多-测试',
    passphrase: 'abc123',
    error: '',
  };
  assert.deepEqual(normalizePhoneHotspotState(wire), wire);
});

test('normalizePhoneHotspotState：缺字段 / 类型漂移 → 机械补默认', () => {
  const out = normalizePhoneHotspotState({ ok: 'yes', state: 3 });
  assert.deepEqual(out, {
    ok: false,
    action: '',
    state: '',
    ssid: '',
    passphrase: '',
    error: '',
  });
  assert.deepEqual(normalizePhoneHotspotState(undefined), {
    ok: false,
    action: '',
    state: '',
    ssid: '',
    passphrase: '',
    error: '',
  });
});

test('normalizePhoneHotspotEnv：clients 非数组 → 空数组；全字段透传', () => {
  const wire = {
    ok: true,
    hotspotActive: true,
    hotspotIp: '192.168.137.1',
    wanName: '\\Device\\NPF_{AAAA}',
    wanIp: '10.0.0.2',
    clients: [
      { ip: '192.168.137.25', mac: 'AA-BB-CC-DD-EE-FF' },
      { ip: '192.168.137.26', mac: '' },
    ],
    error: '',
  };
  assert.deepEqual(normalizePhoneHotspotEnv(wire), wire);
  const broken = normalizePhoneHotspotEnv({ ok: true, clients: 'oops' });
  assert.deepEqual(broken.clients, []);
});

test('normalizePhoneHotspotEnv：clients 条目缺字段 → 补空串不丢条目', () => {
  const out = normalizePhoneHotspotEnv({ clients: [{ ip: '192.168.137.25' }, null, { mac: 'AA' }] });
  assert.deepEqual(out.clients, [
    { ip: '192.168.137.25', mac: '' },
    { ip: '', mac: '' },
    { ip: '', mac: 'AA' },
  ]);
});

test('phoneModeHintCode：环境快照 → 提示码（优先级 热点未开 > 无WAN > 等手机）', () => {
  const base = { ok: true, hotspotActive: true, wanName: '\\Device\\NPF_{A}', clients: [{ ip: '192.168.137.25', mac: 'AA' }] };
  // 就绪：无提示
  assert.equal(phoneModeHintCode(base), '');
  // 热点没开（即使没 WAN / 没手机也先提示开热点）
  assert.equal(phoneModeHintCode({ ...base, hotspotActive: false }), DEGRADED_HOTSPOT_OFF);
  // 无 WAN 出口网卡
  assert.equal(phoneModeHintCode({ ...base, wanName: '' }), DEGRADED_NO_WAN_IFACE);
  // 等手机连接
  assert.equal(phoneModeHintCode({ ...base, clients: [] }), DEGRADED_PHONE_NOT_CONNECTED);
  // 探测自身失败：不编提示
  assert.equal(phoneModeHintCode({ ...base, ok: false }), '');
});

test('phoneModeHintText / extractHotspotErrorCode：已知码有文案，未知码不编造', () => {
  for (const code of [
    DEGRADED_HOTSPOT_OFF,
    DEGRADED_PHONE_NOT_CONNECTED,
    DEGRADED_NO_WAN_IFACE,
    DEGRADED_HOTSPOT_UNSUPPORTED,
  ]) {
    assert.notEqual(phoneModeHintText(code), '');
  }
  assert.equal(phoneModeHintText('mystery_code'), '');
  // Rust winrt_err 以 `hotspot_unsupported：` 前缀标注不支持
  assert.equal(
    extractHotspotErrorCode('hotspot_unsupported：本机不支持移动热点（0x80070490）'),
    DEGRADED_HOTSPOT_UNSUPPORTED,
  );
  assert.equal(extractHotspotErrorCode('开启热点超时（系统没有响应）'), '');
});
