// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * 谁先手弹窗（W32/6A-3，对照参考端 lib/widgets/overlay/who_first_panel.dart）。
 *
 * 纯展示 + 回传：仅消费 payload（{myMayDie,enemyMayDie} 击杀预判）并回传用户选择。
 * 回传形状与主引擎回合执行契约一致（对齐参考端 _selected）：
 * {'myWentFirst':bool, 'myDead':bool, 'enemyDead':bool, 'myHp':0, 'enemyHp':0}
 */
import { useTranslation } from 'react-i18next';

/** 浮窗固定暗色（与 LineupPanel 同一浮窗暗色体系） */
const C = {
  panel: '#1E2A3A',
  panelBorder: '#3A4A63',
  text: '#FFFFFF',
  textDim: 'rgba(255,255,255,0.55)',
  my: '#2F7FE0',
  enemy: '#E08A3C',
  danger: '#E05555',
} as const;

/** 谁先手载荷（击杀预判，宽松解析） */
export interface WhoFirstPayload {
  myMayDie?: boolean;
  enemyMayDie?: boolean;
}

export default function WhoFirstPanel({
  payload,
  onSelected,
  onClosed,
}: {
  payload: WhoFirstPayload;
  onSelected: (json: string) => void;
  onClosed: () => void;
}) {
  const { t } = useTranslation();
  const myMayDie = payload.myMayDie === true;
  const enemyMayDie = payload.enemyMayDie === true;

  const selected = (myWentFirst: boolean): string =>
    JSON.stringify({
      myWentFirst,
      myDead: myMayDie,
      enemyDead: enemyMayDie,
      myHp: 0,
      enemyHp: 0,
    });

  return (
    <div
      data-testid="overlay_who_first"
      style={{
        margin: 16,
        padding: 16,
        background: C.panel,
        borderRadius: 14,
        border: `1px solid ${C.panelBorder}`,
        color: C.text,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      <div style={{ fontSize: 16, fontWeight: 700 }}>{t('win_overlay_who_first_title')}</div>
      {(myMayDie || enemyMayDie) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {myMayDie && <Chip label={t('win_overlay_who_first_my_die')} />}
          {enemyMayDie && <Chip label={t('win_overlay_who_first_enemy_die')} />}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
        <button
          data-testid="overlay_who_first_my"
          onClick={() => onSelected(selected(true))}
          style={{ ...btnStyle, background: C.my }}
        >
          {t('win_overlay_who_first_my')}
        </button>
        <button
          data-testid="overlay_who_first_enemy"
          onClick={() => onSelected(selected(false))}
          style={{ ...btnStyle, background: C.enemy }}
        >
          {t('win_overlay_who_first_enemy')}
        </button>
      </div>
      <button
        onClick={onClosed}
        style={{ ...btnStyle, background: 'transparent', color: C.textDim, fontWeight: 400 }}
      >
        {t('win_overlay_close')}
      </button>
    </div>
  );
}

/** 击杀预判角标（对齐参考端 _chip：危险红边胶囊） */
function Chip({ label }: { label: string }) {
  return (
    <span
      style={{
        padding: '4px 10px',
        borderRadius: 8,
        background: 'rgba(224,85,85,0.2)',
        border: `1px solid ${C.danger}`,
        color: C.danger,
        fontSize: 12,
      }}
    >
      {label}
    </span>
  );
}

const btnStyle: React.CSSProperties = {
  flex: 1,
  padding: '8px 0',
  borderRadius: 8,
  border: 'none',
  color: '#FFFFFF',
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
};
