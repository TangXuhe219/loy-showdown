/**
 * PetFormSelectionDialog 家族→形态两步选择弹窗（对齐 Flutter PetFormSelectionDialog）
 * 战斗助手敌方槽位需要指定具体形态（种族值随形态变化，影响速度线/IV 推断）。
 * 两步流程：先浏览/搜索精灵家族，选中后展示该家族全部形态，选中其一回调 onSelect。
 * ✅ 符合 L1-003（纯渲染）、L1-006（数据驱动列表）、L1-008（类型色集中定义）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, Modal, PetAvatar, getTypeColor, borderRadius } from '@loyshowdown/shared-ui';
import { petAvatarUrl, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { filterItems } from '../core/search/searchCore';

/**
 * 敌方可选形态（2026-10-05 用户口径三层过滤）：
 * ①排除首领化（form_type='leader'——实际游戏不可能从外部代入首领化，迪莫 4 个首领全排）；
 * ②只保留最高进化阶（玩家基本不可选非最高阶，列表简化；多最高阶=多形态保留，如晶石蜗）；
 * ③无可选形态时兜底主形态（数据防御，正常不触达）。
 */
function selectableForms(family: PetFamily): PetFormEntry[] {
  const nonLeader = family.forms.filter((f) => f.formType !== 'leader');
  if (nonLeader.length === 0) return family.mainForm ? [family.mainForm] : [];
  const maxStage = Math.max(...nonLeader.map((f) => f.evolutionStage ?? 0));
  const top = nonLeader.filter((f) => (f.evolutionStage ?? 0) === maxStage);
  return top.length > 0 ? top : [nonLeader[nonLeader.length - 1]];
}

interface Props {
  open: boolean;
  /** 候选家族列表（敌方槽位浏览用） */
  families: PetFamily[];
  /** 初始定位的家族（可选，跳转到其形态列表） */
  initialFamily?: PetFamily | null;
  onClose: () => void;
  onSelect: (form: PetFormEntry) => void;
}

/** 单个形态行（点击选择该形态） */
function FormRow({ form, onClick }: { form: PetFormEntry; onClick: () => void }) {
  const { t } = useTranslation();
  const st = form.baseStats;
  const total = st.hp + st.attack + st.magicAttack + st.defense + st.magicDefense + st.speed;
  return (
    <button
      data-testid="form_row"
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        width: '100%',
        padding: 10,
        borderRadius: borderRadius.r10,
        border: `1px solid ${colors.border}`,
        background: colors.surfaceSecondaryStrong,
        cursor: 'pointer',
        marginBottom: spacing.sm,
        textAlign: 'left',
      }}
    >
      <PetAvatar src={petAvatarUrl(form.petName, form) ?? undefined} name={form.petName} size={44} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ ...typography.body, color: colors.text, fontWeight: 600 }}>
            {form.petName}
            {form.formName ? ` · ${form.formName}` : ''}
          </span>
          {form.formType !== 'default' && (
            <span style={{ fontSize: 11, color: colors.textTertiary, background: colors.border, padding: '1px 6px', borderRadius: borderRadius.sm }}>
              {form.formType}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
          <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: borderRadius.sm, color: '#fff', background: getTypeColor(form.primaryType).color }}> 
            {form.primaryType}
          </span>
          {form.secondaryType && (
            <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: borderRadius.sm, color: '#fff', background: getTypeColor(form.secondaryType).color }}> 
              {form.secondaryType}
            </span>
          )}
        </div>
        <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 2 }}>
          {t('pet_form_row_stats_format', { speed: st.speed, total })}
        </div>
      </div>
    </button>
  );
}

/** 家族网格（点击进入其形态列表） */
function FamilyTile({ family, onClick }: { family: PetFamily; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      data-testid="family_tile"
      onClick={onClick}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 4,
        padding: 8,
        borderRadius: borderRadius.r10,
        border: `1px solid ${colors.border}`,
        background: colors.surfaceSecondaryStrong,
        cursor: 'pointer',
      }}
    >
      <PetAvatar src={petAvatarUrl(family.name, family.mainForm) ?? undefined} name={family.name} size={52} />
      <span style={{ fontSize: 12, color: colors.text, fontWeight: 600 }}>{family.name}</span>
      <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('pet_form_count_format', { num: selectableForms(family).length })}</span>
    </button>
  );
}

/** 家族→形态两步选择弹窗 */
export function PetFormSelectionDialog({ open, families, initialFamily, onClose, onSelect }: Props) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [currentFamily, setCurrentFamily] = useState<PetFamily | null>(initialFamily ?? null);

  // 2026-10-05 修状态残留：每次打开重置回图鉴列表页（此前选定后再开还停在上次的
  // 二级形态页）；initialFamily 显式传入时仍定位该家族。
  useEffect(() => {
    if (open) {
      setCurrentFamily(initialFamily ?? null);
      setQuery('');
    }
  }, [open, initialFamily]);

  /** 关闭时重置回到家族浏览态 */
  const handleClose = () => {
    setCurrentFamily(null);
    setQuery('');
    onClose();
  };

  // 统一搜索核心（ADR-121）：字段=家族名，口径与全应用一致（空查询返回原列表）
  const filteredFamilies = useMemo(
    () => filterItems(families, query, (f) => [f.name]),
    [families, query],
  );

  const forms = useMemo(() => {
    if (!currentFamily) return [];
    const selectable = selectableForms(currentFamily);
    // 统一搜索核心（ADR-121）：字段=形态名/形态类型/精灵名，口径与全应用一致（空查询返回原列表）
    return filterItems(selectable, query, (f) => [f.formName, f.formType, f.petName]);
  }, [currentFamily, query]);

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={currentFamily ? t('pet_form_select_title_format', { name: currentFamily.name }) : t('pet_form_select_title_default')}
      maxWidth={600}
    >
      <input
        data-testid="form_search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={currentFamily ? t('pet_form_search_form') : t('pet_form_search_family')}
        autoFocus
        style={{
          width: '100%',
          padding: '10px 12px',
          borderRadius: borderRadius.md,
          border: `1px solid ${colors.border}`,
          background: colors.surface,
          color: colors.text,
          fontSize: 13,
          marginBottom: spacing.md,
        }}
      />

      {/* 家族浏览：展示全部精灵家族 */}
      {!currentFamily ? (
        filteredFamilies.length === 0 ? (
          <div style={{ ...typography.body, color: colors.textTertiary, textAlign: 'center', padding: spacing.lg }}>{t('pet_form_empty_family')}</div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: spacing.sm }}>
            {filteredFamilies.map((f) => (
              <FamilyTile
                key={f.id}
                family={f}
                onClick={() => {
                  // 单可选形态直接选定（2026-10-05 用户口径：单形态精灵不必进二级再点一次）；
                  // 多形态（如晶石蜗多最高阶）仍进二级选择。
                  const selectable = selectableForms(f);
                  if (selectable.length === 1) {
                    onSelect(selectable[0]);
                    return;
                  }
                  setCurrentFamily(f);
                  setQuery('');
                }}
              />
            ))}
          </div>
        )
      ) : (
        /* 形态选择：当前家族的形态列表 */
        <>
          <button
            data-testid="family_back"
            onClick={() => { setCurrentFamily(null); setQuery(''); }}
            style={{
              marginBottom: spacing.sm,
              padding: '6px 10px',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.borderStrong}`,
              background: colors.surface,
              color: colors.text,
              cursor: 'pointer',
              fontSize: 13,
            }}
          >
            {t('pet_form_back')}
          </button>
          {forms.length === 0 ? (
            <div style={{ ...typography.body, color: colors.textTertiary, textAlign: 'center', padding: spacing.lg }}>{t('pet_form_empty_form')}</div>
          ) : (
            forms.map((f) => <FormRow key={f.formId} form={f} onClick={() => onSelect(f)} />)
          )}
        </>
      )}
    </Modal>
  );
}
