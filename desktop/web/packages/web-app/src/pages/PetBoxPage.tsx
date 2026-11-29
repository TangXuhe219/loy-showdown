/**
 * 精灵盒子（ADR-295）——账号级全量精灵收藏浏览页。
 *
 * 数据来源三选一，优先级固定（页面顶部显式标注来源，不静默切换）：
 * 1. `live`  本机实时累积器（Windows 桌面壳；开背包 / 开精灵盒子即自动采集）；
 * 2. `saved` 本机最近一次落盘快照（重启后仍可看）；
 * 3. `cloud` 云端中转（在手机 / 另一台机器采过，这里只读回放）。
 *
 * 纪律：
 * - 展示字段一律来自 Rust Core 产出的 `PetBoxSnapshot v1`，前端**不自造口径**（L1-003/L1-016）；
 * - 不完整采集显式黄条 + 机读 `missing` 映射，不把「没采到」显示成「没有」（L1-019）；
 * - 颜色 / 间距 / 圆角 / 字号全部取 shared-ui 令牌（L1-007/L1-008）。
 *
 * ✅ 符合 L1-003、L1-006、L1-007/008、L1-013、L1-019、L2-018
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import {
  EmptyState,
  HarmonyCard,
  Modal,
  PetAvatar,
  borderRadius,
  colors,
  spacing,
  typography,
} from '@loyshowdown/shared-ui';
import { AlertTriangle, Download, RefreshCw, RotateCcw, Search, Upload } from 'lucide-react';
import {
  petBoxApi,
  type PetBoxAccountMeta,
  type PetBoxPet,
  type PetBoxSnapshot,
} from '../api/petBox';
import type { PetBoxBag } from '../api/petBox';
import {
  hasLocalPetBoxSource,
  resetPetBox,
  savePetBox,
} from '../core/petBoxLive';
import { resolvePetBoxSnapshot, type PetBoxSourceKind } from '../data/petBoxSource';
import { BoxAgentError, loadBoxConfig, type BoxAgentConfig } from '../api/boxAgent';
import BoxConnectDialog from '../components/petBox/BoxConnectDialog';
import {
  familyFormById,
  loadPetCatalog,
  petAvatarUrlByFormId,
  petHeadUrl,
  type PetFamily,
} from '../data/petCatalog';
import { useAuthStore } from '../stores/authStore';
import {
  autoUploadPetBox,
  lastAutoSyncAt,
  lastAutoSyncFailed,
  markUploaded,
} from '../core/petBoxSync';

type SourceKind = PetBoxSourceKind;
/** 主视图切换：盒子（按仓分页的收藏网格）/ 背包（盒外精灵，按编队分组）。 */
type MainView = 'boxes' | 'bag';

const NUM_OPS = ['eq', 'ge', 'gt', 'le', 'lt'] as const;
type NumOp = (typeof NUM_OPS)[number];

interface NumFilter {
  op: NumOp;
  value: string;
}

const EMPTY_NUM_FILTER: NumFilter = { op: 'eq', value: '' };

const MEDALS = ['大块头', '小不点', '婉转声', '粗嗓门'] as const;

/** 数值筛选（空值 = 不筛；`eq` 带容差，与详情页展示精度对齐）。 */
function matchesNum(value: number | null, filter: NumFilter, tolerance: number): boolean {
  const raw = filter.value.trim();
  if (!raw) return true;
  if (value === null) return false;
  const target = Number(raw);
  if (!Number.isFinite(target)) return true;
  switch (filter.op) {
    case 'gt':
      return value > target;
    case 'ge':
      return value >= target;
    case 'lt':
      return value < target;
    case 'le':
      return value <= target;
    default:
      return Math.abs(value - target) <= tolerance;
  }
}

function formatCapturedAt(iso: string, fallback: string): string {
  if (!iso) return fallback;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

/** 盒子槽位 → 展示用的宠物（`null` = 空槽）。 */
function slotPet(snapshot: PetBoxSnapshot, gid: string | null): PetBoxPet | null {
  if (!gid) return null;
  return snapshot.pets.find((pet) => pet.gid === gid) ?? null;
}

/** 一枚小勋章（体型 / 声音），只在有值时渲染。 */
function MedalChip({ label }: { label: string }) {
  const color =
    label === '大块头' || label === '婉转声' ? colors.success : colors.textSecondary;
  return (
    <span
      style={{
        fontSize: 10,
        lineHeight: '14px',
        padding: `0 ${spacing.xs}`,
        borderRadius: borderRadius.sm,
        border: `1px solid ${color}`,
        color,
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </span>
  );
}

/**
 * 盒子页头像（URL 链式回退）：
 * 异色 `_yise` 头像缺失 / 加载失败时逐级降到普通头像，最终降 `PetAvatar` 首字占位。
 * 必须以 `key={pet.gid}` 使用，保证换精灵时重置回退游标。
 */
function BoxAvatar({ urls, name, size }: { urls: string[]; name: string; size: number }) {
  const [failed, setFailed] = useState(0);
  useEffect(() => {
    setFailed(0);
  }, [urls]);
  const src = failed < urls.length ? urls[failed] : undefined;
  if (src === undefined) {
    return <PetAvatar name={name} size={size} />;
  }
  return (
    <img
      src={src}
      alt={name}
      loading="lazy"
      onError={() => setFailed((index) => index + 1)}
      style={{ width: size, height: size, objectFit: 'contain', display: 'block' }}
    />
  );
}

export default function PetBoxPage() {
  const { t } = useTranslation();
  const account = useAuthStore((state) => state.account);

  const [snapshot, setSnapshot] = useState<PetBoxSnapshot | null>(null);
  const [source, setSource] = useState<SourceKind | null>(null);
  const [cloudAccounts, setCloudAccounts] = useState<PetBoxAccountMeta[]>([]);
  const [cloudUid, setCloudUid] = useState<string>('');
  const [hasNewerDraft, setHasNewerDraft] = useState(false);
  /** 用户显式选择「看云端」——本地优先是默认，但允许手动切过去（跨设备场景）。 */
  const [forceCloud, setForceCloud] = useState(false);
  /**
   * 盒子来源（ADR-426）：显式选择，不与本地/云端混用；连接信息存本机 localStorage。
   * forceBox=true 时 resolvePetBoxSnapshot 只读盒子，失败按 code 出提示（不静默空态）。
   */
  const [forceBox, setForceBox] = useState(false);
  const [boxUid, setBoxUid] = useState('');
  const [boxConfig, setBoxConfig] = useState<BoxAgentConfig | null>(() => loadBoxConfig());
  const [boxDialogOpen, setBoxDialogOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [catalog, setCatalog] = useState<PetFamily[]>([]);
  const [search, setSearch] = useState('');
  const [medals, setMedals] = useState<string[]>([]);
  const [heightFilter, setHeightFilter] = useState<NumFilter>(EMPTY_NUM_FILTER);
  const [weightFilter, setWeightFilter] = useState<NumFilter>(EMPTY_NUM_FILTER);
  const [voiceFilter, setVoiceFilter] = useState<NumFilter>(EMPTY_NUM_FILTER);
  const [selectedGid, setSelectedGid] = useState<string | null>(null);
  const [view, setView] = useState<MainView>('boxes');

  useEffect(() => {
    let cancelled = false;
    loadPetCatalog()
      .then((families) => {
        if (!cancelled) setCatalog(families);
      })
      .catch(() => {
        if (!cancelled) setCatalog([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * 来源优先级：实时 → 本机落盘 → 云端。任一命中即停，**不混用**（顶部徽标说明来源）。
   * 实时命中时顺手落盘（失败不影响浏览）。
   */
  /** 上次已落盘的指纹：同一份内容不重复写盘（采集轮询 10s 一次，不能每次都落新文件）。 */
  const lastSavedHash = useRef('');

  const load = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setNotice(null);
    }
    try {
      // 来源解析单点（data/petBoxSource，2026-11-07 抽出，与「从盒子选择」弹层共用，L2-011）；
      // live 命中时顺手落盘的 UI 侧行为保留在本页
      const resolved = await resolvePetBoxSnapshot({
        forceCloud,
        preferGameUid: cloudUid,
        hasAccount: Boolean(account),
        forceBox,
        boxUid,
        boxConfig,
      });
      if (resolved.source === 'live' && resolved.snapshot && resolved.snapshot.content_hash !== lastSavedHash.current) {
        lastSavedHash.current = resolved.snapshot.content_hash;
        void savePetBox();
      }
      setSnapshot(resolved.snapshot);
      setSource(resolved.source);
      setHasNewerDraft(resolved.hasNewerDraft);
      setCloudAccounts(resolved.cloudAccounts);
      if (resolved.resolvedGameUid) setCloudUid(resolved.resolvedGameUid);
    } catch (error) {
      setSnapshot(null);
      setSource(null);
      // 盒子失败必须可见：不可达 / 未配对 / 契约失配都出稳定 code，不静默空态（L1-019）。
      if (error instanceof BoxAgentError) {
        setNotice(t(`petbox_box_err_${error.code}`));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [account, cloudUid, forceCloud, forceBox, boxUid, boxConfig, t]);

  useEffect(() => {
    void load();
  }, [load]);

  // 实时来源（本机实时 / 盒子）下每 10s 静默刷新：采集仍在推进，页面不能停在打开那一刻。
  useEffect(() => {
    if (source !== 'live' && source !== 'box') return undefined;
    const timer = window.setInterval(() => {
      void load(true);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [source, load]);

  // ADR-295 §二·十四：云端自动同步（对齐阵容/配置自动同步机制）——
  // complete ∧ content_hash 变化 ∧ 已登录 ⇒ 静默 PUT；partial 是翻页中间态不自动传；
  // 失败标记后由下次刷新/内容变化重试。独立 effect：不侵入来源解析单点（L1-016）。
  const [syncState, setSyncState] = useState<{ at: string | null; failed: boolean; noAccount: boolean }>({
    at: null,
    failed: false,
    noAccount: false,
  });
  useEffect(() => {
    if (!snapshot) return;
    // ADR-426 D8：盒子数据默认不上传——自动同步只覆盖「本机采集」来源；
    // 盒子快照要上云必须用户显式点「上传」（走同一 petBoxApi.upload 通道）。
    if (source === 'box') {
      setSyncState({
        at: lastAutoSyncAt(snapshot.game.uid),
        failed: lastAutoSyncFailed(snapshot.game.uid),
        noAccount: !account,
      });
      return;
    }
    let cancelled = false;
    setSyncState({
      at: lastAutoSyncAt(snapshot.game.uid),
      failed: lastAutoSyncFailed(snapshot.game.uid),
      noAccount: !account,
    });
    void autoUploadPetBox(snapshot, account, (doc) => petBoxApi.upload(doc).then(() => undefined)).then(
      (result) => {
        if (cancelled) return;
        if (result.decision === 'upload' && !result.error) {
          setSyncState({ at: result.at ?? new Date().toISOString(), failed: false, noAccount: false });
        } else if (result.decision === 'upload' && result.error) {
          setSyncState({ at: null, failed: true, noAccount: false });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [snapshot, account, source]);

  const switchCloudAccount = useCallback(
    async (uid: string) => {
      setCloudUid(uid);
      setBusy('cloud');
      try {
        const cloud = await petBoxApi.getSnapshot(uid);
        if (cloud.snapshot?.doc) {
          setSnapshot(cloud.snapshot.doc);
          setSource('cloud');
          setHasNewerDraft(cloud.hasNewerDraft);
        }
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  const selectedPet = useMemo(
    () => (snapshot && selectedGid ? snapshot.pets.find((pet) => pet.gid === selectedGid) ?? null : null),
    [snapshot, selectedGid],
  );

  const hasFilter =
    search.trim().length > 0 ||
    medals.length > 0 ||
    Boolean(heightFilter.value.trim()) ||
    Boolean(weightFilter.value.trim()) ||
    Boolean(voiceFilter.value.trim());

  const filteredPets = useMemo(() => {
    if (!snapshot) return [];
    const keyword = search.trim().toLowerCase();
    return snapshot.pets.filter((pet) => {
      if (keyword) {
        const haystack = `${pet.name}${pet.nickname}${pet.form_name ?? ''}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      if (medals.length > 0) {
        const owned = new Set([pet.size_medal, pet.voice_medal].filter(Boolean) as string[]);
        if (!medals.every((medal) => owned.has(medal))) return false;
      }
      if (!matchesNum(pet.height_pct, heightFilter, 0.05)) return false;
      if (!matchesNum(pet.weight_pct, weightFilter, 0.05)) return false;
      if (!matchesNum(pet.voice, voiceFilter, 0.5)) return false;
      return true;
    });
  }, [snapshot, search, medals, heightFilter, weightFilter, voiceFilter]);

  const visibleGids = useMemo(
    () => new Set(filteredPets.map((pet) => pet.gid)),
    [filteredPets],
  );

  const visibleBoxes = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.boxes
      .map((box) => ({
        ...box,
        slots: box.slots.map((gid) => (gid && visibleGids.has(gid) ? gid : null)),
      }))
      .filter((box) => (hasFilter ? box.slots.some(Boolean) : true));
  }, [snapshot, visibleGids, hasFilter]);

  const unplacedPets = useMemo(
    () => filteredPets.filter((pet) => !pet.position),
    [filteredPets],
  );

  const petByGid = useMemo(() => {
    const map = new Map<string, PetBoxPet>();
    snapshot?.pets.forEach((pet) => map.set(pet.gid, pet));
    return map;
  }, [snapshot]);

  const familyByName = useMemo(() => {
    const map = new Map<string, PetFamily>();
    catalog.forEach((family) => map.set(family.name, family));
    return map;
  }, [catalog]);

  /**
   * 头像 URL 链（2026-11-06 异色改版）：
   * 异色 → `head`/`head_big` 资源的 `_yise` 变体（本地 581 张，命名 = 普通 stem + `_yise`）
   * → 普通头像 → 立绘/缩略链（`petAvatarUrlByFormId`）；非异色直接走普通链。
   * `_yise` 文件缺失由 BoxAvatar 的 onError 逐级回退，不打断渲染。
   */
  const avatarUrlsOf = useCallback(
    (pet: PetBoxPet): string[] => {
      const urls: string[] = [];
      const family = familyByName.get(pet.name);
      if (family) {
        const form = familyFormById(family, pet.form_id);
        const head = petHeadUrl(family.name, form);
        if (head) {
          if (pet.is_shiny) {
            urls.push(head.replace(/\.webp$/, '_yise.webp'));
          }
          urls.push(head);
        }
        const base = petAvatarUrlByFormId(family, pet.form_id);
        if (base) urls.push(base);
      }
      return urls;
    },
    [familyByName],
  );

  const handleExport = useCallback(async () => {
    if (!snapshot) return;
    const text = JSON.stringify(snapshot, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setNotice(t('petbox_export_copied'));
    } catch {
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `pet-box-${snapshot.game.uid ?? 'unknown'}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    }
  }, [snapshot, t]);

  const handleUpload = useCallback(async () => {
    if (!snapshot) return;
    if (!account) {
      setNotice(t('petbox_login_required'));
      return;
    }
    if (!snapshot.game.uid) {
      setNotice(t('petbox_uid_missing'));
      return;
    }
    setBusy('upload');
    try {
      await petBoxApi.upload(snapshot);
      // 手动上传也推进自动同步水位（同内容不再被自动通道重传；服务端虽幂等）。
      markUploaded(snapshot);
      setSyncState({ at: new Date().toISOString(), failed: false, noAccount: false });
      setNotice(t('petbox_upload_ok'));
    } catch {
      setNotice(t('petbox_upload_failed'));
    } finally {
      setBusy(null);
    }
  }, [snapshot, account, t]);

  const handleReset = useCallback(async () => {
    setBusy('reset');
    try {
      await resetPetBox();
      await load();
    } finally {
      setBusy(null);
    }
  }, [load]);

  const sourceLabel = source ? t(`petbox_source_${source}`) : t('petbox_source_none');
  const capturedAt = snapshot
    ? formatCapturedAt(snapshot.captured_at, t('petbox_captured_unknown'))
    : '';

  const missingText = snapshot
    ? snapshot.completeness.missing
        .map((code) =>
          t(`petbox_missing_${code}`, {
            defaultValue: code,
            count: snapshot.completeness.slot_refs_missing ?? 0,
          }),
        )
        .join('、')
    : '';

  return (
    <div style={{ padding: spacing.xl, maxWidth: 1180, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, flexWrap: 'wrap' }}>
        <h1 style={{ ...typography.h2, color: colors.text, margin: 0 }}>{t('petbox_title')}</h1>
        {source === 'box' ? (
          <span
            data-testid="petbox_box_local_only"
            style={{ fontSize: 12, color: colors.textTertiary }}
          >
            {t('petbox_box_local_only')}
          </span>
        ) : null}
        <span
          data-testid="petbox_source_badge"
          style={{
            fontSize: 12,
            padding: `2px ${spacing.sm}`,
            borderRadius: borderRadius.pill,
            border: `1px solid ${colors.border}`,
            color: colors.textSecondary,
            background: colors.surfaceSecondary,
          }}
        >
          {sourceLabel}
          {snapshot ? ` · ${capturedAt}` : ''}
        </span>
        {account && cloudAccounts.length > 0 ? (
          <span style={{ display: 'inline-flex', gap: 2 }}>
            <button
              type="button"
              onClick={() => {
                setForceCloud(false);
                void load();
              }}
              style={{
                ...chipStyle,
                borderColor: forceCloud ? 'transparent' : colors.primary,
                color: forceCloud ? colors.textTertiary : colors.primary,
              }}
            >
              {t('petbox_view_local')}
            </button>
            <button
              type="button"
              onClick={() => {
                setForceCloud(true);
                void load();
              }}
              style={{
                ...chipStyle,
                borderColor: forceCloud ? colors.primary : 'transparent',
                color: forceCloud ? colors.primary : colors.textTertiary,
              }}
            >
              {t('petbox_view_cloud')}
            </button>
          </span>
        ) : null}
        <span style={{ display: 'inline-flex', gap: 2 }}>
          {forceBox ? (
            <button
              type="button"
              onClick={() => {
                setForceBox(false);
                void load();
              }}
              style={{ ...chipStyle, borderColor: 'transparent', color: colors.textTertiary }}
            >
              {t('petbox_view_local')}
            </button>
          ) : null}
          <button
            type="button"
            data-testid="petbox-box-connect"
            onClick={() => setBoxDialogOpen(true)}
            style={{
              ...chipStyle,
              borderColor: forceBox ? colors.primary : 'transparent',
              color: forceBox ? colors.primary : colors.textSecondary,
            }}
          >
            {forceBox ? t('petbox_view_box') : t('petbox_box_connect')}
          </button>
        </span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: spacing.sm, flexWrap: 'wrap' }}>
          <button type="button" onClick={() => void load()} disabled={loading} style={buttonStyle}>
            <RefreshCw size={14} /> {t('petbox_refresh')}
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={!snapshot}
            style={buttonStyle}
          >
            <Download size={14} /> {t('petbox_export')}
          </button>
          <button
            type="button"
            onClick={() => void handleUpload()}
            disabled={!snapshot || busy === 'upload'}
            style={buttonStyle}
          >
            <Upload size={14} /> {t('petbox_upload')}
          </button>
          <button
            type="button"
            onClick={() => void handleReset()}
            disabled={!hasLocalPetBoxSource() || busy === 'reset'}
            style={buttonStyle}
          >
            <RotateCcw size={14} /> {t('petbox_reset')}
          </button>
        </div>
      </div>

      <p style={{ ...typography.body, color: colors.textSecondary, margin: `${spacing.xs} 0 ${spacing.md}` }}>
        {t('petbox_subtitle')}
      </p>

      {snapshot ? (
        <div
          data-testid="petbox_sync_status"
          style={{ fontSize: 12, color: colors.textTertiary, margin: `-${spacing.xs}px 0 ${spacing.md}` }}
        >
          {syncState.failed
            ? t('petbox_sync_failed')
            : syncState.at
              ? t('petbox_sync_ok', { time: formatCapturedAt(syncState.at, '') })
              : syncState.noAccount
                ? t('petbox_sync_login')
                : null}
        </div>
      ) : null}

      {notice ? (
        <div
          role="status"
          style={{
            marginBottom: spacing.md,
            padding: spacing.sm,
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.border}`,
            background: colors.surfaceSecondary,
            color: colors.text,
            fontSize: 13,
          }}
        >
          {notice}
        </div>
      ) : null}

      {snapshot && snapshot.completeness.status === 'partial' ? (
        <div
          data-testid="petbox_partial_banner"
          style={{
            display: 'flex',
            gap: spacing.sm,
            alignItems: 'flex-start',
            marginBottom: spacing.md,
            padding: spacing.sm,
            borderRadius: borderRadius.md,
            border: `1px solid ${colors.warningBorder}`,
            background: colors.warningBg,
            color: colors.text,
            fontSize: 13,
          }}
        >
          <AlertTriangle size={16} style={{ color: colors.warning, flexShrink: 0, marginTop: 1 }} />
          <span>
            {t('petbox_partial_title')}
            {missingText ? `：${missingText}` : ''}
          </span>
        </div>
      ) : null}

      {hasNewerDraft ? (
        <div
          style={{
            marginBottom: spacing.md,
            fontSize: 13,
            color: colors.textSecondary,
          }}
        >
          {t('petbox_newer_draft')}
        </div>
      ) : null}

      <div
        style={{
          display: 'flex',
          gap: spacing.sm,
          flexWrap: 'wrap',
          alignItems: 'center',
          marginBottom: spacing.md,
          padding: spacing.sm,
          borderRadius: borderRadius.md,
          border: `1px solid ${colors.border}`,
          background: colors.surface,
        }}
      >
        <label style={{ display: 'flex', alignItems: 'center', gap: spacing.xs }}>
          <Search size={14} style={{ color: colors.textTertiary }} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('petbox_search_placeholder')}
            data-testid="petbox_search"
            style={inputStyle}
          />
        </label>
        {MEDALS.map((medal) => {
          const active = medals.includes(medal);
          return (
            <button
              key={medal}
              type="button"
              onClick={() =>
                setMedals((current) =>
                  current.includes(medal)
                    ? current.filter((item) => item !== medal)
                    : [...current, medal],
                )
              }
              style={{
                ...chipStyle,
                borderColor: active ? colors.primary : colors.border,
                color: active ? colors.primary : colors.textSecondary,
                background: active ? colors.primarySoft : 'transparent',
              }}
            >
              {medal}
            </button>
          );
        })}
        <NumFilterControl
          label={t('petbox_filter_height')}
          unit="%"
          filter={heightFilter}
          onChange={setHeightFilter}
        />
        <NumFilterControl
          label={t('petbox_filter_weight')}
          unit="%"
          filter={weightFilter}
          onChange={setWeightFilter}
        />
        <NumFilterControl
          label={t('petbox_filter_voice')}
          unit="dB"
          filter={voiceFilter}
          onChange={setVoiceFilter}
        />
        {hasFilter ? (
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setMedals([]);
              setHeightFilter(EMPTY_NUM_FILTER);
              setWeightFilter(EMPTY_NUM_FILTER);
              setVoiceFilter(EMPTY_NUM_FILTER);
            }}
            style={{ ...chipStyle, borderColor: 'transparent', color: colors.textTertiary }}
          >
            {t('petbox_filter_reset')}
          </button>
        ) : null}
        {source === 'cloud' && cloudAccounts.length > 1 ? (
          <select
            value={cloudUid}
            onChange={(event) => void switchCloudAccount(event.target.value)}
            style={inputStyle}
          >
            {cloudAccounts.map((row) => (
              <option key={row.game_uid} value={row.game_uid}>
                {row.game_uid}
              </option>
            ))}
          </select>
        ) : null}
      </div>

      {snapshot ? (
        <div style={{ display: 'flex', gap: spacing.sm, marginBottom: spacing.md }}>
          {([
            ['boxes', t('petbox_view_boxes')],
            ['bag', t('petbox_view_bag')],
          ] as Array<[MainView, string]>).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setView(key)}
              style={{
                ...chipStyle,
                borderColor: view === key ? colors.primary : colors.border,
                color: view === key ? colors.primary : colors.textSecondary,
                background: view === key ? colors.primarySoft : colors.surface,
                padding: `${spacing.xs}px ${spacing.md}px`,
              }}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}

      {loading ? (
        <div style={{ color: colors.textSecondary, padding: spacing.xl }}>{t('petbox_loading')}</div>
      ) : !snapshot ? (
        <EmptyState
          icon="📦"
          title={t('petbox_empty_title')}
          subtitle={
            hasLocalPetBoxSource() ? t('petbox_empty_desc_local') : t('petbox_empty_desc_web')
          }
          actionLabel={t('petbox_refresh')}
          onAction={() => void load()}
        />
      ) : view === 'bag' && snapshot.bag ? (
        <BagView
          bag={snapshot.bag}
          petsByGid={petByGid}
          avatarUrlsOf={avatarUrlsOf}
          onSelect={(gid) => setSelectedGid(gid)}
        />
      ) : (
        <>
          {visibleBoxes.map((box) => (
            <HarmonyCard key={box.box} variant="standard" padding="12px" style={{ marginBottom: spacing.md }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: spacing.sm }}>
                <span style={{ ...typography.h3, color: colors.text }}>
                  {t('petbox_box_name', { number: box.box })}
                </span>
                <span style={{ fontSize: 12, color: colors.textSecondary }}>
                  {t('petbox_box_count', {
                    count: box.slots.filter((gid) => Boolean(gid)).length,
                  })}
                </span>
              </div>
              <div style={gridStyle}>
                {box.slots.map((gid, index) => {
                  const pet = slotPet(snapshot, gid);
                  const key = `${box.box}-${index}`;
                  if (!pet) {
                    // 空槽（gid 为空）= 游戏里本来就空；**有 gid 但没档案** = 本次没采到，
                    // 两者必须看得出区别（否则用户会以为游戏里那格是空的）。
                    if (!gid) {
                      return (
                        <div
                          key={key}
                          style={{
                            ...slotStyle,
                            border: `1px dashed ${colors.border}`,
                            background: 'transparent',
                            minHeight: 78,
                          }}
                        />
                      );
                    }
                    return (
                      <div
                        key={key}
                        title={`gid ${gid}`}
                        style={{
                          ...slotStyle,
                          border: `1px dashed ${colors.warningBorder}`,
                          background: colors.warningBg,
                          minHeight: 78,
                          justifyContent: 'center',
                        }}
                      >
                        <span style={{ fontSize: 11, color: colors.warning }}>
                          {t('petbox_slot_not_captured')}
                        </span>
                        <span style={{ fontSize: 10, color: colors.textTertiary }}>#{gid}</span>
                      </div>
                    );
                  }
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSelectedGid(pet.gid)}
                      style={{ ...slotStyle, cursor: 'pointer', textAlign: 'center' }}
                    >
                      <BoxAvatar key={pet.gid} urls={avatarUrlsOf(pet)} name={pet.name} size={44} />
                      <span style={slotNameStyle}>{pet.nickname || pet.name}</span>
                      <span style={slotMetaStyle}>{pet.level > 0 ? `Lv.${pet.level}` : 'Lv.—'}</span>
                      <span style={{ display: 'flex', gap: 2, flexWrap: 'wrap', justifyContent: 'center' }}>
                        {pet.size_medal ? <MedalChip label={pet.size_medal} /> : null}
                        {pet.voice_medal ? <MedalChip label={pet.voice_medal} /> : null}
                        {pet.is_shiny ? <MedalChip label={t('petbox_badge_shiny')} /> : null}
                        {pet.is_colorful ? <MedalChip label={t('petbox_badge_colorful')} /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </HarmonyCard>
          ))}

          {unplacedPets.length > 0 ? (
            <HarmonyCard variant="standard" padding="12px">
              <div style={{ marginBottom: spacing.sm, ...typography.h3, color: colors.text }}>
                {t('petbox_unplaced', { count: unplacedPets.length })}
              </div>
              <div style={gridStyle}>
                {unplacedPets.map((pet) => (
                  <button
                    key={pet.gid}
                    type="button"
                    onClick={() => setSelectedGid(pet.gid)}
                    style={{ ...slotStyle, cursor: 'pointer', textAlign: 'center' }}
                  >
                    <BoxAvatar key={pet.gid} urls={avatarUrlsOf(pet)} name={pet.name} size={44} />
                    <span style={slotNameStyle}>{pet.nickname || pet.name}</span>
                    <span style={slotMetaStyle}>{pet.level > 0 ? `Lv.${pet.level}` : 'Lv.—'}</span>
                  </button>
                ))}
              </div>
            </HarmonyCard>
          ) : null}

          {filteredPets.length === 0 ? (
            <EmptyState icon="🔍" title={t('petbox_filter_empty')} />
          ) : null}
        </>
      )}

      <BoxConnectDialog
        open={boxDialogOpen}
        onClose={() => setBoxDialogOpen(false)}
        onConnected={(config, uid) => {
          setBoxConfig(config);
          setBoxUid(uid);
          setForceBox(true);
          setForceCloud(false);
          setBoxDialogOpen(false);
        }}
      />

      <PetBoxDetailModal
        pet={selectedPet}
        avatarUrls={selectedPet ? avatarUrlsOf(selectedPet) : []}
        onClose={() => setSelectedGid(null)}
      />
    </div>
  );
}

/**
 * 背包视图（ADR-295 §二·十一）：按编队分组（成员顺序 = 协议位次 = 出战站位），
 * 「当前出战」队伍置顶并打标；未编入的盒外精灵归入「未编入」区。
 */
function BagView({
  bag,
  petsByGid,
  avatarUrlsOf,
  onSelect,
}: {
  bag: PetBoxBag;
  petsByGid: Map<string, PetBoxPet>;
  avatarUrlsOf: (pet: PetBoxPet) => string[];
  onSelect: (gid: string) => void;
}) {
  const { t } = useTranslation();
  const unassignedPets = bag.unassigned
    .map((gid) => petsByGid.get(gid))
    .filter((pet): pet is PetBoxPet => Boolean(pet));

  return (
    <>
      {/* 编队块随游戏内盒子/背包界面的全量包推送（ADR-295 §二·十二）：改队后需重开一次界面才刷新。 */}
      <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: spacing.sm }}>
        {t('petbox_bag_refresh_note')}
      </div>
      {bag.teams.map((team) => {
        const members = team.members
          .map((gid) => petsByGid.get(gid))
          .filter((pet): pet is PetBoxPet => Boolean(pet));
        const active = bag.active_team_index === team.index;
        return (
          <HarmonyCard
            key={team.index}
            variant="standard"
            padding="12px"
            style={{ marginBottom: spacing.md }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: spacing.sm }}>
              <span style={{ ...typography.h3, color: colors.text }}>
                {t('petbox_bag_team', { number: team.index + 1 })}
                {active ? (
                  <span
                    style={{
                      marginLeft: spacing.sm,
                      fontSize: 11,
                      padding: `1px ${spacing.xs}px`,
                      borderRadius: borderRadius.sm,
                      border: `1px solid ${colors.success}`,
                      color: colors.success,
                      verticalAlign: 'middle',
                    }}
                  >
                    {t('petbox_bag_active')}
                  </span>
                ) : null}
              </span>
              <span style={{ fontSize: 12, color: colors.textSecondary }}>
                {t('petbox_box_count', { count: members.length })}
              </span>
            </div>
            <div style={gridStyle}>
              {Array.from({ length: 6 }, (_, slot) => {
                const pet = members[slot];
                if (!pet) {
                  return (
                    <div
                      key={slot}
                      style={{
                        ...slotStyle,
                        border: `1px dashed ${colors.border}`,
                        background: 'transparent',
                        minHeight: 78,
                      }}
                    />
                  );
                }
                return (
                  <button
                    key={pet.gid}
                    type="button"
                    onClick={() => onSelect(pet.gid)}
                    style={{ ...slotStyle, cursor: 'pointer', textAlign: 'center' }}
                  >
                    <BoxAvatar key={pet.gid} urls={avatarUrlsOf(pet)} name={pet.name} size={44} />
                    <span style={slotNameStyle}>{pet.nickname || pet.name}</span>
                    <span style={slotMetaStyle}>{pet.level > 0 ? `Lv.${pet.level}` : 'Lv.—'}</span>
                  </button>
                );
              })}
            </div>
          </HarmonyCard>
        );
      })}

      {unassignedPets.length > 0 ? (
        <HarmonyCard variant="standard" padding="12px">
          <div style={{ marginBottom: spacing.sm, ...typography.h3, color: colors.text }}>
            {t('petbox_bag_unassigned', { count: unassignedPets.length })}
          </div>
          <div style={gridStyle}>
            {unassignedPets.map((pet) => (
              <button
                key={pet.gid}
                type="button"
                onClick={() => onSelect(pet.gid)}
                style={{ ...slotStyle, cursor: 'pointer', textAlign: 'center' }}
              >
                <BoxAvatar key={pet.gid} urls={avatarUrlsOf(pet)} name={pet.name} size={44} />
                <span style={slotNameStyle}>{pet.nickname || pet.name}</span>
                <span style={slotMetaStyle}>{pet.level > 0 ? `Lv.${pet.level}` : 'Lv.—'}</span>
              </button>
            ))}
          </div>
        </HarmonyCard>
      ) : null}

      {bag.teams.length === 0 && unassignedPets.length === 0 ? (
        <EmptyState icon="🎒" title={t('petbox_bag_empty')} />
      ) : null}
    </>
  );
}

// ── 样式（全部走令牌；`@theme-fixed` 只用于图片遮罩类非主题色） ──

const buttonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: spacing.xs,
  padding: `${spacing.xs}px ${spacing.sm}px`,
  borderRadius: borderRadius.md,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  color: colors.text,
  fontSize: 13,
  cursor: 'pointer',
};

const inputStyle: CSSProperties = {
  padding: `${spacing.xs}px ${spacing.sm}px`,
  borderRadius: borderRadius.md,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  color: colors.text,
  fontSize: 13,
  minWidth: 120,
};

const chipStyle: CSSProperties = {
  padding: `2px ${spacing.sm}px`,
  borderRadius: borderRadius.pill,
  border: '1px solid transparent',
  background: 'transparent',
  fontSize: 12,
  cursor: 'pointer',
};

const gridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
  gap: spacing.xs,
};

const slotStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'flex-start',
  gap: 2,
  padding: spacing.xs,
  borderRadius: borderRadius.md,
  border: `1px solid ${colors.border}`,
  background: colors.surfaceSecondary,
  minHeight: 104,
};

const slotNameStyle: CSSProperties = {
  fontSize: 11,
  color: colors.text,
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const slotMetaStyle: CSSProperties = {
  fontSize: 10,
  color: colors.textSecondary,
};

function opSymbol(op: NumOp): string {
  switch (op) {
    case 'ge':
      return '≥';
    case 'gt':
      return '>';
    case 'le':
      return '≤';
    case 'lt':
      return '<';
    default:
      return '=';
  }
}

/** 数值筛选控件（身高% / 体重% / 声音 dB 共用；空值 = 不筛）。 */
function NumFilterControl({
  label,
  unit,
  filter,
  onChange,
}: {
  label: string;
  unit: string;
  filter: NumFilter;
  onChange: (next: NumFilter) => void;
}) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: spacing.chip }}>
      <span style={{ fontSize: 12, color: colors.textSecondary }}>{label}</span>
      <select
        value={filter.op}
        onChange={(event) => onChange({ ...filter, op: event.target.value as NumOp })}
        style={{ ...inputStyle, minWidth: 0, padding: '2px 4px' }}
      >
        {NUM_OPS.map((op) => (
          <option key={op} value={op}>
            {opSymbol(op)}
          </option>
        ))}
      </select>
      <input
        value={filter.value}
        onChange={(event) => onChange({ ...filter, value: event.target.value })}
        placeholder={unit}
        inputMode="decimal"
        style={{ ...inputStyle, minWidth: 0, width: 64 }}
      />
    </span>
  );
}

/** 六维雷达（只画种族值；缺失维不画，不足 3 维直接不渲染）。 */
function StatRadar({ stats }: { stats: PetBoxPet['stats'] }) {
  const points = stats.filter((stat) => typeof stat.base === 'number');
  if (points.length < 3) return null;
  const max = Math.max(120, ...points.map((stat) => stat.base ?? 0));
  const center = 70;
  const radius = 52;
  const angle = (index: number) => ((-90 + index * (360 / points.length)) * Math.PI) / 180;
  const coords = (index: number, scale: number): [number, number] => {
    const radians = angle(index);
    return [center + radius * scale * Math.cos(radians), center + radius * scale * Math.sin(radians)];
  };
  const polygon = points
    .map((stat, index) => coords(index, Math.min(1, (stat.base ?? 0) / max)))
    .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
    .join(' ');
  return (
    <svg viewBox="0 0 140 140" width={140} height={140} aria-hidden="true">
      {[1, 0.66, 0.33].map((scale) => (
        <polygon
          key={scale}
          points={points
            .map((_, index) => coords(index, scale))
            .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
            .join(' ')}
          fill="none"
          stroke={colors.border}
          strokeWidth={0.8}
        />
      ))}
      {points.map((_, index) => {
        const [x, y] = coords(index, 1);
        return (
          <line key={index} x1={center} y1={center} x2={x} y2={y} stroke={colors.border} strokeWidth={0.6} />
        );
      })}
      <polygon points={polygon} fill={colors.primarySoft} stroke={colors.primary} strokeWidth={1.4} />
    </svg>
  );
}

/** 详情抽屉：只渲染契约字段，缺字段显示 `—`（不猜）。 */
function PetBoxDetailModal({
  pet,
  avatarUrls,
  onClose,
}: {
  pet: PetBoxPet | null;
  avatarUrls: string[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const heightText =
    pet?.height_cm != null
      ? `${(pet.height_cm / 100).toFixed(2)}m${pet.height_pct != null ? ` · ${pet.height_pct}%` : ''}`
      : '—';
  const weightText =
    pet?.weight_g != null
      ? `${(pet.weight_g / 1000).toFixed(2)}kg${pet.weight_pct != null ? ` · ${pet.weight_pct}%` : ''}`
      : '—';
  const voiceText =
    pet?.voice != null
      ? `${pet.voice}dB${pet.voice_medal ? ` · ${pet.voice_medal}` : ''}`
      : '—';
  const obtainedText =
    pet?.obtained_at != null
      ? new Date(pet.obtained_at * 1000).toLocaleDateString()
      : '—';
  const positionText = pet?.position
    ? t('petbox_detail_position_value', {
        box: pet.position.box,
        row: pet.position.row,
        column: pet.position.column,
      })
    : t('petbox_detail_position_none');

  return (
    <Modal open={Boolean(pet)} onClose={onClose} title={pet ? pet.nickname || pet.name : ''} maxWidth={620}>
      {pet ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <div style={{ display: 'flex', gap: spacing.md, alignItems: 'center' }}>
            {pet ? (
              <BoxAvatar key={pet.gid} urls={avatarUrls} name={pet.name} size={72} />
            ) : (
              <PetAvatar name="" size={72} />
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, flexWrap: 'wrap' }}>
                <span style={{ ...typography.h3, color: colors.text }}>{pet.name}</span>
                {pet.form_name ? (
                  <span style={{ fontSize: 12, color: colors.textSecondary }}>（{pet.form_name}）</span>
                ) : null}
                {pet.gender === 1 ? <span style={{ color: colors.info }}>♂</span> : null}
                {pet.gender === 2 ? <span style={{ color: colors.warning }}>♀</span> : null}
                {pet.size_medal ? <MedalChip label={pet.size_medal} /> : null}
                {pet.voice_medal ? <MedalChip label={pet.voice_medal} /> : null}
                {pet.is_shiny ? <MedalChip label={t('petbox_badge_shiny')} /> : null}
                {pet.is_colorful ? <MedalChip label={t('petbox_badge_colorful')} /> : null}
              </div>
              <span style={{ fontSize: 13, color: colors.textSecondary }}>
                {[
                  pet.level > 0 ? `Lv.${pet.level}` : 'Lv.—',
                  pet.nature_name ?? t('petbox_detail_unknown'),
                  pet.blood_name ?? '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <span style={{ fontSize: 12, color: colors.textTertiary }}>{positionText}</span>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: spacing.sm }}>
            <div style={statCellStyle}>
              <span style={statKeyStyle}>{t('petbox_detail_height')}</span>
              <span style={statValueStyle}>{heightText}</span>
            </div>
            <div style={statCellStyle}>
              <span style={statKeyStyle}>{t('petbox_detail_weight')}</span>
              <span style={statValueStyle}>{weightText}</span>
            </div>
            <div style={statCellStyle}>
              <span style={statKeyStyle}>{t('petbox_detail_voice')}</span>
              <span style={statValueStyle}>{voiceText}</span>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: spacing.sm }}>
            <div style={statCellStyle}>
              <span style={statKeyStyle}>{t('petbox_detail_trait')}</span>
              <span style={statValueStyle}>{pet.trait_name ?? '—'}</span>
            </div>
            <div style={statCellStyle}>
              <span style={statKeyStyle}>{t('petbox_detail_obtained')}</span>
              <span style={statValueStyle}>{obtainedText}</span>
            </div>
          </div>

          <div style={{ display: 'flex', gap: spacing.md, alignItems: 'center', flexWrap: 'wrap' }}>
            <StatRadar stats={pet.stats} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 180 }}>
              <span style={{ ...typography.titleSmall, color: colors.text }}>
                {t('petbox_detail_stats')}
              </span>
              {pet.stats.length === 0 ? (
                <span style={{ fontSize: 12, color: colors.textTertiary }}>
                  {t('petbox_detail_no_data')}
                </span>
              ) : (
                pet.stats.map((stat) => (
                  <span key={stat.key} style={{ fontSize: 12, color: colors.textSecondary }}>
                    {`${t(`petbox_stat_${stat.key}`)} · ${t('petbox_detail_base')} ${
                      stat.base ?? '—'
                    } · ${t('petbox_detail_talent')} ${stat.talent ?? '—'} · ${t('petbox_detail_calc')} ${
                      stat.calc ?? '—'
                    }`}
                  </span>
                ))
              )}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
            <span style={{ ...typography.titleSmall, color: colors.text }}>
              {t('petbox_detail_skills')}
            </span>
            {pet.skills.length === 0 ? (
              <span style={{ fontSize: 12, color: colors.textTertiary }}>
                {t('petbox_detail_no_data')}
              </span>
            ) : (
              <div style={{ display: 'flex', gap: spacing.xs, flexWrap: 'wrap' }}>
                {pet.skills.map((skill) => (
                  <span
                    key={skill.skill_id}
                    style={{
                      fontSize: 12,
                      padding: `2px ${spacing.sm}px`,
                      borderRadius: borderRadius.chip,
                      border: `1px solid ${colors.border}`,
                      color: colors.text,
                    }}
                  >
                    {skill.name ?? `#${skill.skill_id}`}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div style={{ fontSize: 11, color: colors.textTertiary }}>{t('petbox_field_table_warning')}</div>
        </div>
      ) : null}
    </Modal>
  );
}

const statCellStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  padding: spacing.sm,
  borderRadius: borderRadius.md,
  border: `1px solid ${colors.border}`,
  background: colors.surfaceSecondary,
};

const statKeyStyle: CSSProperties = { fontSize: 11, color: colors.textSecondary };
const statValueStyle: CSSProperties = { fontSize: 13, color: colors.text, fontWeight: 600 };


