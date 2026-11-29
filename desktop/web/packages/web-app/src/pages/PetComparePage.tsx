/**
 * {t('compare_title')}页（对齐 Flutter PetComparePage）
 * - 操作栏：添加精灵（→ /compare/select?forms=）+ {t('compare_clear')}
 * - 显示开关（双布尔可叠加，对齐 Flutter _buildSwitchBar，2026-09-08 替换旧四段单选）：
 *   ①「仅展示种族、特性、技能」隐藏属性/身高/体重行；②「隐藏相同属性」逐行隐藏全同值行（技能池不参与）
 * - 对比粒度：形态级列（P1-18，每列 = 一个已选形态，对齐 Flutter CompareEntry；
 *   表头形态下拉切换为 Web 超集）；URL ?forms=（formId 列表），兼容旧 ?ids=（家族级→主形态）
 * - 对比表：表头（立绘 + 名称 + 形态切换 + 移除）/ 属性 / 身高 / 体重 /
 *   种族值六维（逐维最大绿、最小灰、全同不高亮，对齐 Flutter StatHighlight）/
 *   特性（名 + 描述 3 行截断，null→无特性）/ 技能池三组（基础/技能石/血脉 分组计数）
 * - 空态：{t('compare_empty')}
 * ✅ 符合 L1-003（UI 仅渲染，数据来自 petCatalog 数据层）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { colors, spacing, typography, getTypeColor, getTypeName, TypeIcon, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { stripTermMarkup } from '../data/termGlossary';
import { PetSpriteImage } from '../components/PetSpriteImage';

/** 种族值六维（对齐 Flutter _statLabels） */
const STAT_DIMENSIONS: Array<{ key: 'hp' | 'attack' | 'magicAttack' | 'defense' | 'magicDefense' | 'speed'; i18nKey: string }> = [
  { key: 'hp', i18nKey: 'compare_stat_hp' },
  { key: 'attack', i18nKey: 'compare_stat_attack' },
  { key: 'magicAttack', i18nKey: 'compare_stat_magic_attack' },
  { key: 'defense', i18nKey: 'compare_stat_defense' },
  { key: 'magicDefense', i18nKey: 'compare_stat_magic_defense' },
  { key: 'speed', i18nKey: 'compare_stat_speed' },
];

/** 对比列（形态级，对齐 Flutter CompareEntry：pet + form） */
interface CompareColumn {
  family: PetFamily;
  form: PetFormEntry;
}

/** 所有列表元素是否完全相同（少于 2 个视为相同，对齐 Flutter _isAllSame） */
function isAllSame<T>(values: T[]): boolean {
  if (values.length < 2) return true;
  const first = values[0];
  return values.every((v) => v === first);
}

/** URL formId 参数解析（?forms= 新契约 / ?ids= 旧契约原始值） */
function parseIdList(raw: string | null): number[] {
  return (raw ?? '')
    .split(',')
    .map((s) => Number(s))
    .filter((n) => Number.isFinite(n) && n > 0);
}

/** 双开关行（对齐 Flutter Text + Switch 行；shared-ui 无 Switch，内联轻量实现） */
function SwitchRow({
  label,
  checked,
  onChange,
  testId,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  testId: string;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, padding: '4px 0', maxWidth: 320 }}>
      <span style={{ fontSize: 14, color: colors.text }}>{label}</span>
      <button
        role="switch"
        aria-checked={checked}
        data-testid={testId}
        onClick={() => onChange(!checked)}
        style={{
          position: 'relative',
          width: 40,
          height: 22,
          borderRadius: borderRadius.ico,
          border: 'none',
          padding: 0,
          cursor: 'pointer',
          flexShrink: 0,
          background: checked ? colors.primary : colors.surfaceSecondaryStrong,
          transition: 'background 0.15s',
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 2,
            left: checked ? 20 : 2,
            width: 18,
            height: 18,
            borderRadius: '50%',
            background: colors.surface,
            boxShadow: '0 1px 2px rgba(0,0,0,0.2)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
            transition: 'left 0.15s',
          }}
        />
      </button>
    </div>
  );
}

/** 精灵对比*/
export default function PetComparePage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [catalog, setCatalog] = useState<PetFamily[] | null>(null);
  /** 「仅展示种族、特性、技能」开关（开启时隐藏属性/身高/体重行，对齐 Flutter _onlyEssential） */
  const [onlyEssential, setOnlyEssential] = useState(false);
  /** 「隐藏相同属性」开关（逐行隐藏全同值行；技能池不参与，对齐 Flutter _hideSame） */
  const [hideSame, setHideSame] = useState(false);
  /** 每列当前选中形态（初始 formId → 现选 formId；表头下拉切换用，Web 超集） */
  const [columnFormIds, setColumnFormIds] = useState<Record<number, number>>({});
  const { t } = useTranslation();

  useEffect(() => {
    loadPetCatalog().then(setCatalog).catch(() => setCatalog([]));
  }, []);

  const formsParam = params.get('forms');
  const idsParam = params.get('ids');

  /** formId → 条目索引（一次遍历建索引） */
  const byFormId = useMemo(() => {
    const m = new Map<number, CompareColumn>();
    if (catalog) {
      for (const family of catalog) {
        for (const form of family.forms) {
          m.set(form.formId, { family, form });
        }
      }
    }
    return m;
  }, [catalog]);

  /** 对比列（形态级；旧链接 ?ids= 家族 id → 主形态列） */
  const columns = useMemo<CompareColumn[]>(() => {
    if (formsParam != null) {
      return parseIdList(formsParam)
        .map((id) => byFormId.get(id))
        .filter((c): c is CompareColumn => Boolean(c));
    }
    return parseIdList(idsParam)
      .map((id) => catalog?.find((f) => f.id === id)?.mainForm.formId ?? null)
      .filter((n): n is number => n != null)
      .map((id) => byFormId.get(id))
      .filter((c): c is CompareColumn => Boolean(c));
  }, [formsParam, idsParam, catalog, byFormId]);

  /** 列当前形态（对齐 Flutter CompareEntry 形态级粒度；下拉切换为 Web 超集） */
  const formOf = (col: CompareColumn): PetFormEntry => {
    const cur = columnFormIds[col.form.formId] ?? col.form.formId;
    return col.family.forms.find((f) => f.formId === cur) ?? col.form;
  };

  /** 身高展示（厘米 → 米，两位小数；null → 未知；对齐 Flutter _formatHeight） */
  const heightText = (col: CompareColumn): string => {
    const form = formOf(col);
    if (form.heightMin == null && form.heightMax == null) return t('compare_unknown');
    const fmt = (cm: number) => `${(cm / 100).toFixed(2)} m`;
    if (form.heightMin != null && form.heightMax != null && form.heightMin !== form.heightMax) {
      return `${fmt(form.heightMin)}-${fmt(form.heightMax)}`;
    }
    return fmt(form.heightMin ?? form.heightMax ?? 0);
  };
  /** 体重展示（克 → 千克，两位小数；null → 未知；对齐 Flutter _formatWeight） */
  const weightText = (col: CompareColumn): string => {
    const form = formOf(col);
    if (form.weightMin == null && form.weightMax == null) return t('compare_unknown');
    const fmt = (g: number) => `${(g / 1000).toFixed(2)} kg`;
    if (form.weightMin != null && form.weightMax != null && form.weightMin !== form.weightMax) {
      return `${fmt(form.weightMin)}-${fmt(form.weightMax)}`;
    }
    return fmt(form.weightMin ?? form.weightMax ?? 0);
  };

  /** 属性签名（主+副属性，hideSame 全同判定用；对齐 Flutter _isAllSameTypes） */
  const typesSig = (col: CompareColumn): string => {
    const form = formOf(col);
    return `${form.primaryType}|${form.secondaryType ?? ''}`;
  };

  /** 技能池三组计数（基础 level_up / 技能石 skill_stone / 血脉 bloodline；legend 不入三组，与 PetDetailPage 技能页惯例一致） */
  const skillGroupCounts = (col: CompareColumn): { base: number; stone: number; bloodline: number } => {
    const counts = { base: 0, stone: 0, bloodline: 0 };
    for (const link of formOf(col).skills) {
      if (link.learnMethod === 'level_up') counts.base++;
      else if (link.learnMethod === 'skill_stone') counts.stone++;
      else if (link.learnMethod === 'bloodline') counts.bloodline++;
    }
    return counts;
  };

  const remove = (col: CompareColumn) => {
    const remaining = columns
      .filter((c) => c.form.formId !== col.form.formId)
      .map((c) => formOf(c).formId);
    navigate(remaining.length ? `/compare?forms=${remaining.join(',')}` : '/compare');
  };

  const clear = () => navigate('/compare');

  if (catalog === null) {
    return (
      <div data-testid="compare_loading" style={{ padding: spacing.xl, color: colors.textTertiary, fontSize: 13 }}>
        {t('compare_select_loading')}
      </div>
    );
  }

  if (columns.length === 0) {
    return (
      <div style={{ padding: spacing.xl }}>
        <div data-testid="compare_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
          {t('compare_title')}
        </div>
        <div data-testid="compare_empty" style={{ padding: spacing.xxl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          <div style={{ fontSize: 38, marginBottom: spacing.md }}>⚖️</div>
          {t('compare_empty')}          <div style={{ marginTop: spacing.md }}>
            <Link to={`/compare/select${formsParam ? `?forms=${formsParam}` : ''}`} style={{ color: colors.primary, textDecoration: 'none' }}>{t('compare_add_link')}</Link>
          </div>
        </div>
      </div>
    );
  }

  // hideSame 逐行判定（对齐 Flutter：技能池区域不参与）
  const showTypes = !onlyEssential && !(hideSame && isAllSame(columns.map(typesSig)));
  const showHeight = !onlyEssential && !(hideSame && isAllSame(columns.map(heightText)));
  const showWeight = !onlyEssential && !(hideSame && isAllSame(columns.map(weightText)));
  const showTrait = !(hideSame && isAllSame(columns.map((c) => formOf(c).trait?.name ?? null)));

  return (
    <div style={{ padding: spacing.xl }}>
      <div data-testid="compare_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.md }}>
        {t('compare_title')}
      </div>

      {/* 操作栏：添加精灵 / 清空列表 */}
      <div style={{ display: 'flex', gap: spacing.sm, marginBottom: spacing.md, flexWrap: 'wrap' }}>
        <Link
          to={`/compare/select?forms=${columns.map((c) => formOf(c).formId).join(',')}`}
          data-testid="action_add"
          style={{ padding: '10px 20px', borderRadius: borderRadius.lg, background: colors.primary, color: colors.onPrimary, fontSize: 14, fontWeight: 600, textDecoration: 'none' }}
        >
          {t('compare_add')}
        </Link>
        <button
          data-testid="action_clear"
          onClick={clear}
          style={{ padding: '10px 20px', borderRadius: borderRadius.lg, border: 'none', background: colors.surfaceSecondaryStrong, color: colors.error, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
        >
          {t('compare_clear')}
        </button>
      </div>

      {/* 显示开关（双布尔可叠加，对齐 Flutter _buildSwitchBar） */}
      <div data-testid="switch_bar" style={{ marginBottom: spacing.md }}>
        <SwitchRow label={t('compare_switch_only_essential')} checked={onlyEssential} onChange={setOnlyEssential} testId="switch_only_essential" />
        <SwitchRow label={t('compare_switch_hide_same')} checked={hideSame} onChange={setHideSame} testId="switch_hide_same" />
      </div>

      {/* 对比表（标签 + 每形态一列，横向滚动） */}
      <div data-testid="compare_table" style={{ overflowX: 'auto', border: `1px solid ${colors.border}`, borderRadius: borderRadius.lg }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 480 }}>
          <tbody>
            {/* 表头：立绘 + 精灵名 + 形态切换？+ {t('compare_remove')} */}
            <tr>
              <th style={thStyle} />
              {columns.map((col) => {
                const form = formOf(col);
                return (
                  <th key={col.form.formId} style={{ ...thStyle, minWidth: 140, textAlign: 'center' }}>
                    {/* 立绘（对齐 Flutter 头部 100vp 立绘） */}
                    <div style={{ height: 96, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <PetSpriteImage familyName={col.family.name} form={form} contain preferThumb />
                    </div>
                    <div style={{ fontWeight: 600, color: colors.text }}>{form.petName}</div>
                    {/* 形态级对比：多形态精灵下拉切换（对齐 Flutter CompareEntry） */}
                    {col.family.forms.length > 1 && (
                      <select
                        data-testid="form_selector"
                        value={form.formId}
                        onChange={(e) =>
                          setColumnFormIds((prev) => ({ ...prev, [col.form.formId]: Number(e.target.value) }))
                        }
                        style={{
                          marginTop: 4,
                          maxWidth: 140,
                          padding: '3px 6px',
                          borderRadius: borderRadius.r6,
                          border: `1px solid ${colors.border}`,
                          background: colors.surface,
                          fontSize: 11,
                          color: colors.textSecondary,
                        }}
                      >
                        {col.family.forms.map((fo) => (
                          <option key={fo.formId} value={fo.formId}>
                            {fo.formName || fo.petName}
                          </option>
                        ))}
                      </select>
                    )}
                    <span
                      data-testid="remove_button"
                      role="button"
                      tabIndex={0}
                      onClick={() => remove(col)}
                      style={{ display: 'block', fontSize: 12, color: colors.error, cursor: 'pointer', marginTop: 4 }}
                    >
                      {t('pet_compare_remove')}
                    </span>
                  </th>
                );
              })}
            </tr>

            {/* 属性 */}
            {showTypes && (
              <tr>
                <td style={tdStyle}>{t('compare_switch_types')}</td>
                {columns.map((col) => {
                  const form = formOf(col);
                  const typeInfo = getTypeColor(form.primaryType);
                  return (
                    <td key={col.form.formId} style={{ ...tdStyle, textAlign: 'center' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 10px', borderRadius: borderRadius.r6, background: typeInfo.background, color: typeInfo.color, fontSize: 12, fontWeight: 600 }}>
                        <TypeIcon type={form.primaryType} size={16} />
                        <span>{getTypeName(t, form.primaryType)}</span>
                      </span>
                      {form.secondaryType && (() => {
                        const st = getTypeColor(form.secondaryType);
                        return (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 4, padding: '2px 10px', borderRadius: borderRadius.r6, background: st.background, color: st.color, fontSize: 12 }}>
                            <TypeIcon type={form.secondaryType} size={16} />
                            <span>{st.label}</span>
                          </span>
                        );
                      })()}
                    </td>
                  );
                })}
              </tr>
            )}

            {/* 身高 */}
            {showHeight && (
              <tr>
                <td style={tdStyle}>{t('compare_height')}</td>
                {columns.map((col) => (
                  <td key={col.form.formId} style={{ ...tdStyle, textAlign: 'center', color: colors.text }}>
                    {heightText(col)}
                  </td>
                ))}
              </tr>
            )}

            {/* 体重 */}
            {showWeight && (
              <tr>
                <td style={tdStyle}>{t('compare_weight')}</td>
                {columns.map((col) => (
                  <td key={col.form.formId} style={{ ...tdStyle, textAlign: 'center', color: colors.text }}>
                    {weightText(col)}
                  </td>
                ))}
              </tr>
            )}

            <SeparatorRow span={columns.length + 1} />

            {/* 种族值：标题行（总和内联）+ 六维逐行（最大绿/最小灰/全同不高亮） */}
            <tr>
              <td style={{ ...tdStyle, fontWeight: 700, color: colors.text }}>{t('compare_switch_stats')}</td>
              {columns.map((col) => {
                const s = formOf(col).baseStats;
                const total = s.hp + s.attack + s.magicAttack + s.defense + s.magicDefense + s.speed;
                return (
                  <td key={col.form.formId} style={{ ...tdStyle, textAlign: 'center', fontWeight: 700, color: colors.text }}>
                    {t('compare_total')}: {total}
                  </td>
                );
              })}
            </tr>
            {STAT_DIMENSIONS.map((dim) => {
              const values = columns.map((c) => formOf(c).baseStats[dim.key]);
              if (hideSame && isAllSame(values)) return null;
              const maxVal = Math.max(...values);
              const minVal = Math.min(...values);
              const allSame = maxVal === minVal;
              return (
                <tr key={dim.key}>
                  <td style={tdStyle}>{t(dim.i18nKey)}</td>
                  {columns.map((c, i) => {
                    const v = values[i];
                    const color = allSame ? colors.text : v === maxVal ? colors.success : v === minVal ? colors.textTertiary : colors.text;
                    return (
                      <td key={c.form.formId} style={{ ...tdStyle, textAlign: 'center', fontWeight: 600, color }}>
                        {v}
                      </td>
                    );
                  })}
                </tr>
              );
            })}

            <SeparatorRow span={columns.length + 1} />

            {/* 特性行：特性名 + 描述 3 行截断；null → 无特性 */}
            {showTrait && (
              <tr>
                <td style={tdStyle}>{t('compare_switch_trait')}</td>
                {columns.map((col) => {
                  const trait = formOf(col).trait;
                  return (
                    <td key={col.form.formId} style={{ ...tdStyle, textAlign: 'left', verticalAlign: 'top' }}>
                      {trait ? (
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 700, color: colors.primary }}>{trait.name}</div>
                          <div
                            style={{
                              fontSize: 12,
                              color: colors.textSecondary,
                              marginTop: 2,
                              display: '-webkit-box',
                              WebkitBoxOrient: 'vertical',
                              WebkitLineClamp: 3,
                              overflow: 'hidden',
                            }}
                          >
                            {/* 描述剥离术语标记（对比表为纯文本快照） */}
                            {stripTermMarkup(trait.description)}
                          </div>
                        </div>
                      ) : (
                        <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('compare_no_trait')}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            )}

            <SeparatorRow span={columns.length + 1} />

            {/* 技能池：三组分组计数（基础/技能石/血脉；hideSame 不参与，对齐 Flutter spec） */}
            <tr>
              <td style={{ ...tdStyle, fontWeight: 700, color: colors.text }}>{t('compare_switch_skills')}</td>
              {columns.map((col) => (
                <td key={col.form.formId} style={tdStyle} />
              ))}
            </tr>
            {(
              [
                { label: t('compare_skill_group_base'), get: (c: ReturnType<typeof skillGroupCounts>) => c.base },
                { label: t('compare_skill_group_stone'), get: (c: ReturnType<typeof skillGroupCounts>) => c.stone },
                { label: t('compare_skill_group_bloodline'), get: (c: ReturnType<typeof skillGroupCounts>) => c.bloodline },
              ] as Array<{ label: string; get: (c: ReturnType<typeof skillGroupCounts>) => number }>
            ).map((group) => (
              <tr key={group.label}>
                <td style={{ ...tdStyle, fontWeight: 700, color: colors.text }}>{group.label}</td>
                {columns.map((col) => (
                  <td key={col.form.formId} style={{ ...tdStyle, textAlign: 'center', color: colors.text }}>
                    {t('compare_skill_count_n', { count: group.get(skillGroupCounts(col)) })}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** 分区分隔行（对齐 Flutter Divider） */
function SeparatorRow({ span }: { span: number }) {
  return (
    <tr>
      <td colSpan={span} style={{ padding: 0, height: 1, background: colors.border }} />
    </tr>
  );
}

const thStyle: React.CSSProperties = {
  padding: '10px 12px',
  borderBottom: `1px solid ${colors.border}`,
  background: colors.surfaceSecondaryStrong,
  textAlign: 'left',
  fontSize: 13,
};

const tdStyle: React.CSSProperties = {
  padding: '10px 12px',
  borderBottom: `1px solid ${colors.border}`,
  fontSize: 13,
};
