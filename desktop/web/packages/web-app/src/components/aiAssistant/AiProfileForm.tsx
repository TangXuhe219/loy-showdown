/**
 * 模型档案表单（E-25 新建 / 编辑共用；E-26 设默认；E-28 思考档位能力标注）
 *
 * 职责边界（裁决 C / AD-2 第 7 条）：**本表单是客户端唯一持有明文 Key 的地方**，且只在
 * 「提交那一刻」持有——不写入 store、不落本地存储；因此连通性自检（E-13 能力迁移）也收敛在此，
 * 会话页不再有自检徽标。
 *
 * 编辑态 Key 语义（镜像服务端 `resolve_key_enc`）：留空 ⇒ 字段缺省 ⇒ **保留原 Key**；
 * 故编辑时 Key 非必填，但自检需要明文 Key ⇒ 未重填时禁用自检并说明原因（不假装能测）。
 *
 * ✅ 符合 L1-005/L1-014（状态在容器）、L1-007/008（tokens）、L1-018（档位折算由服务端持有）
 * ✅ 符合 BYOK R-2（无降级通道）/ R-3（Key 不回显、不持久化于客户端）
 */
import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  Button,
  Dropdown,
  Modal,
  borderRadius,
  colors,
  spacing,
  typography,
  useToast,
} from '@loyshowdown/shared-ui';
import { AiAssistantHttpError } from '../../api/aiAssistant';
import type { AiModelProfileView, AiProtocol, AiThinkingLevel } from '../../api/aiAssistant';
import {
  AI_PROFILE_NAME_MAX,
  useAiAssistantStore,
  type AiConnectivityOutcome,
} from '../../stores/aiAssistantStore';
import type { AiLegacyImportDraft } from '../../stores/aiLegacyConfig';
import { aiConnectivityTextKey, isTransientConnectivityIssue } from './aiErrorText';
import {
  PROTOCOL_DEFAULT_PATH,
  PROTOCOL_LABEL_KEY,
  PROTOCOL_ORDER,
  THINKING_LABEL_KEY,
  THINKING_LEVELS,
  supportsThinking,
} from './aiProfileMeta';

interface AiProfileFormProps {
  open: boolean;
  /** `null` = 新建；非 `null` = 编辑该档案 */
  profile: AiModelProfileView | null;
  /**
   * 存量导入预填（E-32）：仅新建态生效，把旧配置（协议 / 模型 / 端点 / 遗留明文 Key）填进表单，
   * 省去用户手抄。备注名旧配置里没有 ⇒ 仍由用户自填（服务端要求非空）。
   */
  prefill?: AiLegacyImportDraft | null;
  onClose: () => void;
  /** 保存成功回调（由页面负责关闭弹窗 / toast 之外的收尾） */
  onSaved: (view: AiModelProfileView) => void;
}

const fieldStyle: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '10px 12px',
  borderRadius: borderRadius.ctrl,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  color: colors.text,
  fontSize: typography.bodySmall.fontSize,
  fontFamily: 'inherit',
  outline: 'none',
};

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs, minWidth: 0 }}>
      <span style={{ ...typography.caption, color: colors.textSecondary }}>{label}</span>
      {children}
      {hint ? <span style={{ ...typography.caption, color: colors.textTertiary }}>{hint}</span> : null}
    </div>
  );
}

/**
 * 保存失败原因 → i18n 键（按服务端状态码分流）。
 *
 * 服务端语义（见 `api/aiAssistant.ts` 建档 / 改档契约）：
 * 400 字段非法（空 / 超 24 字）；404 路由缺失（后端版本过旧）；409 `name` 重名；503 主密钥未配置（部署未就绪）。
 * **401 不在此表内**——那是本站登录态问题、与档案配置无关，由调用方弹登录引导对话框承接（见 `handleSave`）。
 */
function saveErrorTextKey(e: unknown): string {
  // 浏览器层 fetch 失败（非 HTTP 响应）：断网 / 后端进程未启动，在客户端无法区分
  if (!(e instanceof AiAssistantHttpError)) return 'ai_error_network';
  switch (e.status) {
    case 400:
      return 'ai_profile_save_failed';
    case 404:
    case 503:
      return 'ai_connectivity_server_unavailable';
    case 409:
      return 'ai_profile_name_taken';
    default:
      return e.status >= 500 ? 'ai_connectivity_server_unavailable' : 'common_operation_failed';
  }
}

export default function AiProfileForm({
  open,
  profile,
  prefill,
  onClose,
  onSaved,
}: AiProfileFormProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const createProfile = useAiAssistantStore((s) => s.createProfile);
  const updateProfile = useAiAssistantStore((s) => s.updateProfile);
  const testConnectivity = useAiAssistantStore((s) => s.testConnectivity);

  const isEdit = profile !== null;
  const [name, setName] = useState('');
  const [protocol, setProtocol] = useState<AiProtocol>('openai_chat');
  const [model, setModel] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [keyInput, setKeyInput] = useState('');
  const [level, setLevel] = useState<AiThinkingLevel>('medium');
  const [isDefault, setIsDefault] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [outcome, setOutcome] = useState<AiConnectivityOutcome | null>(null);
  /** 401（本站登录态失效）时的登录引导对话框（保存失败不再折叠为「检查填写内容」） */
  const [loginGuideOpen, setLoginGuideOpen] = useState(false);

  // 每次打开都按目标档案重置（编辑其它档案时不得残留上一份输入）
  useEffect(() => {
    if (!open) return;
    setName(profile?.name ?? '');
    setProtocol(profile?.protocol ?? prefill?.protocol ?? 'openai_chat');
    setModel(profile?.model ?? prefill?.model ?? '');
    setEndpoint(profile?.endpoint ?? prefill?.endpoint ?? '');
    // 存量导入（E-32）：把遗留明文 Key 预填进表单；常规新建 / 编辑仍以留空起始
    setKeyInput(profile ? '' : (prefill?.key ?? ''));
    setLevel(profile?.thinkingLevel ?? 'medium');
    setIsDefault(profile?.isDefault ?? false);
    setSaving(false);
    setTesting(false);
    setOutcome(null);
    setLoginGuideOpen(false);
  }, [open, profile, prefill]);

  const trimmedKey = keyInput.trim();
  const canTest = Boolean(model.trim() && endpoint.trim() && trimmedKey);
  const canSubmit =
    Boolean(name.trim() && model.trim() && endpoint.trim()) && (isEdit || Boolean(trimmedKey));

  const handleTest = () => {
    if (!canTest || testing) return;
    setTesting(true);
    setOutcome(null);
    void testConnectivity({
      protocol,
      model: model.trim(),
      endpoint: endpoint.trim(),
      key: trimmedKey,
    }).then((result) => {
      setOutcome(result);
      setTesting(false);
    });
  };

  const handleSave = () => {
    if (!canSubmit || saving) return;
    setSaving(true);
    void (async () => {
      try {
        const base = {
          name: name.trim(),
          protocol,
          model: model.trim(),
          endpoint: endpoint.trim(),
          thinkingLevel: level,
        };
        const view =
          isEdit && profile
            ? await updateProfile(profile.id, {
                ...base,
                // 留空 ⇒ 缺省 ⇒ 服务端保留原 Key（不得传空串以免误清）
                ...(trimmedKey ? { key: trimmedKey } : {}),
                // `isDefault` 只能置真（服务端把 false 视为不改变）⇒ 仅在需要提升时携带
                ...(isDefault && !profile.isDefault ? { isDefault: true } : {}),
              })
            : await createProfile({ ...base, key: trimmedKey, isDefault });
        toast(t('ai_profile_saved'), 'success');
        onSaved(view);
      } catch (e) {
        // 401 = 本站登录态失效（与档案配置无关）⇒ 弹登录引导，避免误报「请检查填写内容」
        if (e instanceof AiAssistantHttpError && e.status === 401) {
          setLoginGuideOpen(true);
        } else {
          toast(t(saveErrorTextKey(e)), 'error');
        }
      } finally {
        setSaving(false);
      }
    })();
  };

  const outcomeColor = !outcome
    ? colors.textSecondary
    : outcome === 'ok'
      ? colors.success
      : isTransientConnectivityIssue(outcome)
        ? colors.warning
        : colors.error;

  // 401 登录引导优先展示：此时表单整体让位（组件仍挂载 ⇒ 已填内容不丢，取消后原样返回表单）
  if (open && loginGuideOpen) {
    return (
      <Modal
        open
        onClose={() => setLoginGuideOpen(false)}
        title={t('ai_profile_login_guide_title')}
        maxWidth={400}
        footer={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setLoginGuideOpen(false)}
              data-testid="ai_profile_login_guide_cancel"
            >
              {t('cancel')}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setLoginGuideOpen(false);
                navigate('/login');
              }}
              data-testid="ai_profile_login_guide_go"
            >
              {t('common_go_login')}
            </Button>
          </>
        }
      >
        <div
          data-testid="ai_profile_login_guide_body"
          style={{ ...typography.bodySmall, color: colors.textSecondary }}
        >
          {t('ai_profile_login_guide_body')}
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isEdit ? t('ai_profile_edit_title') : t('ai_profile_new_title')}
      maxWidth={520}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} data-testid="ai_profile_form_cancel">
            {t('cancel')}
          </Button>
          <Button
            size="sm"
            loading={saving}
            disabled={!canSubmit}
            onClick={handleSave}
            data-testid="ai_profile_form_save"
          >
            {t('ai_profile_save')}
          </Button>
        </>
      }
    >
      <div
        data-testid="ai_profile_form"
        style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}
      >
        <Field label={t('ai_profile_name')} hint={t('ai_profile_name_hint')}>
          <input
            value={name}
            maxLength={AI_PROFILE_NAME_MAX}
            placeholder={t('ai_profile_name_placeholder')}
            onChange={(e) => setName(e.target.value)}
            style={fieldStyle}
            data-testid="ai_profile_name_input"
          />
        </Field>

        <Field label={t('ai_protocol')} hint={t('ai_protocol_hint', { path: PROTOCOL_DEFAULT_PATH[protocol] })}>
          <Dropdown<AiProtocol>
            value={protocol}
            options={PROTOCOL_ORDER.map((p) => ({ value: p, label: t(PROTOCOL_LABEL_KEY[p]) }))}
            onChange={setProtocol}
            ariaLabel={t('ai_protocol')}
            testId="ai_profile_protocol"
          />
        </Field>

        <Field label={t('ai_model')} hint={t('ai_model_hint')}>
          <input
            value={model}
            placeholder={t('ai_model_placeholder')}
            onChange={(e) => setModel(e.target.value)}
            style={fieldStyle}
            data-testid="ai_profile_model_input"
          />
        </Field>

        <Field
          label={t('ai_endpoint')}
          hint={t('ai_endpoint_hint', { path: PROTOCOL_DEFAULT_PATH[protocol] })}
        >
          <input
            value={endpoint}
            placeholder={t('ai_endpoint_placeholder')}
            onChange={(e) => setEndpoint(e.target.value)}
            style={fieldStyle}
            data-testid="ai_profile_endpoint_input"
          />
        </Field>

        <Field
          label={t('ai_key')}
          hint={
            isEdit && profile
              ? t('ai_profile_key_keep_hint', { masked: profile.keyMasked })
              : t('ai_profile_key_note')
          }
        >
          <input
            type="password"
            value={keyInput}
            autoComplete="off"
            placeholder={isEdit ? t('ai_key_placeholder_saved') : t('ai_key_placeholder')}
            onChange={(e) => setKeyInput(e.target.value)}
            style={fieldStyle}
            data-testid="ai_profile_key_input"
          />
        </Field>

        <Field
          label={t('ai_profile_thinking')}
          hint={
            supportsThinking(protocol, endpoint)
              ? t('ai_profile_thinking_hint')
              : t('ai_profile_thinking_unsupported')
          }
        >
          <Dropdown<AiThinkingLevel>
            value={level}
            options={THINKING_LEVELS.map((l) => ({ value: l, label: t(THINKING_LABEL_KEY[l]) }))}
            onChange={setLevel}
            ariaLabel={t('ai_profile_thinking')}
            testId="ai_profile_thinking"
          />
        </Field>

        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: spacing.sm,
            ...typography.bodySmall,
            color: profile?.isDefault ? colors.textTertiary : colors.text,
          }}
        >
          <input
            type="checkbox"
            checked={isDefault}
            // 服务端 `isDefault` 只能置真 ⇒ 已是默认时不可在此取消（改由「设默认」转移）
            disabled={profile?.isDefault === true}
            onChange={(e) => setIsDefault(e.target.checked)}
            style={{ accentColor: colors.primary }}
            data-testid="ai_profile_default_checkbox"
          />
          {profile?.isDefault ? t('ai_profile_default_locked') : t('ai_profile_default_hint')}
        </label>

        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
          <Button
            variant="secondary"
            size="sm"
            loading={testing}
            disabled={!canTest}
            onClick={handleTest}
            data-testid="ai_profile_test"
          >
            {t('ai_connectivity_retest')}
          </Button>
          <span
            data-testid="ai_profile_test_result"
            style={{ ...typography.caption, color: outcomeColor, minWidth: 0 }}
          >
            {testing
              ? t('ai_connectivity_testing')
              : outcome
                ? t(aiConnectivityTextKey(outcome))
                : canTest
                  ? t('ai_connectivity_idle')
                  : t('ai_profile_test_requires_key')}
          </span>
        </div>
      </div>
    </Modal>
  );
}
