// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * 诊断页（ADR-316 D1/D6 + ADR-436 D4 / CORR-UI-039）—— 唯一对账与工程自检入口。
 *
 * 2026-12-01 用户拍板：
 * - 顶栏「数据缺口长句」「能力结论条」与军师「4 项前提徽章」全数迁入本页，主战斗视图不打扰用户；
 * - 军师「合法动作」属开发对账能力，整体迁入本页默认折叠区（`<details>` 收起态）。
 *
 * ✅ 符合 L1-003（纯渲染）、L1-016（数据与按钮复用既有单点）、L1-019（未知显式不静默）。
 */
import type { ReactNode } from 'react';
import type { AdvisorPremise } from './AdvisorPage';

const ROW_BG = 'rgba(255,255,255,0.04)';
const BORDER = 'rgba(138,164,196,0.22)';
const TEXT = '#EEF3F8';
const TEXT_DIM = '#A9B8CA';
const ACCENT = '#5AA3F0';
const WARN = '#F0C94A';
const GOOD = '#4CC970';

export interface DiagnosisPageProps {
  /** Rust 采集健康（SupervisionPanel 同源字段；缺省 = 本帧无数据）。 */
  supervision?: {
    captureTotalFrames?: number;
    captureIface?: string;
    capturePsDrop?: number | null;
    capturePsRecv?: number | null;
    captureReason?: string;
    lastDiff?: string;
  };
  /** 协议真值块（缺口码 + 回合号）。 */
  protocol?: { panelGaps?: string[] | null; roundNo?: number } | null;
  /** 已本地化的缺口文案（原面板顶部缺口条已迁入此处）。 */
  gaps: string[];
  /** ADR-423 D2 能力矩阵结论（原面板顶部结论条已迁入此处）。 */
  capabilityConclusion?: string | null;
  /** 原军师页 4 项前提徽章（出战身份 / 技能面 / 敌方揭示 / 数据缺口），已迁入此处。 */
  premises?: AdvisorPremise[];
  /** 真值来源徽标文案（null = 纯视觉/无溯源）。 */
  truthBadge: string | null;
  /** ADR-436 D4：合法动作（开发对账），在诊断页默认折叠承载。 */
  legalActionsNode?: ReactNode;
  /** 打开回合动态账本（既有 section；仅诊断入口可达）。 */
  onOpenTurns(): void;
  /** 打开场面修正（既有 section）。 */
  onOpenField(): void;
  /** 既有回传按钮（账本上传 / 问题反馈），由调用方注入以复用单一实现。 */
  actions?: ReactNode;
}

function Row({ label, value, tone }: { label: string; value: string; tone?: 'warn' | 'good' }) {
  const color = tone === 'warn' ? WARN : tone === 'good' ? GOOD : TEXT;
  return (
    <div style={{ display: 'flex', gap: 10, fontSize: 'var(--ov-fs-meta)', lineHeight: 1.6 }}>
      <span style={{ color: TEXT_DIM, minWidth: 72, flexShrink: 0 }}>{label}</span>
      <span style={{ color, wordBreak: 'break-all' }}>{value}</span>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ background: ROW_BG, border: `1px solid ${BORDER}`, borderRadius: 9, padding: '9px 11px' }}>
      <div style={{ fontSize: 'var(--ov-fs-sub)', fontWeight: 700, color: ACCENT, marginBottom: 5 }}>{title}</div>
      {children}
    </div>
  );
}

const ACTION_BTN: React.CSSProperties = {
  flex: 1,
  minHeight: 38,
  borderRadius: 8,
  border: `1px solid ${BORDER}`,
  background: ROW_BG,
  color: TEXT,
  fontSize: 'var(--ov-fs-meta)',
  cursor: 'pointer',
};

export default function DiagnosisPage(props: DiagnosisPageProps) {
  const sup = props.supervision;
  const frames = typeof sup?.captureTotalFrames === 'number' ? sup.captureTotalFrames : null;
  const recv = sup?.capturePsRecv ?? null;
  const drop = sup?.capturePsDrop ?? null;
  const iface = sup?.captureIface || '';
  const channelDead = frames === 0;
  const gaps = props.gaps ?? [];
  const diff = (sup?.lastDiff || '').trim();
  const premises = props.premises ?? [];

  return (
    <div
      data-testid="overlay_diagnosis"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 2px', color: TEXT }}
    >
      <Block title="协议自检与前提状态">
        {premises.length > 0 && (
          <div
            data-testid="advisor_premises"
            style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}
          >
            {premises.map((p) => {
              const tone =
                p.status === 'ok'
                  ? { bg: 'rgba(76,201,112,0.16)', color: '#83ea9f' }
                  : p.status === 'degraded'
                    ? { bg: 'rgba(240,201,74,0.15)', color: '#f6d56f' }
                    : { bg: 'rgba(240,110,110,0.15)', color: '#f6a0a0' };
              return (
                <span
                  key={p.key}
                  title={p.detail || ''}
                  style={{
                    fontSize: 'var(--ov-fs-meta)',
                    padding: '2px 8px',
                    borderRadius: 6,
                    background: tone.bg,
                    color: tone.color,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {p.status === 'ok' ? '✓ ' : p.status === 'degraded' ? '△ ' : '? '}
                  {p.label}
                </span>
              );
            })}
          </div>
        )}
        {props.capabilityConclusion && (
          <Row label="模式能力" value={props.capabilityConclusion} tone="warn" />
        )}
        <Row label="协议回合" value={props.protocol?.roundNo == null ? '未下发' : `R${props.protocol.roundNo}`} />
        <Row
          label="真值来源"
          value={props.truthBadge || '本帧显示值无协议溯源（纯引擎/视觉）'}
          tone={props.truthBadge ? 'good' : 'warn'}
        />
        <Row
          label="数据缺口"
          value={gaps.length > 0 ? gaps.join(' · ') : '无（本帧所有字段都有证据）'}
          tone={gaps.length > 0 ? 'warn' : undefined}
        />
        <Row
          label="最近对账"
          value={diff ? diff : channelDead ? '通道未建立 ⇒ 无对账样本（不是「无差异」）' : '尚未产生对账样本'}
          tone={diff ? undefined : 'warn'}
        />
      </Block>

      {props.legalActionsNode && (
        <details
          data-testid="overlay_diag_legal_actions"
          style={{
            background: ROW_BG,
            border: `1px solid ${BORDER}`,
            borderRadius: 9,
            padding: '9px 11px',
          }}
        >
          <summary
            style={{
              cursor: 'pointer',
              fontSize: 'var(--ov-fs-sub)',
              fontWeight: 700,
              color: ACCENT,
              userSelect: 'none',
            }}
          >
            合法动作（开发对账 · 默认收起）
          </summary>
          <div style={{ marginTop: 8 }}>{props.legalActionsNode}</div>
        </details>
      )}

      <Block title="采集通道（协议帧）">
        <Row
          label="总帧"
          value={frames == null ? '未采集到（本帧无采集健康字段）' : String(frames)}
          tone={channelDead ? 'warn' : frames ? 'good' : undefined}
        />
        <Row label="ps_recv" value={recv == null ? '未知（驱动层未上报）' : String(recv)} tone={recv === 0 ? 'warn' : undefined} />
        <Row label="丢包" value={drop == null ? '未知' : String(drop)} />
        <Row label="网卡" value={iface || '未知（未绑定）'} />
        {channelDead ? (
          <div style={{ fontSize: 'var(--ov-fs-meta)', color: WARN, marginTop: 6, lineHeight: 1.55 }}>
            通道未建立：依次核对 ① Npcap 是否被安全软件拦截；② 采集网卡是否选对；③ 是否先开助手再进对局（修改后完全退出游戏重登）。
          </div>
        ) : null}
        {sup?.captureReason ? <Row label="原因码" value={sup.captureReason} /> : null}
      </Block>

      <Block title="人工修正与回传">
        <div style={{ display: 'flex', gap: 6, marginBottom: props.actions ? 8 : 0 }}>
          <button type="button" data-testid="overlay_diag_open_field" onClick={props.onOpenField} style={ACTION_BTN}>
            场面修正（HP/能量/天气）
          </button>
          <button type="button" data-testid="overlay_diag_open_turns" onClick={props.onOpenTurns} style={ACTION_BTN}>
            回合账本修正
          </button>
        </div>
        {props.actions ? (
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>{props.actions}</div>
        ) : null}
      </Block>
    </div>
  );
}
