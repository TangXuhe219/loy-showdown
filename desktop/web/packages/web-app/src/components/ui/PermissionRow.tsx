/**
 * 权限行（旧原生 preflight 形态：状态标签 + 「去开启」按钮）。
 *
 * 从 `about/RankHarvestDevSection` 抽出为共享组件（L2-011 禁复制粘贴）——
 * 首页悬浮助手卡与 About 开发者区两处复用同一形态。
 *
 * 实际实现效果：左 `label` + 状态徽标（已就绪/未就绪）；未就绪时右侧给修复按钮。
 * `ok: undefined` = 权限状态尚未查到（宿主未实现 `harvestPermissions`），按未就绪渲染
 * 但按钮仍可点（直接拉系统设置，不假装已就绪——L1-019）。
 *
 * ✅ 符合 L1-007/008（tokens）、L2-011（单一实现）、L1-019（未知不假装）
 */
import { Button } from '@loyshowdown/shared-ui';
import { colors, spacing } from '@loyshowdown/shared-ui';

export interface PermissionRowProps {
  label: string;
  ok: boolean | undefined;
  onFix: () => void;
  fixLabel: string;
  disabled?: boolean;
}

export function PermissionRow({ label, ok, onFix, fixLabel, disabled = false }: PermissionRowProps) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: spacing.sm,
        fontSize: 13,
      }}
    >
      <span style={{ color: colors.text }}>
        {label}
        <span style={{ marginLeft: 8, fontSize: 11, color: ok ? colors.success : colors.warning }}>
          {ok ? '已就绪' : '未就绪'}
        </span>
      </span>
      {!ok && (
        <Button variant="secondary" onClick={onFix} disabled={disabled}>
          {fixLabel}
        </Button>
      )}
    </div>
  );
}
