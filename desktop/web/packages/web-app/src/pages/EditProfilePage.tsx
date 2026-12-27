/**
 * 编辑资料页（对齐 Flutter EditProfilePage）
 * - 用户名输入 + regex 校验（^[\w\u4e00-\u9fa5]{3,20}$，对齐 Flutter :46；仅变更时校验，输入即清错）
 * - 头像：点击选择图片（≤2MB 预检，canvas 缩至 256px JPEG）→ 即选即存本地并立即生效，
 *   登录态同时 POST /social/profiles/me/avatar 落库（ADR-049 AD-2 后该端点为**真实落库**，
 *   且是头像唯一写入口——原「仅回显 URL 不落库」注释已失效）
 *   （对齐 Flutter :221-278 点击即上传）
 * - 个性签名输入（100 字上限 + 字数统计）
 * - 隐私三项：粉丝列表可见 / 关注列表可见 / 主页可见性（对齐 Flutter :163-164）
 *   ADR-568（2026-12-27）：服务端 `update_profile` 已落三列（COALESCE，social.rs 核对）
 *   → 挂载时服务端回填本地 + 保存时下发，账号级换端一致（旧「仅本地」口径作废）
 * - G3-6：布局为四独立卡分区 用户名→头像→签名→隐私（SectionTitle，对齐 edit_profile_page.dart:149-166）
 * - 保存：本地持久化 + 登录时同步用户名到服务端（PATCH /social/profiles/me）
 *
 * 本地存储：隐私/头像落独立 key（本文件内 helper，导出供 UserProfilePage 读取头像）；
 * profileStore.ts 非本会话名下文件，未改动。
 * ✅ 符合 L1-003（数据存储 profileStore / authApi 收口） */
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Camera } from 'lucide-react';
import { colors, spacing, typography, HarmonyCard, SectionTitle, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { loadProfile, saveProfile } from '../data/profileStore';
import { safeStorage } from '../utils/safeStorage';
import { useAuthStore } from '../stores/authStore';
import { authApi } from '../api/auth';
import { socialApi } from '../api/social';
import { UserAvatar } from '../components/UserAvatar';

/** 用户名格式校验（与服务端注册规则一致：3-20 位字母/数字/下划线/中文；对齐 Flutter _kUsernameRegex） */
const USERNAME_REGEX = /^[\w\u4e00-\u9fa5]{3,20}$/;

/** 头像最大文件大小（2MB，对齐 Flutter _kAvatarMaxSize 服务端限制） */
const AVATAR_MAX_SIZE = 2 * 1024 * 1024;

/** 隐私设置（主页可见性取值对齐 Flutter 'public' | 'private'） */
export interface PrivacySettings {
  followersListVisible: boolean;
  followingListVisible: boolean;
  profileVisible: 'public' | 'private';
}

const PRIVACY_STORAGE_KEY = 'loy.profile.privacy.v1';
const AVATAR_STORAGE_KEY = 'loy.profile.avatar.v1';

const DEFAULT_PRIVACY: PrivacySettings = {
  followersListVisible: true,
  followingListVisible: true,
  profileVisible: 'public',
};

/** 读取本地隐私设置（无记录时返回全公开默认值） */
export function loadPrivacySettings(): PrivacySettings {
  try {
    const raw = localStorage.getItem(PRIVACY_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PRIVACY };
    const parsed = JSON.parse(raw) as Partial<PrivacySettings>;
    return {
      followersListVisible: parsed.followersListVisible ?? true,
      followingListVisible: parsed.followingListVisible ?? true,
      profileVisible: parsed.profileVisible === 'private' ? 'private' : 'public',
    };
  } catch {
    return { ...DEFAULT_PRIVACY };
  }
}

/** 读取本地头像（dataURL；未设置过返回 null） */
export function loadLocalAvatar(): string | null {
  try {
    return localStorage.getItem(AVATAR_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** 图片文件缩放为 256px JPEG dataURL（控制本地存储体积；失败时回退原图 dataURL） */
async function fileToScaledDataUrl(file: File): Promise<string> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('read failed'));
    reader.readAsDataURL(file);
  });
  try {
    const bitmap = await createImageBitmap(file);
    const max = 256;
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas unavailable');
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    return canvas.toDataURL('image/jpeg', 0.85);
  } catch {
    return rawDataUrl;
  }
}

/** 开关行（对齐 Flutter SwitchListTile：标题 + 动态副标题 + 开关） */
function SwitchRow({
  title,
  subtitle,
  checked,
  onChange,
  testId,
}: {
  title: string;
  subtitle: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  testId: string;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, padding: '12px 0' }}>
      <div style={{ flex: 1 }}>
        <div style={{ ...typography.body, color: colors.text }}>{title}</div>
        <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 2 }}>{subtitle}</div>
      </div>
      <button
        role="switch"
        aria-checked={checked}
        data-testid={testId}
        onClick={() => onChange(!checked)}
        style={{
          width: 44,
          height: 24,
          borderRadius: borderRadius.round,
          border: 'none',
          background: checked ? colors.primary : colors.surfaceSecondaryStrong,
          position: 'relative',
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 3,
            left: checked ? 23 : 3,
            width: 18,
            height: 18,
            borderRadius: '50%',
            background: colors.surface,
            transition: 'left 0.15s ease',
          }}
        />
      </button>
    </div>
  );
}

/** 编辑资料*/
export default function EditProfilePage() {
  const { toast } = useToast();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const setAccount = useAuthStore((s) => s.setAccount);
  const setAvatarUrl = useAuthStore((s) => s.setAvatarUrl);
  const initial = loadProfile();
  const [nickname, setNickname] = useState(initial.nickname);
  const [bio, setBio] = useState(initial.bio);
  const [saving, setSaving] = useState(false);
  // 匿名参与开关（DBT-PROTO-010）：服务端账号级设置（非本地），挂载时拉取当前态。
  // initialRef 记录「进入页面时的服务端值」，用于保存时的变更检测（与本地隐私三项不同源）。
  const [anonymous, setAnonymous] = useState<boolean>(false);
  const anonymousInitialRef = useRef<boolean>(false);
  // 用户名格式错误（保存时校验，输入即清除；对齐 Flutter _usernameError）
  const [usernameError, setUsernameError] = useState<string | null>(null);
  // 头像（本地 dataURL；即选即存，对齐 Flutter 点击上传立即生效）
  const [avatar, setAvatar] = useState<string | null>(() => loadLocalAvatar());
  // 隐私三项（对齐 Flutter _followersListVisible / _followingListVisible / _profileVisible）
  const [privacy, setPrivacy] = useState<PrivacySettings>(() => loadPrivacySettings());
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 挂载时拉服务端账号级设置（匿名开关 + 隐私三项 ADR-568）。
  useEffect(() => {
    if (!account) return;
    let cancelled = false;
    socialApi
      .getMyProfile()
      .then((p) => {
        if (cancelled) return;
        setAnonymous(p.is_anonymous);
        anonymousInitialRef.current = p.is_anonymous;
        // ADR-568：隐私三项账号级——服务端值回填本地镜像与页面状态（换端一致）。
        // 字段缺席（旧服务端）→ 对应项保持本地值；一次性迁移口径：旧版本只写本地的选择
        // 本就没能跨端，服务端值即账号级真相（本地镜像随之对齐，保存基线不误判为「已改」）。
        if (
          p.followers_list_visible !== undefined ||
          p.following_list_visible !== undefined ||
          p.profile_visible !== undefined
        ) {
          const local = loadPrivacySettings();
          const next: PrivacySettings = {
            followersListVisible:
              p.followers_list_visible !== undefined
                ? p.followers_list_visible !== 0
                : local.followersListVisible,
            followingListVisible:
              p.following_list_visible !== undefined
                ? p.following_list_visible !== 0
                : local.followingListVisible,
            profileVisible:
              p.profile_visible === 'private'
                ? 'private'
                : p.profile_visible === 'public'
                  ? 'public'
                  : local.profileVisible,
          };
          if (
            next.followersListVisible !== local.followersListVisible ||
            next.followingListVisible !== local.followingListVisible ||
            next.profileVisible !== local.profileVisible
          ) {
            safeStorage.setItem(PRIVACY_STORAGE_KEY, JSON.stringify(next));
            setPrivacy(next);
          }
        }
      })
      .catch(() => {}); // 拉取失败保持本地值；保存时按「相对初始值有变化」判定，不会误发
    return () => {
      cancelled = true;
    };
  }, [account]);

  /** 选择头像（≤2MB 预检 + 缩放；本地即选即存 + 登录态同步服务端，对齐 Flutter 点击即上传） */
  const handleAvatarPick = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > AVATAR_MAX_SIZE) {
      toast(t('edit_profile_avatar_too_large'), 'error');
      return;
    }
    let dataUrl: string;
    try {
      dataUrl = await fileToScaledDataUrl(file);
    } catch {
      toast(t('edit_profile_avatar_read_failed'), 'error');
      return;
    }
    // 本地先落（未登录链路的真值；登录态下亦作上传失败/离线的兜底，ProfilePage 读服务端优先）
    safeStorage.setItem(AVATAR_STORAGE_KEY, dataUrl);
    setAvatar(dataUrl);
    toast(t('edit_profile_avatar_updated'));
    // 登录态同步服务端（POST /social/profiles/me/avatar，ADR-049 AD-2 起真实落库、唯一写入口）。
    // 失败不阻塞本地即时生效，仅提示（避免静默 → 用户以为已跨端同步）
    if (account) {
      try {
        // 服务端返回带 cache-buster 版本号的 avatar_url（如 /api/social/avatars/u1?v=123），
        // 同步写入 authStore——各页面读全局状态即可立即看到新头像，不再等各自 getMyProfile 拉取
        // （2026-10 修复「编辑后其他页面显示旧头像」的前端状态同步层，L1-014）。
        const avatarUrl = await socialApi.uploadMyAvatar(dataUrl);
        setAvatarUrl(avatarUrl || null);
      } catch {
        toast(t('edit_profile_avatar_upload_failed'), 'error');
      }
    }
  };

  const handleSave = async () => {
    const finalNickname = nickname.trim() || t('edit_profile_unnamed_user');
    const finalBio = bio.trim().slice(0, 100); // 对齐 Flutter 100 字符上限

    // 用户名格式校验（仅变更时校验，规则与服务端注册一致；对齐 Flutter _handleSave）
    const hasNicknameChange = finalNickname !== initial.nickname;
    if (hasNicknameChange && !USERNAME_REGEX.test(finalNickname)) {
      setUsernameError(t('edit_profile_username_invalid'));
      return;
    }

    const initialPrivacy = loadPrivacySettings();
    const hasPrivacyChange =
      privacy.followersListVisible !== initialPrivacy.followersListVisible ||
      privacy.followingListVisible !== initialPrivacy.followingListVisible ||
      privacy.profileVisible !== initialPrivacy.profileVisible;
    // 匿名开关变更（相对服务端初始值；仅登录态会真正下发）
    const hasAnonymousChange = account !== null && anonymous !== anonymousInitialRef.current;
    if (!hasNicknameChange && finalBio === initial.bio && !hasPrivacyChange && !hasAnonymousChange) {
      toast(t('edit_profile_no_change'));
      return;
    }

    saveProfile({ nickname: finalNickname, bio: finalBio });
    if (hasPrivacyChange) {
      safeStorage.setItem(PRIVACY_STORAGE_KEY, JSON.stringify(privacy));
    }
    // 登录时同步用户名/匿名/隐私三项到服务端（失败不阻塞本地保存）
    if (account) {
      setSaving(true);
      try {
        await authApi.updateProfile({
          username: finalNickname,
          ...(hasAnonymousChange ? { isAnonymous: anonymous } : {}),
          // ADR-568：隐私三项变更即下发（服务端 COALESCE 落库，账号级换端一致）
          ...(hasPrivacyChange ? { privacy } : {}),
        });
        setAccount({ ...account, username: finalNickname });
        if (hasAnonymousChange) anonymousInitialRef.current = anonymous;
      } catch {
        toast(t('edit_profile_sync_failed'), 'error');
      } finally {
        setSaving(false);
      }
    }
    navigate('/profile');
  };

  return (
    <div style={{ padding: spacing.xl }}>
      <h1 data-testid="edit_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
        {t('edit_profile_title')}
      </h1>

      <div data-testid="edit_form" style={{ maxWidth: 560 }}>
        {/* G3-6：四独立卡分区 用户名→头像→签名→隐私（对齐 edit_profile_page.dart:149-166 SectionTitle 布局；功能零改动，纯结构调整） */}
        {/* 用户名 */}
        <SectionTitle title={t('edit_profile_username')} />
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <input
            data-testid="edit_nickname"
            type="text"
            value={nickname}
            onChange={(e) => {
              setNickname(e.target.value);
              if (usernameError) setUsernameError(null); // 输入即清除错误态（对齐 Flutter onChanged）
            }}
            placeholder={t('edit_profile_username_hint')}
            maxLength={20}
            style={{ ...inputStyle, ...(usernameError ? { borderColor: '#E5484D' } : null) }}
          />
          {usernameError ? (
            <div data-testid="edit_nickname_error" style={{ fontSize: 12, color: '#E5484D', marginTop: 4 }}>
              {usernameError}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 4 }}>{t('edit_profile_username_rule')}</div>
          )}
        </HarmonyCard>

        {/* 头像（对齐 Flutter _buildAvatarSection：点击更换 + 右下角相机角标 + 底部提示） */}
        <SectionTitle title={t('edit_profile_avatar')} />
        <HarmonyCard style={{ marginBottom: spacing.md, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <div
            role="button"
            tabIndex={0}
            data-testid="edit_avatar"
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            style={{ position: 'relative', cursor: 'pointer', width: 96, height: 96 }}
          >
            {/* 头像预览（本地即时值 → 服务端头像 → 首字符；渲染收敛于共享 UserAvatar） */}
            <UserAvatar
              name={account?.username || initial.nickname || '?'}
              url={avatar}
              size={96}
              fontSize={36}
            />
            <span
              style={{
                position: 'absolute',
                right: 0,
                bottom: 0,
                width: 28,
                height: 28,
                borderRadius: '50%',
                background: colors.primary,
                border: `2px solid ${colors.surface}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {/* 相机角标（会话AW：对齐 edit_profile_page.dart:266-270 Icons.camera_alt，替换例外 emoji，全站 lucide 体系） */}
              <Camera size={13} color="#FFFFFF" aria-hidden /> 
            </span>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            style={{ display: 'none' }}
            onChange={(e) => {
              handleAvatarPick(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: spacing.sm }}>{t('edit_profile_change_avatar_hint')}</div>
        </HarmonyCard>

        {/* 个性签名（100 字上限 + 字数统计） */}
        <SectionTitle title={t('edit_profile_signature')} />
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 4 }}>
            <span style={{ fontSize: 11, color: colors.textTertiary }}>{bio.length}/100</span>
          </div>
          <textarea
            data-testid="edit_bio"
            value={bio}
            onChange={(e) => setBio(e.target.value.slice(0, 100))}
            placeholder={t('edit_profile_signature_hint')}
            rows={3}
            style={{ ...inputStyle, resize: 'vertical' }}
          />
        </HarmonyCard>

        {/* 隐私三项（对齐 Flutter _buildPrivacySection；服务端仅落 username，本地持久化+记录缺口） */}
        <SectionTitle title={t('edit_profile_privacy_title')} />
        <HarmonyCard style={{ marginBottom: spacing.lg }}>
          <SwitchRow
            title={t('edit_profile_privacy_followers')}
            subtitle={privacy.followersListVisible ? t('edit_profile_privacy_followers_on') : t('edit_profile_privacy_followers_off')}
            checked={privacy.followersListVisible}
            onChange={(v) => setPrivacy((p) => ({ ...p, followersListVisible: v }))}
            testId="switch_followers"
          />
          <SwitchRow
            title={t('edit_profile_privacy_following')}
            subtitle={privacy.followingListVisible ? t('edit_profile_privacy_following_on') : t('edit_profile_privacy_following_off')}
            checked={privacy.followingListVisible}
            onChange={(v) => setPrivacy((p) => ({ ...p, followingListVisible: v }))}
            testId="switch_following"
          />
          {/* 主页可见性（对齐 Flutter SegmentedButton 公开/私密） */}
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, padding: '12px 0' }}>
            <div style={{ flex: 1 }}>
              <div style={{ ...typography.body, color: colors.text }}>{t('edit_profile_privacy_profile_visible')}</div>
              <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 2 }}>
                {privacy.profileVisible === 'public' ? t('edit_profile_privacy_public_hint') : t('edit_profile_privacy_private_hint')}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 2, padding: 3, borderRadius: borderRadius.r10, background: colors.surfaceSecondaryStrong, flexShrink: 0 }}>
              {(['public', 'private'] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setPrivacy((p) => ({ ...p, profileVisible: v }))}
                  style={{
                    padding: '4px 12px',
                    border: 'none',
                    borderRadius: borderRadius.md,
                    background: privacy.profileVisible === v ? colors.surface : 'transparent',
                    color: privacy.profileVisible === v ? colors.primary : colors.textSecondary,
                    fontSize: 12,
                    fontWeight: privacy.profileVisible === v ? 600 : 400,
                    cursor: 'pointer',
                  }}
                >
                  {v === 'public' ? t('edit_profile_privacy_public') : t('edit_profile_privacy_private')}
                </button>
              ))}
            </div>
          </div>
          {/* 匿名参与（DBT-PROTO-010）：服务端账号级设置，非本地存储——与上方三项不同源 */}
          <SwitchRow
            title={t('edit_profile_anonymous')}
            subtitle={anonymous ? t('edit_profile_anonymous_on') : t('edit_profile_anonymous_off')}
            checked={anonymous}
            onChange={setAnonymous}
            testId="switch_anonymous"
          />
          <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 4 }}>{t('edit_profile_privacy_local_note')}</div>
        </HarmonyCard>

        {/* 保存（对齐 Flutter AppBar 保存按钮） */}
        <button
          data-testid="edit_save"
          onClick={handleSave}
          disabled={saving}
          style={{
            width: '100%',
            padding: '14px 0',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: '#FFFFFF',
            fontSize: 16,
            fontWeight: 600,
            cursor: saving ? 'default' : 'pointer',
            opacity: saving ? 0.6 : 1,
          }}
        >
          {saving ? t('edit_profile_saving') : t('edit_profile_save')}
        </button>
      </div>
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '10px 12px',
  borderRadius: borderRadius.r10,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  fontSize: 14,
  color: colors.text,
  outline: 'none',
  boxSizing: 'border-box',
};
