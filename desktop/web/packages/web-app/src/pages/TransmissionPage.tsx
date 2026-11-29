/**
 * 传动模拟页（对齐 Flutter TransmissionPage，2026-09-08 图标弹层重构 T5）
 *
 * - 精灵选择器：点击开选精灵弹层（共享组件 PetSelectionDialog：4 列立绘网格 + 300ms 防抖搜索 + 18 系属性多选筛选）；
 *   已选态显示立绘48 + 名(#编号) + 属性 TypeIcon 行 + 清除按钮
 * - 4 个技能槽位：图标槽（对标阵容编辑 2026-08-05 重构）：
 *   点击槽位开连续编辑技能浮层（选择不自动关闭）、已填槽 × 移除、
 *   拖动槽位排序——桌面鼠标与触摸同走共享拖拽原语 `useSortableDrag`（ADR-386）：
 *   跟手副本 + 源槽半透明 + 松手吸附；触摸端长按 300ms 才开始，保留页面滚动；
 *   有传动技能品牌色框线高亮 + 「传动X/无传动」标签
 * - 技能池 = 默认形态技能池（基础/技能石/血脉；对齐 Flutter defaultForm.skillPool）；
 *   未选精灵时仅「全部/传动」两个标签，传动标签恒查全技能表
 * - 传动值摘要行 + 「传动机制说明」对话框（对齐 _showPrincipleDialog）
 * - 位置变化表：选择 4 个技能后自动展示前 5 个自然回合（由**引擎单点**计算，ADR-335）
 * - 深链入参（2026-09-14 新增，供「传动」术语弹窗的跳转按钮使用）：
 *   ?form=<formId> 形态级定位（技能池取该形态的技能链接，不再固定 mainForm）；
 *   ?from=<来源路径> 来源页，用于右下角「返回{页面名}」浮窗按钮（页面名由 routeTitle 解析）
 * - 符合 L1-003（UI 仅渲染，计算逻辑在 Rust 引擎）/ L1-016（不再保留本地算法副本）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { colors, shadows, spacing, typography, HarmonyCard, Modal, Skeleton, TypeIcon, SkillIcon, getTypeColor, getTypeName, borderRadius } from '@loyshowdown/shared-ui';
import { loadSkillCatalog, skillIconUrl, type SkillEntry } from '../data/skillCatalog';
import { loadPetCatalog, petAvatarUrl, type PetFamily } from '../data/petCatalog';
import { battleTransmissionSimulate } from '../wasm/battleCore';
import { PetSelectionDialog } from '../components/petSelection/PetSelectionDialog';
import { TransmissionRoundsTable } from '../components/transmission/TransmissionRoundsTable';
import { useSortableDrag } from '../hooks/useSortableDrag';
import { useBattleWasmReady } from '../hooks/useBattleWasmReady';
// 「传动」术语跳转的来源页解析：?from=<来源路径> → 复用 App 的「路由 → 标题 i18n 键」静态表
// （2026-09-14 从 App.tsx 抽离，见 utils/routeTitle.ts）
import { resolveRouteTitleKey } from '../utils/routeTitle';

/** 技能池条目（skill + 学习途径；method：base/stone/bloodline/transmission） */
interface PoolEntry {
  skill: SkillEntry;
  method: string;
}

type SkillFilter = 'all' | 'base' | 'stone' | 'bloodline' | 'transmission';

/** 传动模拟：技能传动机制，查看位置变化 */
export default function TransmissionPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  /** 深链参数：?form=<formId>（形态级）+ ?from=<来源路径>（返回按钮） */
  const [searchParams] = useSearchParams();
  const [skills, setSkills] = useState<SkillEntry[] | null>(null);
  const [catalog, setCatalog] = useState<PetFamily[] | null>(null);
  /** 加载失败标记（对齐 Flutter petsAsync/skillsAsync.when 的 error 分支，分路提示） */
  const [skillsError, setSkillsError] = useState(false);
  const [petsError, setPetsError] = useState(false);
  /** 重试触发器（错误态重试按钮递增重载） */
  const [reloadTick, setReloadTick] = useState(0);
  const [petId, setPetId] = useState<number | null>(null);
  /** 已选形态 id（形态级粒度，2026-09-14 新增；null = 未定位到具体形态 → 回退家族 mainForm） */
  const [formId, setFormId] = useState<number | null>(null);
  /** 4 个技能槽（索引 0-3 对应 1-4 号位）*/
  const [slotIds, setSlotIds] = useState<(number | null)[]>([null, null, null, null]);
  /** 技能分类筛选（有池 5 标签 / 无池 2 标签，随精灵选择变化；切换/清除精灵时重置） */
  const [skillFilter, setSkillFilter] = useState<SkillFilter>('all');
  /** 精灵选择弹层 */
  const [petPickerOpen, setPetPickerOpen] = useState(false);
  /** 技能选择浮层（连续编辑：选择技能不自动关闭） */
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  /** 传动机制说明弹窗（对齐 Flutter AppBar help → _showPrincipleDialog） */
  const [principleOpen, setPrincipleOpen] = useState(false);
  /** 槽位容器（ADR-386：共享拖拽原语按固定槽位几何判落点） */
  const slotsRef = useRef<HTMLDivElement | null>(null);
  /** 固定槽位 id（位置不变，换位只改槽内技能） */
  const SLOT_KEYS = ['slot-0', 'slot-1', 'slot-2', 'slot-3'];
  /** 共享拖拽原语（桌面鼠标 / 触摸同源；触摸长按 300ms；松手才换位） */
  const { getItemBinding, overIndex, draggingId } = useSortableDrag({
    ids: SLOT_KEYS,
    containerRef: slotsRef,
    onReorder: (from, to) => moveSlot(from, to),
    canDrag: (i) => slotIds[i] != null,
    activationAxis: 'x',
    touchLongPressMs: 300,
    commit: 'drop',
  });

  useEffect(() => {
    let alive = true;
    setSkills(null);
    setCatalog(null);
    setSkillsError(false);
    setPetsError(false);
    // 分路加载（对齐 Flutter petsAsync/skillsAsync：技能失败/精灵失败各自提示）
    loadSkillCatalog()
      .then((s) => {
        if (alive) setSkills(s);
      })
      .catch(() => {
        if (alive) setSkillsError(true);
      });
    loadPetCatalog()
      .then((c) => {
        if (alive) setCatalog(c);
      })
      .catch(() => {
        if (alive) setPetsError(true);
      });
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  /** 深链应用标记：?form= 只在首次数据就绪时应用一次，避免用户手动清除精灵后被再次覆盖 */
  const deepLinkApplied = useRef(false);

  // 深链 ?form=<formId>：在精灵目录就绪后，反查所属家族并预选（形态级粒度，来自「传动」术语跳转）
  // 未命中（formId 缺失 / 非法 / 无对应形态）时不动作，页面按「未选精灵」起步
  useEffect(() => {
    if (deepLinkApplied.current || !catalog) return;
    deepLinkApplied.current = true;
    const raw = searchParams.get('form');
    if (!raw) return;
    const fid = Number(raw);
    if (!Number.isFinite(fid)) return;
    const family = catalog.find((c) => c.forms.some((f) => f.formId === fid)) ?? null;
    if (family) {
      setPetId(family.id);
      setFormId(fid);
    }
  }, [catalog, searchParams]);

  /** 来源页路径（?from=，含 query 以便返回时原样还原，如精灵详情页的 ?form=/tab） */
  const fromPath = searchParams.get('from');
  /** 返回按钮文案：「返回{来源页名}」，来源页名复用 App 的「路由 → 标题 i18n 键」静态表；无法解析时用通用文案 */
  const fromTitleKey = fromPath ? resolveRouteTitleKey(fromPath.split('?')[0]) : null;
  const backLabel = fromPath ? (fromTitleKey ? t('transmission_back_to', { page: t(fromTitleKey) }) : t('transmission_back')) : '';

  const selectedFamily = petId != null ? catalog?.find((c) => c.id === petId) ?? null : null;

  /** 当前形态：优先用 ?form= / 选精灵时定的形态，缺失则回退家族主形态（形态级技能池依据） */
  const selectedForm = selectedFamily ? selectedFamily.forms.find((f) => f.formId === formId) ?? selectedFamily.mainForm : null;

  /** 技能池：选中精灵 = 当前形态技能池（形态级粒度，2026-09-14 起用 selectedForm 而非固定 mainForm；
   * 对齐 Flutter defaultForm.skillPool，按 learnMethod 分类）；未选精灵 = 全部技能（传动值 > 0 标「传动」） */
  const pool = useMemo(() => {
    const list: PoolEntry[] = [];
    if (selectedForm) {
      const seen = new Set<number>();
      selectedForm.skills.forEach((link) => {
        if (seen.has(link.skillId)) return;
        seen.add(link.skillId);
        const skill = skills?.find((s) => s.id === link.skillId);
        if (skill) {
          list.push({
            skill,
            method: link.learnMethod === 'skill_stone' ? 'stone' : link.learnMethod === 'bloodline' ? 'bloodline' : 'base',
          });
        }
      });
    } else {
      skills?.forEach((s) => list.push({ skill: s, method: s.transmission > 0 ? 'transmission' : 'base' }));
    }
    return list;
  }, [skills, selectedForm]);

  /** 浮层内当前筛选下的技能列表：传动标签恒查全技能表（对齐 Flutter _getFilteredSkills 的「传动」分支） */
  const modalList = useMemo(() => {
    if (skillFilter === 'transmission') {
      return (skills ?? []).filter((s) => s.transmission > 0).map((s) => ({ skill: s, method: 'transmission' }));
    }
    return skillFilter === 'all' ? pool : pool.filter((p) => p.method === skillFilter);
  }, [pool, skillFilter, skills]);

  /** 浮层筛选标签：有池 5 个（全部/基础/技能石/血脉/传动）、无池 2 个（全部/传动）——对齐 Flutter _skillFilterLabels */
  const filterTabs = (selectedFamily ? (['all', 'base', 'stone', 'bloodline', 'transmission'] as const) : (['all', 'transmission'] as const)).map(
    (key) => ({ key, labelKey: `transmission_filter_${key}` as const }),
  );

  const slotSkills = slotIds.map((id) => (id != null ? skills?.find((s) => s.id === id) ?? null : null));

  /** 传动模拟结果（4 个技能全部选择后自动计算）
   *
   * ADR-335（2026-11-10）起改调引擎单点 `battle_transmission_simulate`：
   * 本地实现（原 data/transmissionEngine.ts）已删除——它硬编码 4 槽、无锁定槽/覆写，
   * 且边界口径与引擎分叉（全槽传动>0 时引擎整体轮换、本地判不动）。用户裁定以引擎为准。
   * `null` = 槽位未选满 **或** 引擎未就绪/缺导出，用下方 allSlotsSelected + wasmReady 区分提示。
   *
   * 2026-11-28 修：本页此前**从不**初始化 battle-core 通道（只同步读导出）⇒ 恒 null 被
   * 误报「构建缺少引擎导出」。改经 `useBattleWasmReady` 挂载即初始化 + 就绪后重算。 */
  const wasmReady = useBattleWasmReady();
  const allSlotsSelected = slotSkills.every((s) => s != null);
  const result = useMemo(() => {
    if (!allSlotsSelected || !wasmReady) return null;
    const names = slotSkills.map((s) => s!.name);
    const values = slotSkills.map((s) => s!.transmission);
    return battleTransmissionSimulate(values, names, 5);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slotIds, skills, allSlotsSelected, wasmReady]);

  /** 已选技能的传动摘要：任一有传动 → 品牌色提示，否则灰提示「位置不会变化」 */
  const slotHasTransmission = slotSkills.some((s) => s && s.transmission > 0);

  // 加载失败（对齐 Flutter error 分支文案：分技能/精灵两路提示 + 重试）
  if (skillsError || petsError) {
    return (
      <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.error, fontSize: 13 }}>
        <div data-testid="trans_load_error">{skillsError ? t('transmission_load_failed_skills') : t('transmission_load_failed_pets')}</div>
        <button
          type="button"
          data-testid="trans_retry"
          onClick={() => setReloadTick((v) => v + 1)}
          style={{
            marginTop: spacing.md,
            padding: '6px 20px',
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.text,
            cursor: 'pointer',
            fontSize: 13,
          }}
        >
          {t('retry')}
        </button>
      </div>
    );
  }
  // 加载中（对齐 Flutter loading 分支）
  if (skills === null || catalog === null) {
    return (
      <div style={{ padding: spacing.xl, display: 'flex', flexDirection: 'column', gap: spacing.md }}>
        <Skeleton width="30%" height={24} />
        <Skeleton height={90} />
        <Skeleton height={120} />
      </div>
    );
  }

  /** 选中精灵（切换/清除时清空技能槽与筛选——技能池可能不同，对齐 Flutter _showPetSelectionDialog/_clearPetSelection）
   *  形态级：弹层按家族选择 → 默认取该家族主形态（用户可在详情页用 ?form= 精确指定形态） */
  const applyPet = (family: PetFamily | null) => {
    setPetId(family ? family.id : null);
    setFormId(family ? family.mainForm.formId : null);
    setSlotIds([null, null, null, null]);
    setSkillFilter('all');
  };

  /** 浮层点技能（连续编辑模型，对齐 Flutter _selectSkill）：
   * 已选中 → 取消（空位保留）；未选中 → 填补第一个空位；槽满不动作。浮层保持打开 */
  const toggleSkill = (id: number) => {
    setSlotIds((prev) => {
      const idx = prev.indexOf(id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = null;
        return next;
      }
      const empty = prev.indexOf(null);
      if (empty < 0) return prev;
      const next = [...prev];
      next[empty] = id;
      return next;
    });
  };

  /** 清除指定槽位（空位保留） */
  const clearSlot = (index: number) => {
    setSlotIds((prev) => {
      const next = [...prev];
      next[index] = null;
      return next;
    });
  };

  /** 槽位拖拽排序（remove+insert 平移语义，对齐 Flutter onReorderItem） */
  const moveSlot = (from: number, to: number) => {
    setSlotIds((prev) => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };

  return (
    <div style={{ padding: spacing.xl }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md }}>
        <h1 data-testid="trans_title" style={{ ...typography.h2, color: colors.text, margin: 0 }}>
          {t('transmission_title')}
        </h1>
        {/* 传动机制说明入口（对齐 Flutter AppBar help_outline IconButton） */}
        <button
          type="button"
          data-testid="trans_principle_info"
          aria-label={t('transmission_principle_tooltip')}
          title={t('transmission_principle_tooltip')}
          onClick={() => setPrincipleOpen(true)}
          style={{
            width: 28,
            height: 28,
            flexShrink: 0,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: '50%',
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.textSecondary,
            cursor: 'pointer',
            fontSize: 14,
            fontWeight: 600,
            fontFamily: 'Georgia, serif',
            fontStyle: 'normal',
          }}
        >
          i
        </button>
      </div>

      {/* 精灵选择器卡（可选，过滤技能池）：点击开图标弹层；已选显示立绘 + 编号名 + 属性 + 清除 */}
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>{t('transmission_select_pet')}</div>
        <div
          data-testid="pet_selector"
          role="button"
          tabIndex={0}
          onClick={() => setPetPickerOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setPetPickerOpen(true);
            }
          }}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: 10,
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.border}`,
            background: selectedFamily ? colors.primarySoft : colors.surface,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
        >
          {selectedFamily ? (
            <>
              {(() => {
                const form = selectedFamily.mainForm;
                const url = petAvatarUrl(selectedFamily.name, form);
                return url ? (
                  <img src={url} alt={form.petName} width={48} height={48} style={{ width: 48, height: 48, borderRadius: borderRadius.md, objectFit: 'cover' }} />
                ) : (
                  <div
                    style={{
                      width: 48,
                      height: 48,
                      borderRadius: borderRadius.md,
                      background: getTypeColor(form.primaryType).background,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 20,
                      fontWeight: 700,
                      color: getTypeColor(form.primaryType).color,
                    }}
                  >
                    {form.petName.charAt(0)}
                  </div>
                );
              })()}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {selectedFamily.mainForm.petName} (#{selectedFamily.id})
                </div>
                <div style={{ display: 'flex', gap: 4, marginTop: 2 }}>
                  <TypeIcon type={selectedFamily.mainForm.primaryType} size={14} />
                  {selectedFamily.mainForm.secondaryType ? <TypeIcon type={selectedFamily.mainForm.secondaryType} size={14} /> : null}
                </div>
              </div>
              <button
                type="button"
                aria-label={t('search_clear')}
                onClick={(e) => {
                  e.stopPropagation();
                  applyPet(null);
                }}
                style={{
                  flexShrink: 0,
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  border: 'none',
                  background: colors.textTertiary, // @theme-fixed: 灰底白字圆形标记（中性底，固定白）
                  color: '#FFF',
                  fontSize: 12,
                  lineHeight: '22px',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                ×
              </button>
            </>
          ) : (
            <span style={{ fontSize: 13, color: colors.primary }}>{t('transmission_pick_pet_hint')}</span>
          )}
        </div>
      </HarmonyCard>

      {/* 技能槽位区（点击选择 / 拖动排序 / × 移除；有传动技能品牌色框线） */}
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>{t('transmission_slots_title')}</div>
        <div data-testid="skill_slots" ref={slotsRef} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {slotIds.map((id, i) => {
            const skill = id != null ? skills.find((s) => s.id === id) ?? null : null;
            const filled = !!skill;
            const hasTransmission = filled && skill!.transmission > 0;
            return (
              <div
                key={i}
                data-testid="skill_slot"
                {...getItemBinding(SLOT_KEYS[i])}
                role="button"
                tabIndex={0}
                aria-label={`${i + 1} ${t('transmission_slot')}${skill ? ` ${skill.name}` : ''}`}
                onClick={() => setSkillPickerOpen(true)}
                onKeyDown={(e) => {
                  getItemBinding(SLOT_KEYS[i]).onKeyDown(e);
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSkillPickerOpen(true);
                  }
                }}
                style={{
                  width: 92,
                  height: 96,
                  position: 'relative',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: filled ? 'stretch' : 'center',
                  gap: 2,
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                  borderRadius: borderRadius.md,
                  cursor: 'pointer',
                  userSelect: 'none',
                  // 触摸长按拖拽期间防系统默认行为（iOS 长按呼出图片菜单）
                  WebkitTouchCallout: 'none',
                  border: filled ? (hasTransmission ? `1.5px solid ${colors.primary}` : `1px solid ${colors.border}`) : `1px dashed ${colors.border}`,
                  background: hasTransmission ? colors.primarySoft : colors.surfaceSecondaryStrong,
                  // 源槽半透明由共享原语直接写 style；落点高亮读原语 overIndex
                  outline: overIndex === i && draggingId !== SLOT_KEYS[i] ? `2px solid ${colors.primary}` : 'none',
                }}
              >
                {filled && skill ? (
                  <>
                    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 4, minWidth: 0 }}>
                      <SkillIcon iconUrl={skillIconUrl(skill.name)} name={skill.name} size={48} showLabel={false} />
                    </div>
                    <div
                      title={skill.name}
                      style={{
                        width: '100%',
                        boxSizing: 'border-box',
                        padding: '2px 3px',
                        fontSize: 10,
                        fontWeight: 600,
                        color: colors.text,
                        textAlign: 'center',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {skill.name}
                    </div>
                    {/* 传动状态标签（始终显示统一高度：有传动「传动X」品牌色，无传动「无传动」灰） */}
                    <div
                      style={{
                        width: '100%',
                        padding: '2px 0',
                        fontSize: 10,
                        fontWeight: 700,
                        textAlign: 'center',
                        background: hasTransmission ? colors.primary : colors.border, // @theme-fixed: 传输态徽标底（primary/border 双态，文字固定白）
                        color: hasTransmission ? '#FFF' : colors.textSecondary,
                      }}
                    >
                      {hasTransmission ? `${t('transmission_label')}${skill.transmission}` : t('transmission_no_transmission')}
                    </div>
                    <button
                      type="button"
                      aria-label={`${t('search_clear')} ${skill.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        clearSlot(i);
                      }}
                      style={{
                        position: 'absolute',
                        top: 2,
                        right: 2,
                        width: 16,
                        height: 16,
                        borderRadius: '50%',
                        border: 'none',
                        background: 'rgba(0,0,0,0.45)', // @theme-fixed: 圆形图标底（固定半透明黑）
                        color: '#FFF',
                        fontSize: 10,
                        lineHeight: '16px',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      ×
                    </button>
                  </>
                ) : (
                  <>
                    <span style={{ fontSize: 24, lineHeight: 1, color: colors.textTertiary }}>+</span>
                    <span style={{ fontSize: 11, color: colors.textTertiary }}>
                      {i + 1}
                      {t('transmission_slot')}
                    </span>
                  </>
                )}
              </div>
            );
          })}
        </div>
        {/* 传动值摘要行（对齐 Flutter _buildTransmissionSummary） */}
        {slotSkills.some((s) => s) && (
          <div
            style={{
              marginTop: spacing.sm,
              padding: '6px 8px',
              borderRadius: borderRadius.r6,
              fontSize: 12,
              background: slotHasTransmission ? colors.primarySoft : colors.surfaceSecondaryStrong,
              color: slotHasTransmission ? colors.primary : colors.textTertiary,
            }}
          >
            {slotHasTransmission ? t('transmission_summary_with') : t('transmission_summary_without')}
          </div>
        )}
      </HarmonyCard>

      {/* 传动结果表（5 回合位置变化；ADR-408 起抽为共享组件 TransmissionRoundsTable，
          配队编辑技能 tab 消费同一组件——两处同源渲染，禁止复制表格实现） */}
      {result ? (
        <TransmissionRoundsTable result={result} />
      ) : allSlotsSelected ? (
        // 槽位已选满但拿不到引擎结果，两种情形分开提示（此前一律报「缺导出」= 误导）：
        // - 引擎未就绪（wasm 仍在加载）→ 「加载中」；
        // - 已就绪仍 null → 旧产物缺 `battle_transmission_simulate` 导出。
        // 两者都**不回落本地算法、不显示「无变化」**（L1-019：不静默近似）。
        <div
          data-testid={wasmReady ? 'trans_engine_unavailable' : 'trans_engine_loading'}
          style={{
            padding: spacing.lg,
            textAlign: 'center',
            color: wasmReady ? colors.warning : colors.textSecondary,
            fontSize: 13,
          }}
        >
          {wasmReady ? t('transmission_engine_unavailable') : t('transmission_engine_loading')}
        </div>
      ) : (
        <div data-testid="trans_hint" style={{ padding: spacing.lg, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          {t('transmission_hint')}        </div>
      )}

      {/* 精灵选择弹层（共享组件 PetSelectionDialog：4 列立绘网格 + 300ms 防抖搜索 + 18 系属性多选筛选） */}
      <PetSelectionDialog
        open={petPickerOpen}
        families={catalog}
        onPick={(f) => {
          applyPet(f);
          setPetPickerOpen(false);
        }}
        onClose={() => setPetPickerOpen(false)}
        titleKey="pet_build_edit_picker_title"
        searchPlaceholderKey="pet_picker_search_placeholder"
        emptyKey="transmission_no_pet_match"
        countKey="pet_build_edit_picker_count"
        clearTypesKey="pet_build_edit_picker_clear_types"
      />

      {/* 技能选择浮层（连续编辑：点技能切换选中、不自动关闭；对齐 _buildSkillSelectionPanel） */}
      {skillPickerOpen && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)' /* @theme-fixed: 弹层遮罩（固定不透明度） */, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200, padding: spacing.lg }}
          onClick={() => setSkillPickerOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: 560, maxHeight: '80vh', background: colors.surface, borderRadius: borderRadius.xl, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
          >
            {/* 筛选标签栏 + 关闭（对齐 Flutter _buildFilterBar；有池 5 标签 / 无池 2 标签） */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 12px', borderBottom: `1px solid ${colors.border}` }}>
              <div style={{ flex: 1, minWidth: 0, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {filterTabs.map((tab) => {
                  const active = skillFilter === tab.key;
                  return (
                    <span
                      key={tab.key}
                      role="button"
                      tabIndex={0}
                      onClick={() => setSkillFilter(tab.key)}
                      style={{
                        padding: '4px 12px',
                        borderRadius: borderRadius.round,
                        fontSize: 12,
                        cursor: 'pointer',
                        userSelect: 'none',
                        background: active ? colors.primarySoft : colors.surface,
                        color: active ? colors.primary : colors.textSecondary,
                        border: `1px solid ${active ? colors.primary : colors.border}`,
                        fontWeight: active ? 600 : 400,
                      }}
                    >
                      {t(tab.labelKey)}
                    </span>
                  );
                })}
              </div>
              <button
                type="button"
                aria-label={t('search_clear')}
                onClick={() => setSkillPickerOpen(false)}
                style={{
                  flexShrink: 0,
                  width: 28,
                  height: 28,
                  borderRadius: '50%',
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.textSecondary,
                  fontSize: 14,
                  lineHeight: '26px',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                ×
              </button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: spacing.md, display: 'flex', flexWrap: 'wrap', gap: 6, alignContent: 'flex-start' }}>
              {modalList.length === 0 ? (
                <div style={{ fontSize: 12, color: colors.textTertiary, padding: '8px 0' }}>{t('transmission_no_skills')}</div>
              ) : (
                modalList.map(({ skill }) => {
                  const selected = slotIds.includes(skill.id);
                  return (
                    <span
                      key={skill.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => toggleSkill(skill.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          toggleSkill(skill.id);
                        }
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '6px 8px',
                        borderRadius: borderRadius.md,
                        cursor: 'pointer',
                        userSelect: 'none',
                        border: selected ? `2px solid ${colors.primary}` : `1px solid ${colors.border}`,
                        background: selected ? colors.primarySoft : colors.surface,
                      }}
                    >
                      <SkillIcon iconUrl={skillIconUrl(skill.name)} name={skill.name} size={36} showLabel={false} />
                      <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: colors.text, maxWidth: 140, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {skill.name}
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <TypeIcon type={skill.type} size={12} />
                          <span style={{ fontSize: 10, color: colors.textTertiary }}>{getTypeName(t, skill.type)}</span>
                          {skill.transmission > 0 && (
                            <span style={{ fontSize: 10, fontWeight: 700, color: colors.onPrimary, background: colors.primary, borderRadius: borderRadius.sm, padding: '1px 3px' }}>
                              {t('transmission_label')}
                              {skill.transmission}
                            </span>
                          )}
                        </span>
                      </span>
                    </span>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* 传动机制说明弹窗（对齐 Flutter _showPrincipleDialog：核心规则 6 条 + 示例 + 来源） */}
      <Modal
        open={principleOpen}
        onClose={() => setPrincipleOpen(false)}
        title={t('transmission_principle_title')}
        maxWidth={520}
        footer={
          <button
            type="button"
            onClick={() => setPrincipleOpen(false)}
            style={{
              padding: '8px 20px',
              borderRadius: borderRadius.md,
              border: 'none',
              background: colors.primary,
              color: colors.onPrimary,
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            {t('about_got_it')}
          </button>
        }
      >
        <div style={{ fontSize: 13, color: colors.text, lineHeight: 1.9 }}>
          <div style={{ fontWeight: 600 }}>{t('transmission_principle_rules_title')}</div>
          <div style={{ whiteSpace: 'pre-line' }}>{t('transmission_principle_rules')}</div>
          <div style={{ marginTop: 12, fontWeight: 600 }}>{t('transmission_principle_example_title')}</div>
          <div style={{ whiteSpace: 'pre-line' }}>{t('transmission_principle_example')}</div>
          <div style={{ marginTop: 12, fontWeight: 600 }}>{t('transmission_principle_sources_title')}</div>
          <div style={{ whiteSpace: 'pre-line' }}>{t('transmission_principle_sources')}</div>
        </div>
      </Modal>

      {/* 来源页返回浮窗按钮（2026-09-14 新增，用户第四轮拍板：「返回{页面名}」）
          - 仅在带 ?from= 进入时显示（阵容编辑 / 精灵配置 / 精灵详情 / 技能详情等来源）
          - data-floating-anchor：让全局 BackToTopFab 探测并垂直堆叠避让（避免浮球与按钮重叠）
          - 返回目标 = ?from= 原样路径（含 query）；编辑页内容由各自的草稿机制还原
          - state.restoreDraft：显式告知来源页「这是从传动模拟页回跳」，编辑页据此优先读未保存草稿还原编辑态
            （程序化 navigate 不触发 popstate，useNavigationGuard 拦不到，故必须显式透传该标记） */}
      {fromPath && (
        <button
          type="button"
          data-testid="trans_back_fab"
          data-floating-anchor
          aria-label={backLabel}
          title={backLabel}
          onClick={() => navigate(fromPath, { state: { restoreDraft: true } })}
          style={{
            position: 'fixed',
            right: 24,
            // 抬到移动端底部导航（84px）之上：固定定位相对视口，不随 <main> 被顶起
            bottom: 'calc(24px + var(--loy-bottom-inset, 0px))',
            zIndex: 190,
            height: 56,
            borderRadius: borderRadius.card,
            border: 'none',
            background: colors.primary,
            color: colors.onPrimary,
            display: 'flex',
            alignItems: 'center',
            gap: spacing.sm,
            padding: `0 ${spacing.lg}px`,
            cursor: 'pointer',
            boxShadow: shadows.md,
            fontSize: 14,
            fontWeight: 600,
            maxWidth: 240,
          }}
        >
          <ArrowLeft size={20} style={{ flexShrink: 0 }} />
          <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{backLabel}</span>
        </button>
      )}
    </div>
  );
}

/* 精灵选择弹层：已抽为共享组件 components/petSelection/PetSelectionDialog.tsx（L2-011 组件复用） */
