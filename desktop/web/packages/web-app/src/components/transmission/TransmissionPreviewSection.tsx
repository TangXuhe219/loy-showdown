/**
 * 传动模拟卡片（配队编辑技能 tab 内嵌，ADR-408 AD-1；2026-11-28 v1.1 修订）
 *
 * 产品口径：传动模拟本为配队而生（5 回合槽位轮换影响技能上手节奏与配招），
 * 故直接长在配队编辑技能 tab 的 4 槽下方，作为页面内的一张卡，而不是跳去另一个页面。
 * **技能自动代入**：直接消费当前编辑槽的 4 个技能（用户 2026-11-28：「技能应该自动代入」）。
 *
 * 当前实际实现效果（v1.1）：
 * - 触发：4 个技能槽全满且**至少一个**技能 `transmission > 0` 才渲染；否则整块返回 null
 *   （技能不足 4 个 / 某槽技能查不到 → 不渲染，与工具页「4 槽全满才自动计算」一致）；
 * - 计算：唯一来源 = wasm 导出 `battle_transmission_simulate`（ADR-335 / L1-003），
 *   本组件**不实现任何传动算法**；入参按槽序组装（`buildTransmissionSimulateArgs`），
 *   技能增删 / **拖动排序** → 签名变化 → 表格实时重算；
 * - 就绪：挂载经 `useBattleWasmReady` 触发 battle-core 通道（与队伍检查共用同一份产物，
 *   已加载时零重复下载），就绪后自动重算（2026-11-28 修：此前从不初始化 ⇒ 恒判「缺导出」）；
 * - **默认展开**：直接显示初始 + 5 回合逐回合位置表（与工具页同一共享表格组件，
 *   L2-011），标题行可收起；引擎结果未就绪时只显示摘要行，不画空表；
 * - 引擎未就绪 → 摘要行「引擎加载中」；就绪但缺导出 ⇒ 显式提示「不可用」，
 *   不静默、不冒充「无变化」（L1-019）；
 * - v1.1 移除「打开完整传动模拟」深链出口：工具页并无锁槽/覆写等额外能力，
 *   跳过去等于让用户重选一遍技能（用户 2026-11-28：「跳转另一个页面就没有什么意义了」）。
 *   工具页路由保留（术语弹窗跳转 / 工具 Hub 入口仍可用）。
 * ✅ 符合 L1-003 / L1-007 / L1-016 / L1-019、L2-011
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, HarmonyCard } from '@loyshowdown/shared-ui';
import { battleTransmissionSimulate } from '../../wasm/battleCore';
import type { SkillEntry } from '../../data/skillCatalog';
import { useBattleWasmReady } from '../../hooks/useBattleWasmReady';
import { TransmissionRoundsTable } from './TransmissionRoundsTable';
import {
  buildTransmissionSimulateArgs,
  shouldShowTransmissionPreview,
  summarizeTransmissionPreview,
} from './transmissionPreviewModel';

export interface TransmissionPreviewSectionProps {
  /** 按槽序排列的 4 个技能（槽空 / 目录未就绪时为 null） */
  skills: Array<SkillEntry | null | undefined>;
}

export function TransmissionPreviewSection({
  skills,
}: TransmissionPreviewSectionProps): React.ReactElement | null {
  const { t } = useTranslation();
  const wasmReady = useBattleWasmReady();
  /** 默认展开（v1.1）：进技能 tab 即可看到 5 回合表，不用再点一次 */
  const [expanded, setExpanded] = useState(true);

  const applicable = shouldShowTransmissionPreview(skills);
  /** 技能身份签名：技能槽位/技能内容变化才触发重算（避免每次渲染都过一遍 wasm）。
   *  含槽序 ⇒ 拖动排序换位置后签名变化 ⇒ 表格跟着变（用户 2026-11-28 口径）。 */
  const signature = skills.map((s) => (s ? `${s.id}:${s.transmission}` : '-')).join('|');

  const result = useMemo(() => {
    if (!applicable || !wasmReady) return null;
    const { values, names } = buildTransmissionSimulateArgs(skills);
    return battleTransmissionSimulate(values, names, 5);
    // signature 已覆盖 skills 的内容身份（id + 传动值，含槽序）；wasmReady 驱动就绪后重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applicable, signature, wasmReady]);

  if (!applicable) return null;

  const summary = result ? summarizeTransmissionPreview(skills, result.lastChangedRound) : null;

  return (
    <div data-testid="transmission_preview_section" style={{ marginTop: spacing.md }}>
      <HarmonyCard>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>
              {t('transmission_embed_title')}
            </div>
            <div
              data-testid="transmission_preview_summary"
              style={{
                marginTop: 2,
                fontSize: 12,
                color: summary == null ? colors.warning : colors.textSecondary,
              }}
            >
              {summary == null
                ? wasmReady
                  ? t('transmission_engine_unavailable')
                  : t('transmission_engine_loading')
                : summary.kind === 'stable'
                  ? t('transmission_embed_summary_stable', { count: summary.transmissionCount })
                  : t('transmission_embed_summary_changed', {
                      count: summary.transmissionCount,
                      round: summary.round,
                    })}
            </div>
          </div>
          {/* 有引擎结果才可收起/展开（无结果时展开是空点击） */}
          {result != null && (
            <button
              type="button"
              data-testid="transmission_preview_toggle"
              onClick={() => setExpanded((v) => !v)}
              style={{
                flexShrink: 0,
                padding: '4px 10px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.textSecondary,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              {expanded ? t('collapse') : t('expand')}
            </button>
          )}
        </div>
        {/* 表格：与工具页同一共享组件（bare = 不套第二层卡片） */}
        {expanded && result && (
          <div style={{ marginTop: spacing.sm }}>
            <TransmissionRoundsTable result={result} testIdPrefix="team_trans_" bare />
          </div>
        )}
      </HarmonyCard>
    </div>
  );
}
