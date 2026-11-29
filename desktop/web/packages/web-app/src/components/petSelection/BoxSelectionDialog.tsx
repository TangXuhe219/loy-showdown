/**
 * 从盒子选择精灵弹层（「选择精灵」弹层的二级视图，2026-11-07 新增，ADR-301）。
 *
 * 与 BuildSelectionDialog 同形态：搜索 + 列表 + 选中回调；数据自装——
 * 来源优先级 live → saved → cloud（与 PetBoxPage 同口径，经 `resolvePetBoxSnapshot`
 * 单点装载，L2-011），顶部标注来源徽标，空态给原因（不静默空白，L1-019）。
 *
 * 行映射：`resolveBoxPetTarget`（base_conf_id 精确锚 → 名字+形态兜底）；未映射条目
 * 显式「图鉴缺失」置灰不可选，禁止静默跳过。异色以 ✨ 标注（头像暂走普通链，
 * 与盒子页 `_yise` 链的差异登记 ADR-301）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，映射/装载在数据层）、L1-007（样式取 tokens）、
 *    L2-008（≤200 行）、L2-011（装载与映射单点复用）、L3-005（Modal Escape/焦点）
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, Modal, EmptyState, PetAvatar, borderRadius } from '@loyshowdown/shared-ui';
import { type PetBoxPet, type PetBoxSnapshot } from '../../api/petBox';
import { loadPetCatalog, petAvatarUrlByFormId, type PetFamily } from '../../data/petCatalog';
import { resolveBoxPetTarget, resolvePetBoxSnapshot, type BoxPetTarget, type PetBoxSourceKind } from '../../data/petBoxSource';
import { useAuthStore } from '../../stores/authStore';

export interface BoxSelectionDialogProps {
  open: boolean;
  onSelect: (pet: PetBoxPet) => void;
  onClose: () => void;
}

interface BoxRow {
  pet: PetBoxPet;
  target: BoxPetTarget | null;
}

export function BoxSelectionDialog({ open, onSelect, onClose }: BoxSelectionDialogProps): React.ReactElement {
  const { t } = useTranslation();
  const account = useAuthStore((state) => state.account);
  const [snapshot, setSnapshot] = useState<PetBoxSnapshot | null>(null);
  const [source, setSource] = useState<PetBoxSourceKind | null>(null);
  const [loading, setLoading] = useState(false);
  const [catalog, setCatalog] = useState<PetFamily[]>([]);
  const [q, setQ] = useState('');

  useEffect(() => {
    if (!open) return;
    setQ('');
    let cancelled = false;
    setLoading(true);
    loadPetCatalog()
      .then((families) => {
        if (!cancelled) setCatalog(families);
      })
      .catch(() => {
        if (!cancelled) setCatalog([]);
      });
    resolvePetBoxSnapshot({ hasAccount: Boolean(account) })
      .then((resolved) => {
        if (cancelled) return;
        setSnapshot(resolved.snapshot);
        setSource(resolved.source);
      })
      .catch(() => {
        if (!cancelled) {
          setSnapshot(null);
          setSource(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, account]);

  /** conf 索引一次建好，列表逐条映射复用 */
  const confIndex = useMemo(() => {
    if (catalog.length === 0) return null;
    return new Map(catalog.flatMap((family) => family.forms.filter((f) => f.gameBaseConfId != null).map((f) => [f.gameBaseConfId as number, { family, form: f }])));
  }, [catalog]);

  const rows: BoxRow[] = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.pets.map((pet) => ({
      pet,
      target: confIndex ? resolveBoxPetTarget(catalog, pet, confIndex) : null,
    }));
  }, [snapshot, catalog, confIndex]);

  const filtered = useMemo(() => {
    const keyword = q.trim().toLowerCase();
    if (!keyword) return rows;
    return rows.filter(({ pet }) => `${pet.name}${pet.nickname}${pet.form_name ?? ''}`.toLowerCase().includes(keyword));
  }, [rows, q]);

  const sourceLabel = source
    ? t(source === 'live' ? 'petbox_source_live' : source === 'saved' ? 'petbox_source_saved' : 'petbox_source_cloud')
    : null;

  return (
    <Modal open={open} onClose={onClose} title={t('team_edit_box_picker_title')} maxWidth={480}>
      <input
        type="search"
        autoFocus
        data-testid="box_picker_search"
        placeholder={t('team_edit_box_search_placeholder')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        style={{
          width: '100%',
          padding: '8px 12px',
          borderRadius: borderRadius.r10,
          border: `1px solid ${colors.border}`,
          // 暗色主题显式底色（同 PetSelectionDialog，2026-11-07 同类扫描修复）
          background: colors.surface,
          fontSize: 13,
          color: colors.text,
          outline: 'none',
          boxSizing: 'border-box',
        }}
      />

      {sourceLabel && (
        <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: spacing.sm }} data-testid="box_picker_source">
          {sourceLabel} · {filtered.length}
        </div>
      )}

      <div style={{ maxHeight: '56vh', overflowY: 'auto', marginTop: spacing.sm }}>
        {!loading && (!snapshot || filtered.length === 0) ? (
          <EmptyState
            title={snapshot ? t('team_edit_box_no_match') : t('team_edit_box_empty')}
            subtitle={snapshot ? undefined : t('team_edit_box_empty_hint')}
            style={{ padding: spacing.lg }}
          />
        ) : (
          filtered.map(({ pet, target }) => {
            const mapped = Boolean(target);
            return (
              <button
                key={pet.gid}
                type="button"
                data-testid="box_opt"
                disabled={!mapped}
                onClick={() => mapped && onSelect(pet)}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: 10,
                  borderRadius: borderRadius.r10,
                  border: `1px solid ${colors.border}`,
                  background: colors.surfaceSecondaryStrong,
                  cursor: mapped ? 'pointer' : 'not-allowed',
                  opacity: mapped ? 1 : 0.55,
                  marginBottom: spacing.sm,
                  textAlign: 'left',
                }}
              >
                <PetAvatar
                  name={pet.name}
                  size={34}
                  src={target ? petAvatarUrlByFormId(target.family, target.form.formId) ?? undefined : undefined}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>
                    {pet.nickname ? `${pet.nickname}（${pet.name}）` : pet.name}
                    {pet.is_shiny ? ' ✨' : ''}
                    <span style={{ fontSize: 12, fontWeight: 400, color: colors.textSecondary }}> · Lv.{pet.level}</span>
                  </div>
                  <div style={{ fontSize: 12, color: colors.textSecondary }}>
                    {pet.nature_name ?? t('team_edit_not_selected')}
                    {pet.blood_name ? ` · ${pet.blood_name}` : ''}
                    {pet.skills.length > 0 ? ` · ${t('team_edit_skill')} ${pet.skills.length}/4` : ''}
                  </div>
                </div>
                {!mapped && (
                  <span style={{ fontSize: 11, color: colors.textTertiary, flexShrink: 0 }}>{t('team_edit_box_unmapped')}</span>
                )}
              </button>
            );
          })
        )}
      </div>
    </Modal>
  );
}
