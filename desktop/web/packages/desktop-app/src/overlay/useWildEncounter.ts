/**
 * PVE 野怪卡订阅（ADR-288 §八）：常驻监听协议馈送，维护当前野怪列表。
 *
 * 当前实际实现效果：
 * - `wild_encounter`：合法载荷整表替换（`current` 为空 = 当前战斗结束，`previous` 由 Rust 转存
 *   保留供核对），坏载荷保持现状；
 * - 流量采集转为 `idle` / 新对局广播 / 目标游戏退出 ⇒ 清空，防止结算帧丢失后卡片残留；
 * - `enabled=false`（技能池、HUD 等子窗）不订阅。
 */
import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';

/** 诊断出口：写进助手日志（`[wild-ui]` 行），用于定位「卡片不出现」。 */
const diag = (message: string) => {
  void invoke('assistant_diag_log', { scope: 'wild-ui', message }).catch(() => {});
};
import type { ProtocolFeedPayload } from '../lib/assistantProtocolSeam';
import { EV_ASSISTANT_TARGET_MISSING } from '../lib/assistantCapture';
import { EVENT_PROTOCOL_FEED } from '../lib/protocolFeed';
import { parseWildUnits, type WildUnitsState } from '../lib/wildEncounter';

const EMPTY: WildUnitsState = { current: [], previous: [] };

/** 新对局广播（主窗发，与 OverlayRoot 同一事件）。 */
const EV_PROTOCOL_NEW_GAME = 'loy:protocol:new-game';
/** 设置页 PVE 开关变化广播（Rust `assistant_set_wild_card_enabled` 发出）。 */
const EV_WILD_CARD_ENABLED = 'loy:wild-card:enabled';
/** 兼容旧版本写入的键（新版以 Rust 快照为单一真相源，读到后清理）。 */
const LEGACY_STATE_KEY = 'loy_wild_card_state';

export interface WildEncounterState extends WildUnitsState {
  /** PVE 开关（true ⇒ 浮窗常驻，即使无数据也显示两个空区）。 */
  switchOn: boolean;
  /** 用户显式关闭（×）后为 true；新数据到达即自动恢复显示。 */
  dismissed: boolean;
  dismiss: () => void;
}

export function useWildEncounter(enabled: boolean): WildEncounterState {
  const [units, setUnits] = useState<WildUnitsState>(EMPTY);
  const [dismissed, setDismissed] = useState(false);
  /** PVE 开关：开启 ⇒ 浮窗常驻（无数据也显示两个空区）；关闭 ⇒ 不显示。 */
  const [switchOn, setSwitchOn] = useState(false);

  useEffect(() => {
    if (!enabled) return undefined;
    // 单一真相源 = Rust（`wild_card_state_json`）：挂载/开关变化时拉取，避免陈旧卡片。
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const track = (pending: Promise<() => void>) => {
      void pending.then((unlisten) => {
        if (disposed) unlisten();
        else unlisteners.push(unlisten);
      });
    };
    const pull = async () => {
      try {
        const raw = await invoke<string>('wild_card_state_json');
        const next = parseWildUnits(raw);
        diag(`拉取快照：${next ? `${next.current.length}/${next.previous.length}` : 'parse-fail'}`);
        if (next) setUnits(next);
      } catch {
        /* 拉取失败保持现状 */
      }
    };
    void pull();
    // 开关是「常驻」的唯一真相：挂载即拉取，并监听设置页变更。
    void invoke<boolean>('assistant_get_wild_card_enabled')
      .then((on) => setSwitchOn(on === true))
      .catch(() => {});
    track(
      listen<boolean>(EV_WILD_CARD_ENABLED, (event) => setSwitchOn(event.payload === true)),
    );
    try {
      localStorage.removeItem(LEGACY_STATE_KEY);
    } catch {
      /* 忽略 */
    }
    track(
      listen<ProtocolFeedPayload>(EVENT_PROTOCOL_FEED, (event) => {
        const payload = event.payload;
        // 常驻语义：status idle / 新局 / 目标退出都不清空——用户口径「面板常驻」，
        // 抓到/打完仍要能看到上一只。（清空只能由「显式关闭」或应用重启发生。）
        if (payload?.kind !== 'wild_encounter' || typeof payload.wildUnitsJson !== 'string') return;
        const next = parseWildUnits(payload.wildUnitsJson);
        diag(`收到载荷：${next ? `${next.current.length}/${next.previous.length}` : 'parse-fail'}（${payload.wildUnitsJson.length}B）`);
        if (next) {
          setUnits(next);
          // 新数据到达 ⇒ 取消之前的显式关闭（常驻语义下的「重新出现」）。
          setDismissed(false);
        }
      }),
    );
    // 新局 / 目标退出不再清空（常驻）；保留监听仅为将来需要区分场景时使用。
    void EV_PROTOCOL_NEW_GAME;
    void EV_ASSISTANT_TARGET_MISSING;
    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [enabled]);

  diag(`hook 状态：${units.current.length}/${units.previous.length} dismissed=${dismissed}`);
  return {
    ...units,
    switchOn,
    dismissed,
    dismiss: () => setDismissed(true),
  };
}
