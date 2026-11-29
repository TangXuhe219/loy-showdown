/**
 * 弱点 × 热门威胁交叉视图（ADR-060 v2.0 · AD-11「综合」）
 *
 * v2.0 重构（用户裁定 2026-09-24）：威胁清单 = **阵容感知推导**（derive_threats：
 * 全图鉴池 × 我方克制路径 × 使用率权重）——每套阵容结果不同，废除固定清单主位。
 * 「综合」= 弱什么属性 ⇒ 主打该属性的高使用率精灵浮上来（实战数据可用时加权，
 * 不可用时纯克制排序，依然随阵容变化）。
 *
 * 合规：L1-003（UI 仅渲染，推导在 wasm）/ L1-007（令牌）/ §3.3（TypeIcon+中文名）。
 */
import { useEffect, useMemo, useState } from 'react';
import { colors, spacing, tint, TypeIcon, getTypeName, borderRadius } from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { TypeChart } from '../../data/typeChartCatalog';
import type { AnalysisMember } from './TeamAnalysisCard';
import { deriveThreats, type DerivedThreat, type MemberInput as WasmMemberInput } from '../../wasm/teamAdvisor';
import { refreshPopularOffenders, usageWeights } from '../../services/popularOffenders';
import { onThreatCatalogReady, prefetchThreatPool, threatPool } from '../../services/offenderCatalog';

/** 威胁精灵输入摘要（父页装配或本组件兜底装配的统一形态） */
export interface ThreatSectionProps {
  chart: TypeChart;
  members: AnalysisMember[];
}

/** 阵容弱面 × 热门威胁板块 */
export function ThreatCrossSection({ chart: _chart, members }: ThreatSectionProps) {
  const { t } = useTranslation();
  const [catalogReady, setCatalogReady] = useState(false);
  const [usageReady, setUsageReady] = useState(false);

  useEffect(() => {
    prefetchThreatPool();
    return onThreatCatalogReady(() => setCatalogReady(true));
  }, []);

  // M5 使用率权重刷新（成功信号触发重算——权重进 derive 的综合排序）
  useEffect(() => {
    if (members.length < 3) return;
    let cancelled = false;
    void refreshPopularOffenders(members.map((m) => m.name)).then(() => {
      if (!cancelled) setUsageReady((v) => !v);
    });
    return () => {
      cancelled = true;
    };
  }, [members]);

  const threats: DerivedThreat[] | null = useMemo(() => {
    if (members.length === 0) return null;
    const pool = threatPool();
    if (!pool || pool.length === 0) return null;
    // 使用率权重注入（实战数据可用时=综合排序；不可用=纯克制排序，仍随阵容变化）
    const weights = usageWeights();
    const weighted = weights.size > 0
      ? pool.map((p) => ({ ...p, usage_weight: weights.get(p.pet_name) ?? 0.15 }))
      : pool;
    const wasmMembers: WasmMemberInput[] = members.map((m) => ({
      defensive_types: m.types,
      attack_skill_types: m.skillTypes,
    }));
    return deriveThreats({ members: wasmMembers, pool: weighted, top_n: 6 });
  }, [members, catalogReady, usageReady]);

  if (!threats || threats.length === 0) return null;

  return (
    <div style={{ marginTop: spacing.sm }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: colors.warning }}>
          {t('team_analysis_threat_cross')}
        </span>
        <span style={{ fontSize: 11, color: colors.textTertiary }}>
          {t('team_analysis_threat_cross_hint_v2')}
        </span>
        {/* 综合口径戳：使用率加权（实战数据） vs 纯克制推导（随阵容变化） */}
        <span
          style={{
            fontSize: 10,
            padding: '1px 6px',
            borderRadius: borderRadius.round,
            background: usageWeights().size > 0 ? tint(colors.primary, 12) : tint(colors.textTertiary, 12),
            color: usageWeights().size > 0 ? colors.primary : colors.textTertiary,
          }}
        >
          {usageWeights().size > 0
            ? t('team_analysis_threat_source_data')
            : t('team_analysis_threat_source_derived')}
        </span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {threats.map((th) => (
          <div
            key={th.pet_name}
            data-testid="threat_cross_row"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 8px',
              borderRadius: borderRadius.r10,
              background: tint(colors.warning, 8),
              border: `1px solid ${tint(colors.warning, 28)}`,
              flexWrap: 'wrap',
            }}
          >
            <span style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>{th.pet_name}</span>
            {/* 它会用来打我的属性（倍率降序） */}
            <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
              {th.threatens.map((entry) => (
                <span
                  key={entry.type_label}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 6px',
                    borderRadius: borderRadius.r6, background: tint(colors.error, 12), fontSize: 11, color: colors.text,
                  }}
                >
                  <TypeIcon type={labelToKey(entry.type_label, t)} size={14} />
                  <span>{entry.type_label}</span>
                  <span style={{ fontWeight: 700, color: colors.error }}>×{trim(entry.multiplier)}</span>
                </span>
              ))}
            </span>
            {/* 我方攻击面可克它的属性 */}
            {th.beaten_by_labels && th.beaten_by_labels.length > 0 && (
              <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: colors.textTertiary }}>
                  {t('team_analysis_threat_beatable')}
                </span>
                {th.beaten_by_labels.map((l: string) => (
                  <span
                    key={l}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 6px',
                      borderRadius: borderRadius.r6, background: tint(colors.success, 12), fontSize: 11, color: colors.text,
                    }}
                  >
                    <TypeIcon type={labelToKey(l, t)} size={14} />
                    <span>{l}</span>
                  </span>
                ))}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** 引擎中文属性标签 → TypeIcon 枚举 key（引擎 label 唯一真相源，未知回退原串） */
function labelToKey(label: string, t: TFunction): string {
  for (const key of ENGINE_TYPES) {
    if (getTypeName(t, key) === label) return key;
  }
  return label;
}

/** 引擎 18 属性（与 wasm ENGINE_ALL_TYPES 同口径） */
const ENGINE_TYPES = [
  'normal', 'grass', 'fire', 'water', 'light', 'ground', 'ice', 'dragon',
  'electric', 'poison', 'bug', 'fighting', 'flying', 'cute', 'ghost', 'dark',
  'machine', 'phantom',
] as const;

/** 倍率展示：整数去小数点（2.0 → 2）。 */
function trim(multiplier: number): string {
  return multiplier % 1 === 0 ? String(multiplier) : multiplier.toFixed(1);
}
