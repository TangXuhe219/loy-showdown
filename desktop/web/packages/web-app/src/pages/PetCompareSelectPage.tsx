/**
 * 精灵对比多选页（对齐 Flutter PetCompareSelectPage）
 * - 选择粒度：形态级（P1-18，对齐 comparablePetFormsProvider：非首领形态展开为独立条目，
 *   formId 去重、多形态分别可选、pokedexNo 降序）
 * - 搜索栏（实时过滤）+ 形态多选网格（选中品牌色边框 + 勾选标记）
 * - 卡片（对齐 _CompareSelectCard）：立绘60 + #编号 + 名称 + 形态名（warning 橙）+ 属性图标行
 * - 已选区域：小标签（头像 + 精灵名（形态名）+ 移除）+ 确认/清空按钮（仅有已选时显示）
 * - 三态分离（对齐 entriesAsync.when）：加载中 / 加载失败（可重试）/ 空匹配
 * - 确认后跳转对比页 /compare?forms=...，状态经 URL 传递；
 *   兼容旧链接 ?ids=（家族级 → 主形态，PetDetail 预加入入口已切 forms）
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据来自 petCatalog 数据层）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { colors, spacing, typography, getTypeColor, TypeIcon, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { filterItemsWithAlias } from '../core/search/searchCore';
import { aliasesForPet } from '../data/petAliasStore';
import { PetSpriteImage } from '../components/PetSpriteImage';

/** 对比条目（形态级，对齐 Flutter CompareEntry：pet + form 二元组） */
interface CompareFormEntry {
  family: PetFamily;
  form: PetFormEntry;
}

/** 展示名：精灵名（形态名非空时附加），对齐 CompareEntry.displayName */
function displayNameOf(entry: CompareFormEntry): string {
  return entry.form.formName ? `${entry.family.name}（${entry.form.formName}）` : entry.family.name;
}

/** 单个形态选择卡片（对齐 _CompareSelectCard） */
function CompareCard({
  entry,
  selected,
  onToggle,
}: {
  entry: CompareFormEntry;
  selected: boolean;
  onToggle: () => void;
}) {
  const { family, form } = entry;
  const bg = getTypeColor(form.primaryType).background;
  return (
    <div
      data-testid="compare_card"
      role="button"
      tabIndex={0}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onToggle();
        }
      }}
      style={{
        position: 'relative',
        borderRadius: borderRadius.lg,
        border: `2px solid ${selected ? colors.primary : colors.border}`,
        background: colors.surface,
        padding: 6,
        cursor: 'pointer',
        overflow: 'hidden',
      }}
    >
      {/* 立绘（高 60） */}
      <div style={{ height: 60, borderRadius: borderRadius.md, background: bg, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
        <PetSpriteImage familyName={family.name} form={form} preferThumb />
      </div>
      {/* 编号 + 名称 */}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 3, marginTop: 4 }}>
        <span style={{ fontSize: 10, color: colors.textTertiary }}>#{String(form.pokedexNo || family.id).padStart(3, '0')}</span>
        <span style={{ fontSize: 12, fontWeight: 700, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {family.name}
        </span>
      </div>
      {/* 形态名（仅非空时显示，warning 橙 10px，对齐参考端） */}
      {form.formName && (
        <div style={{ fontSize: 10, color: colors.warning, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {form.formName}
        </div>
      )}
      {/* 属性图标行 */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 2, marginTop: 2 }}>
        <TypeIcon type={form.primaryType} size={14} />
        {form.secondaryType && <TypeIcon type={form.secondaryType} size={14} />}
      </div>
      {/* 选中标记（右上角圆形勾选） */}
      {selected && (
        <span
          style={{
            position: 'absolute',
            top: 8,
            right: 8,
            width: 20,
            height: 20,
            borderRadius: '50%',
            background: colors.primary,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <span style={{ color: '#FFFFFF', fontSize: 12, lineHeight: 1 }}>✓</span> 
        </span>
      )}
    </div>
  );
}

/** 精灵对比多选页 */
export default function PetCompareSelectPage() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const [catalog, setCatalog] = useState<PetFamily[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [query, setQuery] = useState('');
  // 已选初始化：URL ?forms=（形态级 formId 列表）；旧链接 ?ids=（家族级）等目录加载后映射主形态
  const [selectedFormIds, setSelectedFormIds] = useState<number[]>(() =>
    (params.get('forms') ?? '')
      .split(',')
      .map((s) => Number(s))
      .filter((n) => Number.isFinite(n) && n > 0),
  );
  const [legacyIdsApplied, setLegacyIdsApplied] = useState(false);

  /** 加载目录（错误态可重试） */
  const loadCatalog = () => {
    setCatalog(null);
    setLoadError(false);
    loadPetCatalog()
      .then(setCatalog)
      .catch(() => setLoadError(true));
  };
  useEffect(loadCatalog, []);

  // 旧链接迁移：?ids= 家族 id → 主形态 formId（仅初始化一次，?forms= 优先）
  useEffect(() => {
    if (!catalog || legacyIdsApplied || selectedFormIds.length > 0 || params.get('forms')) return;
    const legacy = (params.get('ids') ?? '')
      .split(',')
      .map((s) => Number(s))
      .filter((n) => Number.isFinite(n) && n > 0)
      .map((id) => catalog.find((f) => f.id === id)?.mainForm.formId)
      .filter((n): n is number => typeof n === 'number');
    if (legacy.length > 0) setSelectedFormIds(legacy);
    setLegacyIdsApplied(true);
  }, [catalog, legacyIdsApplied, selectedFormIds.length, params]);

  /** 可选形态列表：非首领形态展开为独立条目，pokedexNo 降序（对齐 comparablePetFormsProvider：
   * 首领形态不参与对比，与图鉴列表口径一致） */
  const entries = useMemo<CompareFormEntry[] | null>(() => {
    if (!catalog) return null;
    const out: CompareFormEntry[] = [];
    for (const family of catalog) {
      for (const form of family.forms) {
        if (form.formType === 'leader') continue;
        out.push({ family, form });
      }
    }
    out.sort((a, b) => (b.form.pokedexNo || b.family.id) - (a.form.pokedexNo || a.family.id));
    return out;
  }, [catalog]);

  const filtered = useMemo(() => {
    if (!entries) return [];
    // 统一搜索核心（ADR-121）：字段=家族名/精灵名，口径与全应用一致（空查询返回原列表）
    // ADR-129：主字段零命中时用社区俗称兜底（别名只在第二轮参与；形态级条目按形态查别名）
    return filterItemsWithAlias(
      entries,
      query,
      (e) => [e.family.name, e.form.petName],
      (e) => aliasesForPet({ pokedexNo: e.form.pokedexNo, petName: e.form.petName, name: e.family.name }),
    );
  }, [entries, query]);

  const toggle = (formId: number) => {
    setSelectedFormIds((prev) => (prev.includes(formId) ? prev.filter((x) => x !== formId) : [...prev, formId]));
  };

  const confirm = () => {
    if (selectedFormIds.length === 0) return;
    navigate(`/compare?forms=${selectedFormIds.join(',')}`);
  };

  /** 已选条目映射（保持选择顺序；目录未加载完的 formId 静默跳过） */
  const selectedEntries = useMemo(() => {
    if (!entries) return [];
    const byFormId = new Map(entries.map((e) => [e.form.formId, e]));
    return selectedFormIds
      .map((id) => byFormId.get(id))
      .filter((e): e is CompareFormEntry => Boolean(e));
  }, [entries, selectedFormIds]);

  return (
    <div style={{ padding: spacing.xl }}>
      <h1 data-testid="compare_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.md }}>
        {t('compare_select_title')}
      </h1>

      {/* 搜索栏（胶囊形，实时过滤；修复原 placeholder 字符串未插值） */}
      <input
        data-testid="compare_search"
        type="search"
        placeholder={t('compare_search_placeholder')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        style={{
          width: '100%',
          padding: '10px 16px',
          borderRadius: borderRadius.round,
          border: `1px solid ${colors.border}`,
          background: colors.surfaceSecondaryStrong,
          fontSize: 14,
          color: colors.text,
          outline: 'none',
          boxSizing: 'border-box',
          marginBottom: spacing.md,
        }}
      />

      {/* 已选区域（仅有已选时显示）：标签 + 确认/清空 */}
      {selectedEntries.length > 0 && (
        <div data-testid="compare_selected" style={{ marginBottom: spacing.md }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.sm }}>
            {selectedEntries.map((entry) => (
              <span
                key={entry.form.formId}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: borderRadius.round, background: colors.primarySoft, fontSize: 12, color: colors.text }}
              >
                {displayNameOf(entry)}
                <span
                  role="button"
                  tabIndex={0}
                  onClick={() => toggle(entry.form.formId)}
                  style={{ cursor: 'pointer', color: colors.textSecondary, fontSize: 14, lineHeight: 1 }}
                >
                  ✕
                </span>
              </span>
            ))}
          </div>
          <div style={{ display: 'flex', gap: spacing.sm }}>
            <button
              data-testid="confirm_button"
              onClick={confirm}
              style={{
                flex: 1,
                padding: '12px 0',
                borderRadius: borderRadius.lg,
                border: 'none',
                background: colors.primary,
                color: '#FFFFFF',
                fontSize: 14,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('compare_confirm_format', { count: selectedEntries.length })}
            </button>
            <button
              data-testid="clear_button"
              onClick={() => setSelectedFormIds([])}
              style={{
                padding: '12px 20px',
                borderRadius: borderRadius.lg,
                border: 'none',
                background: colors.surfaceSecondaryStrong,
                color: colors.error,
                fontSize: 14,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('compare_clear_selection')}
            </button>
          </div>
        </div>
      )}

      {/* 三态：加载中 / 加载失败（可重试）/ 空匹配 / 网格（对齐 entriesAsync.when 三态分离） */}
      {!entries && !loadError ? (
        <div data-testid="compare_loading" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textTertiary, fontSize: 13 }}>
          {t('compare_select_loading')}
        </div>
      ) : loadError ? (
        <div data-testid="compare_error" style={{ padding: spacing.xl, textAlign: 'center', fontSize: 13 }}>
          <div style={{ color: colors.error }}>{t('compare_select_load_failed')}</div>
          <button
            onClick={loadCatalog}
            style={{
              marginTop: spacing.md,
              padding: '8px 24px',
              borderRadius: borderRadius.r10,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.primary,
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('compare_select_retry')}
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div data-testid="compare_empty" style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          {t('compare_no_match')}
        </div>
      ) : (
        <div data-testid="compare_grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: 8 }}>
          {filtered.map((entry) => (
            <CompareCard
              key={entry.form.formId}
              entry={entry}
              selected={selectedFormIds.includes(entry.form.formId)}
              onToggle={() => toggle(entry.form.formId)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
