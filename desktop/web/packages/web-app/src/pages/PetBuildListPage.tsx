/**
 * 精灵配置列表页（对齐 Flutter PetBuildListPage）
 * - 顶部：搜索框（精灵名/形态名/类型/性格/血脉/描述）+ 属性筛选（18 系多选 OR）+ 配置计数 + 新建按钮（弹选精灵）
 * - 卡片（整卡可点 → 编辑页）：真实头像（高清/标准头像→立绘缩略图→首字）+ 精灵名·形态名
 *   + 标签（性格/血脉/IV 加点/技能数/已分享）+ 技能名行 + 配置描述
 * - 另有详情入口（Web 新增）；删除
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据来自 petBuildStore 数据层）
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { colors, spacing, typography, HarmonyCard, SearchFilterBar, ConfirmModal, getTypeColor, getTypeName, allElementTypes, TypeIcon, ResponsiveCardGrid, borderRadius } from '@loyshowdown/shared-ui';
import { loadBuilds, deleteBuild, type PetBuild } from '../data/petBuildStore';
import { loadPetCatalog, petHeadUrl, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import { filterItemsWithAlias } from '../core/search/searchCore';
import { aliasesForPet, subscribePetAliases } from '../data/petAliasStore';
import { readLastSyncAt, syncPetBuildsNow } from '../core/petBuildSync';
import { useAuthStore } from '../stores/authStore';
import { PetSpriteImage } from '../components/PetSpriteImage';
import { PetSelectionDialog } from '../components/petSelection/PetSelectionDialog';
import { PageFabStack } from '../components/PageFabStack';
import { Plus } from 'lucide-react';
import { formatDateTime } from '../utils/datetime';

/** 快照 ivs 键 → 属性名 i18n 键（与详情页/编辑页六维键一致） */
const IV_STAT_LABEL_KEYS: Record<string, string> = {
  hp: 'pet_build_edit_stat_hp',
  attack: 'pet_build_edit_stat_attack',
  magicAttack: 'pet_build_edit_stat_magic_attack',
  defense: 'pet_build_edit_stat_defense',
  magicDefense: 'pet_build_edit_stat_magic_defense',
  speed: 'pet_build_edit_stat_speed',
};

/** 血脉标签（type:xxx → xx系血脉；leader → 首领血脉）
 *  属性名经 getTypeName 取中文（单一真相源），禁止直传英文枚举 code（会产出「light系血脉」中英混合） */
function bloodlineLabel(t: TFunction, bloodline: string | null | undefined): string | null {
  if (!bloodline) return null;
  if (bloodline === 'leader') return t('pet_build_list_bloodline_leader');
  if (bloodline.startsWith('type:')) return t('pet_build_list_bloodline_type', { type: getTypeName(t, bloodline.slice(5)) });
  return null;
}

/** 确认弹窗请求（ConfirmModal 统一形态，替代 window.confirm，对齐 AS 批 ArticleDetailPage 先例） */
interface ConfirmRequest {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void;
}

/** 卡片真实头像（高清/标准头像 → 立绘缩略图 → 首字占位；对齐 Flutter PetAvatarSlot 三级回退） */
function BuildAvatar({ familyName, form, petName, typeInfo }: { familyName: string | null; form: PetFormEntry | null; petName: string; typeInfo: { background: string; color: string } }) {
  const headUrl = familyName && form ? petHeadUrl(familyName, form) : null;
  return (
    <span style={{ width: 44, height: 44, borderRadius: borderRadius.r10, background: typeInfo.background, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: typeInfo.color, fontSize: 16, fontWeight: 700, flexShrink: 0, overflow: 'hidden' }} title={petName}>
      {familyName && form ? (
        headUrl ? (
          <img src={headUrl} alt={form.petName} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        ) : (
          <PetSpriteImage familyName={familyName} form={form} preferThumb fallbackBg={typeInfo.background} fallbackFg={typeInfo.color} />
        )
      ) : (
        petName.charAt(0)
      )}
    </span>
  );
}

/** 同步时间格式化（统一 `YYYY年MM月DD日 HH:mm`） */
function fmtSyncTime(iso: string): string {
  return formatDateTime(iso);
}

/* 选精灵弹层：已抽为共享组件 components/petSelection/PetSelectionDialog.tsx（L2-011 组件复用） */

/** 精灵配置列表页 */
export default function PetBuildListPage() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const account = useAuthStore((s) => s.account);
  const [builds, setBuilds] = useState<PetBuild[]>(() => loadBuilds());
  const [catalog, setCatalog] = useState<PetFamily[]>([]);
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<Set<string>>(new Set());
  // ADR-129 扩展批：别名索引变更订阅（本人指认即时生效 / 他人晋升 / 启动拉取）→ 失效重算
  const [aliasRevision, setAliasRevision] = useState(0);
  useEffect(() => subscribePetAliases(() => setAliasRevision((n) => n + 1)), []);
  const [pickerOpen, setPickerOpen] = useState(false);
  // 云同步状态（ADR-186 v1.1：自动同步，只呈现「最近同步」，无操作按钮）
  const [syncBusy, setSyncBusy] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(() => readLastSyncAt());
  // 统一确认弹窗请求（ConfirmModal 形态，替代 window.confirm）
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);

  // 加载图鉴（新建选精灵+ 卡片形态名展示+ 技能名解析
  useEffect(() => {
    loadPetCatalog().then(setCatalog).catch(() => {});
    loadSkillCatalog().then(setSkills).catch(() => setSkills([]));
  }, []);

  /**
   * ADR-186 v1.1：进页面自动同步（拉取 → 按最新修改合并 → 上传），完成后静默刷新。
   * 用户口径：同步是后台行为，页面只呈现「最近同步」时间，没有任何按钮。
   */
  useEffect(() => {
    if (!account) return;
    let alive = true;
    setSyncBusy(true);
    void syncPetBuildsNow()
      .catch(() => undefined)
      .finally(() => {
        if (!alive) return;
        setBuilds(loadBuilds());
        setLastSyncAt(readLastSyncAt());
        setSyncBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [account]);

  const filtered = useMemo(() => {
    const list = builds.filter((b) => {
      // 属性筛选（18 系多选 OR）：形态主/副属性任一命中即通过（对齐 Flutter _applyFilter）
      if (typeFilter.size === 0) return true;
      const family = catalog.find((c) => c.id === b.petId);
      const form = family ? family.forms[b.formId ?? 0] ?? family.mainForm : null;
      const formTypes = form ? [form.primaryType, form.secondaryType].filter((tp): tp is string => !!tp) : [b.type];
      return formTypes.some((tp) => typeFilter.has(tp));
    });
    // 统一搜索核心（ADR-121）：字段=精灵名/形态名/类型（中文名+枚举）/性格/血脉标签/配置描述，
    // 口径与全应用一致（对齐 Flutter 关键词搜索；空查询返回原列表）。
    // ADR-129 扩展批（2026-10-17）别名兜底：主字段零命中且查询 ≥2 字时用该配置精灵的社区俗称重跑
    // （两轮制——搜「小萝」能找到带了厉毒修萝的配置）。
    return filterItemsWithAlias(
      list,
      query,
      (b) => {
        const family = catalog.find((c) => c.id === b.petId);
        const form = family ? family.forms[b.formId ?? 0] ?? family.mainForm : null;
        return [
          b.petName,
          form?.formName ?? '',
          getTypeName(t, b.type),
          b.type,
          b.nature ?? '',
          bloodlineLabel(t, b.bloodline) ?? '',
          b.description,
        ];
      },
      (b) => {
        const family = catalog.find((c) => c.id === b.petId);
        return family
          ? aliasesForPet({
              pokedexNo: family.mainForm.pokedexNo,
              petName: family.mainForm.petName,
              name: family.name,
            })
          : [];
      },
    );
  }, [builds, query, typeFilter, catalog, t, aliasRevision]);

  /** 技能名解析（卡片技能名行） */
  const skillMap = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);

  /** 是否有筛选（搜索词或属性多选；命中时计数行展示总数对比 + 右侧清除筛选，对齐 Flutter hasFilter） */
  const hasFilter = query.trim() !== '' || typeFilter.size > 0;
  const clearFilter = () => {
    setQuery('');
    setTypeFilter(new Set());
  };

  /** 家族 + 形态名（卡片展示；家族缺失时回退精灵名） */
  const formNameOf = (b: PetBuild): string => {
    const family = catalog.find((c) => c.id === b.petId);
    if (!family) return '';
    const form = family.forms[b.formId ?? 0] ?? family.mainForm;
    return form.formName ?? '';
  };

  /** 家族 + 形态（卡片头像用） */
  const formOf = (b: PetBuild): { familyName: string | null; form: PetFormEntry | null } => {
    const family = catalog.find((c) => c.id === b.petId);
    if (!family) return { familyName: null, form: null };
    return { familyName: family.name, form: family.forms[b.formId ?? 0] ?? family.mainForm };
  };

  /** 删除配置（ConfirmModal 二次确认带精灵名，对齐 Flutter confirmDelete「确定删除"x"的配置吗？」） */
  const handleDelete = (b: PetBuild) => {
    setConfirmReq({
      title: t('pet_build_list_delete_title'),
      message: t('pet_build_list_delete_confirm', { name: b.petName }),
      confirmText: t('common_delete'),
      onConfirm: () => {
        setBuilds((prev) => deleteBuild(prev, b.id));
      },
    });
  };

  /** 新建配置：选精灵后跳转编辑页 ?petId=（编辑页按 petId 新建，避免残留空配置） */
  const handleCreate = (f: PetFamily) => {
    setPickerOpen(false);
    navigate(`/builds/edit?petId=${f.id}`);
  };

  return (
    <div style={{ padding: spacing.xl }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.md, marginBottom: spacing.md, flexWrap: 'wrap' }}>
        <h1 data-testid="builds_title" style={{ ...typography.h2, color: colors.text }}>
          {t('pet_build_list_title')}
        </h1>
        <span data-testid="builds_count" style={{ ...typography.bodySmall, color: colors.textSecondary }}>
          {/* 有筛选时展示「共 X 个配置（共 Y 个）」对比（对齐 pet_build_list_page.dart 计数行） */}
          {hasFilter
            ? t('pet_build_list_count_filtered', { count: filtered.length, total: builds.length })
            : t('pet_build_list_count', { count: filtered.length })}
        </span>
        <span style={{ flex: 1 }} />
        {hasFilter && (
          <button
            data-testid="builds_clear_filter"
            onClick={clearFilter}
            style={{
              padding: '4px 12px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: 'transparent',
              color: colors.primary,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('pet_build_list_clear_filter')}
          </button>
        )}
      </div>

      {/* 自动同步状态栏（登录后显示；ADR-186 v1.1：只读，无按钮） */}
      {account && (
        <div data-testid="builds_sync_bar" style={{ display: 'flex', alignItems: 'center', gap: spacing.md, marginBottom: spacing.md, flexWrap: 'wrap', padding: '10px 14px', borderRadius: borderRadius.lg, background: colors.surfaceSecondary, border: `1px solid ${colors.border}` }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>{t('pet_build_list_sync_title')}</span>
          <span style={{ fontSize: 12, color: colors.textSecondary }} data-testid="builds_last_sync">
            {syncBusy
              ? t('pet_build_sync_in_progress', { defaultValue: '同步中…' })
              : lastSyncAt
                ? t('pet_build_list_last_sync', { time: fmtSyncTime(lastSyncAt) })
                : t('pet_build_list_never_synced')}
          </span>
        </div>
      )}

      {/* 顶部工具行：搜索 + 属性筛选（新建已移至右下角浮球，2026-11-22 定稿形态） */}
      <div style={{ display: 'flex', gap: spacing.md, marginBottom: spacing.md, flexWrap: 'wrap', alignItems: 'center' }}>
        <div data-testid="builds_search" style={{ flex: '1 1 220px', minWidth: 0 }}>
          <SearchFilterBar
            value={query}
            placeholder={t('build_search_hint')}
            clearLabel={t('search_clear')}
            onChange={setQuery}
            onSubmit={setQuery}
          />
        </div>
      </div>

      {/* 属性筛选（18 系属性 chips，多选 OR；全部属性 = 清空筛选；对齐 Flutter 属性筛选） */}
      <div data-testid="builds_type_filter" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: spacing.md }}>
        <span
          role="button"
          tabIndex={0}
          onClick={() => setTypeFilter(new Set())}
          style={{
            padding: '6px 12px',
            borderRadius: borderRadius.round,
            fontSize: 12,
            cursor: 'pointer',
            userSelect: 'none',
            background: typeFilter.size === 0 ? colors.primarySoft : colors.surface,
            color: typeFilter.size === 0 ? colors.primary : colors.textSecondary,
            border: `1px solid ${typeFilter.size === 0 ? colors.primary : colors.border}`,
            fontWeight: typeFilter.size === 0 ? 600 : 400,
          }}
        >
          {t('pet_build_list_all_types')}        </span>
        {allElementTypes.map((tp) => {
          const selected = typeFilter.has(tp);
          const tc = getTypeColor(tp);
          return (
            <span
              key={tp}
              role="button"
              tabIndex={0}
              onClick={() =>
                setTypeFilter((prev) => {
                  const next = new Set(prev);
                  if (next.has(tp)) next.delete(tp);
                  else next.add(tp);
                  return next;
                })
              }
              style={{
                padding: '6px 12px',
                borderRadius: borderRadius.round,
                fontSize: 12,
                cursor: 'pointer',
                userSelect: 'none',
                background: selected ? tc.background : colors.surface,
                color: selected ? tc.color : colors.textSecondary,
                border: `1px solid ${selected ? tc.color : colors.border}`,
                fontWeight: selected ? 600 : 400,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <TypeIcon type={tp} size={16} />
                {tc.label}
              </span>
            </span>
          );
        })}
      </div>

      {/* 空态：暂无配置 / 无匹配配置 */}
      {filtered.length === 0 ? (
        <div data-testid="builds_empty" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          {builds.length === 0 ? t('pet_build_list_empty') : t('pet_build_list_empty_filtered')}
        </div>
      ) : (
        <ResponsiveCardGrid testId="builds_list">
          {filtered.map((b) => {
            const typeInfo = getTypeColor(b.type);
            const formName = formNameOf(b);
            // 个体加点逐项标签（对齐 Flutter _ivLabels：仅 >0 项，内部值 ÷6 还原用户视角 7-10）
            const ivChips = (Object.entries(IV_STAT_LABEL_KEYS) as Array<[keyof NonNullable<PetBuild['ivs']>, string]>)
              .map(([k, i18nKey]) => ({ label: t(i18nKey), v: b.ivs?.[k] ?? 0 }))
              .filter((x) => x.v > 0)
              .map((x) => `${x.label}+${Math.round(x.v / 6)}`);
            const bl = bloodlineLabel(t, b.bloodline);
            const { familyName, form } = formOf(b);
            const skillNames = b.skills.map((id) => skillMap.get(id)?.name).filter((n): n is string => !!n);
            return (
              <div key={b.id} data-testid="build_card" style={{ height: '100%' }}>
                <HarmonyCard variant="standard" style={{ padding: '14px 16px', height: '100%', display: 'flex', flexDirection: 'column' }}>
                  {/* 整卡可点 → 编辑页（对齐 Flutter InkWell onTap；操作区 stopPropagation）。
                      ADR-090 D3：网格窄格下动作由右侧竖排改卡底横排操作行，正文拿回全宽 */}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => navigate(`/builds/edit?buildId=${b.id}`)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(`/builds/edit?buildId=${b.id}`); }
                    }}
                    style={{ display: 'flex', flexDirection: 'column', flex: 1, cursor: 'pointer' }}
                  >
                    <div style={{ display: 'flex', gap: spacing.md, alignItems: 'flex-start' }}>
                      {/* 真实头像（头像 → 立绘缩略图 → 首字；对齐 Flutter PetAvatarSlot） */}
                      <BuildAvatar familyName={familyName} form={form} petName={b.petName} typeInfo={typeInfo} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        {/* 精灵（+ 形态名 + 已分享标签） */}
                        <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginBottom: 4 }}>
                          {b.petName}
                          {formName && <span style={{ fontSize: 12, color: colors.textSecondary, fontWeight: 400 }}>（{formName}）</span>}
                          {b.isShared && (
                            <span style={{ fontSize: 11, color: '#ED6F21', background: 'rgba(237,111,33,0.1)', borderRadius: borderRadius.round, padding: '1px 6px', marginLeft: 6 }}>
                              {t('pet_build_list_shared_badge')}
                            </span>
                          )}
                        </div>
                        {/* 标签：性格 / 血脉 / IV 加点 / 技能数 */}
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: borderRadius.round, background: colors.primarySoft, color: colors.primary }}>
                            {b.nature || t('pet_build_list_nature_none')}
                          </span>
                          {bl && (
                            <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: borderRadius.round, background: colors.surfaceSecondaryStrong, color: colors.textSecondary }}>
                              {bl}
                            </span>
                          )}
                          {ivChips.map((label) => (
                            <span key={label} style={{ fontSize: 11, padding: '2px 8px', borderRadius: borderRadius.round, background: colors.surfaceSecondaryStrong, color: colors.textSecondary }}>
                              {label}
                            </span>
                          ))}
                          <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: borderRadius.round, background: colors.surfaceSecondaryStrong, color: colors.textSecondary }}>
                            {t('pet_build_list_skill_count', { count: b.skills.length })}
                          </span>
                        </div>
                        {/* 技能名行（「技能A / 技能B」；未配置占位；对齐 Flutter） */}
                        <div data-testid="build_card_skills" style={{ fontSize: 12, color: skillNames.length > 0 ? colors.text : colors.textTertiary, marginTop: 4, lineHeight: 1.5, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                          {skillNames.length > 0 ? skillNames.join(' / ') : t('pet_build_list_no_skills')}
                        </div>
                        {b.description && (
                          <div style={{ ...typography.caption, color: colors.textSecondary, marginTop: 4, lineHeight: 1.5 }}>{b.description}</div>
                        )}
                      </div>
                    </div>
                    {/* 卡底操作行：详情 / 编辑 / 删除（阻断整卡点击；分隔线同 TeamCard 互动栏形态） */}
                    <div style={{ marginTop: 'auto' }} onClick={(e) => e.stopPropagation()}>
                      <div style={{ height: 1, background: colors.border, margin: '10px 0 8px' }} />
                      <div style={{ display: 'flex', gap: 14, fontSize: 12, justifyContent: 'flex-end' }}>
                        <Link to={`/builds/${b.id}`} data-testid="build_view" style={{ color: colors.primary, textDecoration: 'none' }}>{t('pet_build_list_view')}</Link>
                        <Link to={`/builds/edit?buildId=${b.id}`} data-testid="build_edit" style={{ color: colors.textSecondary, textDecoration: 'none' }}>{t('common_edit')}</Link>
                        <span
                          data-testid="build_delete"
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDelete(b);
                          }}
                          style={{ color: colors.error, cursor: 'pointer' }}
                        >
                          {t('common_delete')}
                        </span>
                      </div>
                    </div>
                  </div>
                </HarmonyCard>
              </div>
            );
          })}
        </ResponsiveCardGrid>
      )}

      {/* 右下角浮球（2026-11-22 用户定稿形态，本批落码）：精灵配置页只有一颗 + 新建。
          testid 沿用迁移前的 `builds_create`，不打断既有验证判据。 */}
      <PageFabStack
        testIdPrefix="builds"
        actions={[
          {
            key: 'create',
            label: t('pet_build_list_create'),
            icon: <Plus size={19} />,
            primary: true,
            testId: 'builds_create',
            onClick: () => setPickerOpen(true),
          },
        ]}
      />

      {/* 新建选精灵弹层（共享组件，对齐 Flutter PetSelectionDialog） */}
      <PetSelectionDialog
        open={pickerOpen}
        families={catalog}
        onPick={handleCreate}
        onClose={() => setPickerOpen(false)}
        titleKey="pet_build_edit_picker_title"
        searchPlaceholderKey="pet_picker_search_placeholder"
        emptyKey="pet_build_edit_picker_empty"
        countKey="pet_build_edit_picker_count"
        clearTypesKey="pet_build_edit_picker_clear_types"
      />

      {/* 统一确认弹窗（云同步登录引导/恢复覆盖确认/删除配置；对齐 confirm_dialog.dart 形态） */}
      <ConfirmModal
        open={confirmReq !== null}
        title={confirmReq?.title ?? ''}
        message={confirmReq?.message ?? ''}
        confirmText={confirmReq?.confirmText ?? t('confirm')}
        cancelText={t('cancel')}
        onConfirm={() => {
          confirmReq?.onConfirm();
          setConfirmReq(null);
        }}
        onClose={() => setConfirmReq(null)}
      />
    </div>
  );
}
