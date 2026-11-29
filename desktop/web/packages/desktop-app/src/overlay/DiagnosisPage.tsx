// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * 诊断页（ADR-316 D1/D6）—— 旧「验证面」的分流落点。
 *
 * 用户 2026-11-08 拍板：A 面板大量内容是开发期对账（血能、回合全量行为流游戏内已可见），
 * B 三页本体**不得**出现对账内容。但对账/修正能力不能删，于是收敛成**一个诊断入口**：
 *
 * | 块 | 内容 | 数据源 |
 * |---|---|---|
 * | 采集通道 | 总帧 / ps_recv / 丢包 / 网卡（帧数为 0 时给动作序列，不是「一切正常」） | `supervision.capture*`（Rust 采集健康） |
 * | 协议自检 | 数据缺口码（人话）+ 真值来源 + 最近一次对账差异 | `protocol.panelGaps` / `truthUsed` / `supervision.lastDiff` |
 * | 人工修正 | 回合动态账本 / 场面（HP·能量·天气）修正 —— 两者都是**既有实现**，此处只做入口 | 转到既有 section 渲染 |
 * | 回传 | 本局账本上传 / 问题反馈（既有按钮，由调用方注入） | 主窗事件回路 |
 *
 * 纪律（L1-019）：通道死 + 无差异**不得**显示成「对账无差异」这类平凡真；无数据一律
 * 明说「未采集到」，不补 0、不猜。
 *
 * ✅ 符合 L1-003（纯渲染）、L1-016（数据与按钮均复用既有单点）、L1-019（未知显式）。
 */
import type { ReactNode } from 'react';

// 浮窗壳层调色板（OverlayRoot `C` 同值；本文件独立成形，勿另造色）
const ROW_BG = 'rgba(255,255,255,0.04)';
const BORDER = 'rgba(255,255,255,0.12)';
const TEXT = '#E6EDF3';
const TEXT_DIM = '#9AA7B4';
const ACCENT = '#4A90D9';
const WARN = '#F0C94A';
const GOOD = '#3FB950';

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
  /** 已本地化的缺口文案（面板顶部同源，最多 3 条）。 */
  gaps: string[];
  /** 真值来源徽标文案（null = 纯视觉/无溯源）。 */
  truthBadge: string | null;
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
    <div style={{ display: 'flex', gap: 8, fontSize: 11, lineHeight: 1.7 }}>
      <span style={{ color: TEXT_DIM, minWidth: 64 }}>{label}</span>
      <span style={{ color, wordBreak: 'break-all' }}>{value}</span>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ background: ROW_BG, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '8px 10px' }}>
      <div style={{ fontSize: 11, color: ACCENT, marginBottom: 4 }}>{title}</div>
      {children}
    </div>
  );
}

const ACTION_BTN: React.CSSProperties = {
  flex: 1,
  minHeight: 40,
  borderRadius: 8,
  border: `1px solid ${BORDER}`,
  background: ROW_BG,
  color: TEXT,
  fontSize: 11,
  cursor: 'pointer',
};

export default function DiagnosisPage(props: DiagnosisPageProps) {
  const sup = props.supervision;
  const frames = typeof sup?.captureTotalFrames === 'number' ? sup.captureTotalFrames : null;
  const recv = sup?.capturePsRecv ?? null;
  const drop = sup?.capturePsDrop ?? null;
  const iface = sup?.captureIface || '';
  // 通道判据：总帧 = 0 ⇒ 从未采到任何帧（通道未建立），此时「无差异」是平凡真，禁止显示成干净。
  const channelDead = frames === 0;
  const gaps = props.gaps ?? [];
  const diff = (sup?.lastDiff || '').trim();

  return (
    <div
      data-testid="overlay_diagnosis"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 2px 4px', color: TEXT }}
    >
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
          <div style={{ fontSize: 11, color: WARN, marginTop: 6, lineHeight: 1.6 }}>
            通道未建立：本局一帧都没采到。依次核对
            ① Npcap 是否安装/被安全软件拦；② 采集网卡是否选对（无线/虚拟网卡常错）；
            ③ 是否先开助手再进对局。修完后**完全退出游戏重新登录**再试。
          </div>
        ) : null}
        {sup?.captureReason ? <Row label="原因码" value={sup.captureReason} /> : null}
      </Block>

      <Block title="协议自检">
        <Row label="协议回合" value={props.protocol?.roundNo == null ? '未下发' : `R${props.protocol.roundNo}`} />
        <Row label="真值来源" value={props.truthBadge || '本帧显示值无协议溯源（纯引擎/视觉）'} tone={props.truthBadge ? 'good' : 'warn'} />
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

      <Block title="人工修正（四类入口）">
        <div style={{ fontSize: 11, color: TEXT_DIM, lineHeight: 1.6, marginBottom: 6 }}>
          修正只在「数据与游戏画面不符」时用。修正后以本机为准，直到协议给出新的真值。
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" data-testid="overlay_diag_open_field" onClick={props.onOpenField} style={ACTION_BTN}>
            场面（HP / 能量 / 天气）
          </button>
          <button type="button" data-testid="overlay_diag_open_turns" onClick={props.onOpenTurns} style={ACTION_BTN}>
            回合账本（行修正）
          </button>
        </div>
        <div style={{ fontSize: 10, color: TEXT_DIM, marginTop: 6, lineHeight: 1.5 }}>
          「谁先手」人工锚定不在此列：引擎当前不消费该输入，做了就是假开关（ADR-316 D6）。
        </div>
      </Block>

      {props.actions ? (
        <Block title="回传与反馈">
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>{props.actions}</div>
        </Block>
      ) : null}

      <div style={{ fontSize: 10, color: TEXT_DIM, lineHeight: 1.5 }}>
        诊断页是唯一对账面：三页（推断 / 速度线 / 军师）本体不承载血能墙、回合全量行为流与协议自检。
      </div>
    </div>
  );
}
