/**
 * 全局技能搜索弹窗（ADR-057 · 阵容码缺失技能手动补选用）。
 *
 * 与编辑器 SkillPoolSheet（当前形态可学池）的差异：本弹窗覆盖**全量技能目录**——
 * 阵容码缺失技能的语义正是「本地映射缺行/错行」，限定形态池会漏掉正确目标。
 * 选中回调只负责交付 SkillEntry，槽位写入与更正上报由调用方（TeamEditPage）承担。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L2-018（视觉变量取令牌/既有共享组件）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, SkillIcon, getTypeColor, getTypeName, borderRadius } from '@loyshowdown/shared-ui';
import { skillIconUrl, type SkillEntry } from '../../data/skillCatalog';
import { filterItems } from '../../core/search/searchCore';

interface SkillSearchDialogProps {
  open: boolean;
  /** 全量技能目录（调用方经 loadSkillCatalog 预载） */
  skills: SkillEntry[];
  /** 已选中的本地技能 id（列表内禁重复选） */
  selectedIds: number[];
  onPick: (skill: SkillEntry) => void;
  onClose: () => void;
}

export function SkillSearchDialog({ open, skills, selectedIds, onPick, onClose }: SkillSearchDialogProps) {
  const [query, setQuery] = useState('');
  const { t } = useTranslation();

  // 本组件常驻挂载（Modal 关闭仅 return null 不卸载）→ query 会跨打开残留：
  // 同一精灵连续补选多个缺失技能时，第二个弹窗会带着上一个技能的搜索词打开。
  // 每次打开时重置为空查询（2026-11-21 用户报告）。
  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  const filtered = useMemo(() => {
    // 统一搜索核心（ADR-121）：字段=技能名/游戏 ID，口径与全应用一致（归一化 + 拼音 + 多词；空查询返回全量）
    return filterItems(skills, query, (s) => [s.name, String(s.gameSkillId)]).slice(0, 80);
  }, [skills, query]);

  return (
    <Modal open={open} onClose={onClose} title="选择技能" maxWidth={440}>
      <input
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="搜索技能名 / 游戏 ID"
        style={{
          width: '100%', boxSizing: 'border-box', padding: '8px 12px', marginBottom: 12,
          borderRadius: borderRadius.lg, border: '1px solid var(--loy-border, #D8DEE6)',
          background: 'transparent', color: 'inherit', fontSize: 14, outline: 'none',
        }}
      />
      <div style={{ maxHeight: 340, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {filtered.length === 0 && (
          <div style={{ fontSize: 13, opacity: 0.65, textAlign: 'center', padding: '20px 0' }}>没有匹配的技能</div>
        )}
        {filtered.map((s) => {
          const picked = selectedIds.includes(s.id);
          return (
            <button
              key={s.id}
              disabled={picked}
              onClick={() => onPick(s)}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left',
                padding: '8px 10px', borderRadius: borderRadius.lg, border: '1px solid var(--loy-border, #D8DEE6)',
                background: 'transparent', color: 'inherit', cursor: picked ? 'default' : 'pointer',
                opacity: picked ? 0.5 : 1,
              }}
            >
              <SkillIcon iconUrl={skillIconUrl(s.name)} name={s.name} size={36} showLabel={false} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 14, fontWeight: 600 }}>{s.name}</span>
                  <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: borderRadius.round, background: getTypeColor(s.type).color, color: '#fff' }}> 
                    {getTypeName(t, s.type)}
                  </span>
                  {s.usage === 'passive' && (
                    <span style={{ fontSize: 11, opacity: 0.7 }}>被动</span>
                  )}
                </span>
                {s.costBase > 0 && (
                  <span style={{ display: 'block', fontSize: 11, opacity: 0.7, marginTop: 2 }}>能耗 {s.costBase}</span>
                )}
              </span>
              {picked && <span style={{ fontSize: 12, opacity: 0.7 }}>已选</span>}
            </button>
          );
        })}
      </div>
    </Modal>
  );
}
