/**
 * 模型管理页（E-24 档案列表 / E-26 删除 + 设默认 / E-33 加载·空·错误态 / E-34 空态引导
 * / E-32 存量导入引导）
 *
 * 双入口共用（规范 §六）：① 会话处「模型选择弹层」底部固定的「管理模型」按钮；
 * ② 设置页的「模型管理」入口（E-23）。二者均路由到本页（`/ai-assistant/models`）。
 *
 * 页面负责**写操作的编排**（确认弹窗 / toast / 忙标记），子组件只做展示与回调上报，
 * 避免每个卡片各写一套失败提示。
 *
 * E-32 存量导入：旧版本留存于 localStorage 的明文 Key / 协议 / 模型 / 端点由 store 读出为
 * `legacyDraft`（见 `stores/aiLegacyConfig.ts`）。本页据此出引导条 → 点「导入为档案」打开
 * **预填表单** → 保存成功后 `clearLegacyDraft()` 释放内存中最后一份明文 Key。
 *
 * ✅ 符合 L1-005 / L1-014（状态经 store 容器，UI 只渲染）、L1-007/008（tokens）
 * ✅ 符合 AD-2 第 7 条（页面只消费服务端掩码，明文 Key 仅在表单内短暂存在；存量草稿为一次性例外）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, Sparkles, X } from 'lucide-react';
import {
  Button,
  ConfirmModal,
  EmptyState,
  SectionTitle,
  Skeleton,
  borderRadius,
  colors,
  spacing,
  tint,
  typography,
  useToast,
} from '@loyshowdown/shared-ui';
import type { AiModelProfileView } from '../api/aiAssistant';
import { useAiAssistantStore } from '../stores/aiAssistantStore';
import AiProfileCard from '../components/aiAssistant/AiProfileCard';
import AiProfileForm from '../components/aiAssistant/AiProfileForm';

/** 模型管理页（档案 CRUD 的唯一编排点）。 */
export default function AiModelProfilesPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const profiles = useAiAssistantStore((s) => s.profiles);
  const loading = useAiAssistantStore((s) => s.profilesLoading);
  const loadFailed = useAiAssistantStore((s) => s.profilesError);
  const loadProfiles = useAiAssistantStore((s) => s.loadProfiles);
  const updateProfile = useAiAssistantStore((s) => s.updateProfile);
  const deleteProfile = useAiAssistantStore((s) => s.deleteProfile);
  const legacyDraft = useAiAssistantStore((s) => s.legacyDraft);
  const clearLegacyDraft = useAiAssistantStore((s) => s.clearLegacyDraft);

  /** 表单弹窗：`editing === null` 即新建 */
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AiModelProfileView | null>(null);
  /** 本次弹窗是否为「存量导入」打开的（决定是否预填草稿、保存后是否清草稿） */
  const [importing, setImporting] = useState(false);
  /** 有写请求在途的档案 id（禁用全部卡片操作，避免并发改同一份数据） */
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AiModelProfileView | null>(null);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const openCreate = () => {
    setEditing(null);
    setImporting(false);
    setFormOpen(true);
  };

  const openEdit = (profile: AiModelProfileView) => {
    setEditing(profile);
    setImporting(false);
    setFormOpen(true);
  };

  /** 存量导入（E-32）：打开**预填**表单；是否真正预填由 `importing` 门控 */
  const openImport = () => {
    setEditing(null);
    setImporting(true);
    setFormOpen(true);
  };

  /** 关闭表单：顺带复位「导入」标记（下次打开不得残留上一次的预填意图） */
  const closeForm = () => {
    setFormOpen(false);
    setImporting(false);
  };

  /** 保存成功：导入来源时释放内存草稿（明文 Key 自此不再驻留） */
  const handleSaved = () => {
    if (importing) clearLegacyDraft();
    closeForm();
  };

  /** 设为全局默认（服务端只能置真；置真时同事务清掉原默认 ⇒ store 会重拉列表同步标记） */
  const handleSetDefault = (profile: AiModelProfileView) => {
    if (busyId) return;
    setBusyId(profile.id);
    void (async () => {
      try {
        await updateProfile(profile.id, { isDefault: true });
        toast(t('ai_model_profile_default_set'), 'success');
      } catch {
        toast(t('common_operation_failed'), 'error');
      } finally {
        setBusyId(null);
      }
    })();
  };

  /** 删除档案（二次确认后执行；服务端同事务解除会话绑定并接替默认档案） */
  const handleDelete = () => {
    const profile = deleteTarget;
    if (!profile) return;
    setDeleteTarget(null);
    setBusyId(profile.id);
    void (async () => {
      try {
        await deleteProfile(profile.id);
        toast(t('ai_model_profile_deleted'), 'success');
      } catch {
        toast(t('common_delete_failed'), 'error');
      } finally {
        setBusyId(null);
      }
    })();
  };

  const showLoading = loading && profiles.length === 0;
  const showError = !loading && loadFailed && profiles.length === 0;
  const showEmpty = !loading && !loadFailed && profiles.length === 0;

  return (
    <div style={{ padding: spacing.xl, maxWidth: 960, margin: '0 auto' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: spacing.sm,
          marginBottom: spacing.md,
        }}
      >
        <SectionTitle title={t('ai_model_manage_title')} />
        <Button
          size="sm"
          icon={<Plus size={14} />}
          onClick={openCreate}
          data-testid="ai_model_profile_new"
        >
          {t('ai_model_profile_new')}
        </Button>
      </div>

      {legacyDraft ? (
        <div
          data-testid="ai_legacy_import_banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: spacing.sm,
            padding: spacing.md,
            marginBottom: spacing.md,
            borderRadius: borderRadius.lg,
            border: `1px solid ${tint(colors.primary, 30)}`,
            background: tint(colors.primary, 8),
          }}
        >
          <Sparkles size={18} color={colors.primary} style={{ flexShrink: 0 }} />
          <div
            style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}
          >
            <span style={{ ...typography.bodySmall, color: colors.text }}>
              {t('ai_legacy_import_title')}
            </span>
            <span style={{ ...typography.caption, color: colors.textSecondary }}>
              {t('ai_legacy_import_desc')}
            </span>
          </div>
          <Button size="sm" onClick={openImport} data-testid="ai_legacy_import_action">
            {t('ai_legacy_import_action')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={clearLegacyDraft}
            aria-label={t('ai_legacy_import_dismiss')}
            data-testid="ai_legacy_import_dismiss"
          >
            <X size={14} />
          </Button>
        </div>
      ) : null}

      {showLoading ? (
        <div
          data-testid="ai_model_profiles_loading"
          style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}
        >
          {[0, 1].map((i) => (
            <Skeleton key={i} height={96} borderRadius={borderRadius.lg} />
          ))}
        </div>
      ) : showError ? (
        <EmptyState
          icon="⚠️"
          title={t('ai_model_profiles_load_failed')}
          subtitle={t('ai_model_profiles_load_failed_hint')}
          actionLabel={t('retry')}
          onAction={() => void loadProfiles()}
        />
      ) : showEmpty ? (
        <EmptyState
          icon="🧩"
          title={t('ai_model_profiles_empty_title')}
          subtitle={t('ai_model_profiles_empty_subtitle')}
          actionLabel={t('ai_model_profile_new')}
          onAction={openCreate}
        />
      ) : (
        <div
          data-testid="ai_model_profiles_list"
          style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}
        >
          {profiles.map((p) => (
            <AiProfileCard
              key={p.id}
              profile={p}
              busy={busyId !== null}
              onEdit={openEdit}
              onDelete={setDeleteTarget}
              onSetDefault={handleSetDefault}
            />
          ))}
        </div>
      )}

      <AiProfileForm
        open={formOpen}
        profile={editing}
        prefill={importing ? legacyDraft : null}
        onClose={closeForm}
        onSaved={handleSaved}
      />

      <ConfirmModal
        open={deleteTarget !== null}
        title={t('ai_model_profile_delete_title')}
        message={t('ai_model_profile_delete_desc', { name: deleteTarget?.name ?? '' })}
        confirmText={t('ai_action_delete')}
        cancelText={t('cancel')}
        onConfirm={handleDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
