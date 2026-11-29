/**
 * SectionTitle — 统一的分区标题（对齐 Flutter lib/widgets/section_title.dart）。
 *
 * 规格（HarmonyOS Design）：
 * - 13px / w600 / letterSpacing -0.13（Apple caption 标准）
 * - 二级文本色（黑 60%），非品牌色（消除各页面标题样式不一致）
 * - padding：24/8/4（LTRB lg/sm/lg/4）
 *
 * ✅ 符合 L1-007/008（样式取自 tokens）、L2-011（统一分节标题）
 */
import { colors } from '../theme/tokens';

export interface SectionTitleProps {
  /** 分区标题文字 */
  title: string;
}

/** 统一的分区标题 */
export function SectionTitle({ title }: SectionTitleProps): React.ReactElement {
  return (
    <div
      style={{
        padding: '8px 24px 4px',
        fontSize: 13,
        fontWeight: 600,
        letterSpacing: -0.13,
        color: colors.textSecondary,
        lineHeight: 1.4,
      }}
    >
      {title}
    </div>
  );
}
