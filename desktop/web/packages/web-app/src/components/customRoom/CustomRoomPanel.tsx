/**
 * 自建房间面板（M2b · Web 对齐 Flutter CustomRoomBanner 浮窗形态的可复用面板）
 *
 * 2026-09-04 重构：原房间交互仅存在于独立页 `/custom-room`（开始匹配即跳页，
 * 与 Flutter「入口页内浮窗、不跳页」不一致）。本组件把「创建/加入 → 等待对手 →
 * 开始对战 → 移交对局」的完整状态机与 UI 抽为可复用面板，供两处挂载：
 * - HomePage「在线对战」卡内（mode=customRoom 时内嵌，不跳页 —— 对齐 Flutter 浮窗）
 * - `/custom-room` 直达页（保留深链，渲染同一面板，UI 与 Home 内嵌完全一致）
 *
 * 状态来源：customRoomStore（全局容器，L1-014；页面切换不丢失）
 * 对局移交：starting 后 setMatched 写入 onlineBattleStore，再 navigate('/online-battle')
 * 离开语义：正常离开（非 starting）发 DELETE /rooms/{id}/leave 防悬挂；对局移交后不 DELETE
 *   —— 内嵌场景卸载（切换模式/路由离开）由 unmount cleanup 兜底 leave（防悬挂）
 *
 * 实际实现效果（2026-10-26 用户拍板：房间模式不呈现选队）：
 * - 出战阵容唯一来源 = Showdown Hub 当前选中队伍（`initialTeamId`，与 AI 对战/在线匹配同口径）；
 *   面板只读展示队名，不再内嵌队伍列表（选择动作统一在 Hub）；
 * - 3v3 选秀房间（format=draft3v3）**无队伍门槛**：征召阶段现场配队，无队伍也能建房/加入；
 *   仅当 Hub 有选中队伍时附带 TeamSpec（服务端征召完成后会整体覆盖，不影响流程）；
 * - idle：「创建房间」/「加入房间」输入 6 位码；creating：🛎️ +「创建中...」；
 *   active：房间码大字 + 复制胶囊 + 对手状态 + 房主「开始对战」/ 客端等待文案 + 「离开房间」；
 * - starting：提示文案后移交在线对战页（3v3 移交征召页）；error：红字 + 关闭（复位回 idle 由宿主 onExit）；
 * - wrapCard=false（Home 内嵌）：不套 HarmonyCard，随宿主卡片宽度自适应。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（经 API/Store）、L1-013（网络 IO 收敛 API 层）、
 *    L2-011（避免页面级复制：Home 与 /custom-room 共享本面板）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, borderRadius } from '@loyshowdown/shared-ui';
import { loadTeams, type Team } from '../../data/teamStore';
import { loadLastSelectedTeamId } from '../../utils/selectedTeamMemory';
import { loadPetCatalog } from '../../data/petCatalog';
import { loadSkillCatalog } from '../../data/skillCatalog';
import { resonanceMagicName } from '../../data/lineupCodeService';
import { teamToServerSpec, type ServerTeamSpec } from '../../core/teamToServerSpec';
import { buildReadyPets } from '../../core/readyPetSynthesis';
import { freezeTeamCard } from '../../core/battleTeamCard';
import { createCustomRoom, joinRoomByCode, startRoom, leaveRoom, roomStatus, type RoomStatusResponse } from '../../api/rooms';
import { getAccessToken, useAuthStore } from '../../stores/authStore';
import { useCustomRoomStore } from '../../stores/customRoomStore';
import { useOnlineBattleStore } from '../../stores/onlineBattleStore';
import { markRoomBattleTransfer } from '../../data/battleKindMarker';
import { readFromClipboard } from '../../utils/clipboard';
import { checkWebUpdateBlocked } from '../../utils/webUpdateChecker';
import i18n from '../../i18n';
import OpponentChip from './OpponentChip';

/** 房间码格式（6 位数字，对齐 Android Regex("\\d{6}")） */
const ROOM_CODE_RE = /^\d{6}$/;

/** 玩家身份兜底文案（对齐 Android playerIdentity()：nickname → username → "玩家"） */
function playerNameOf(account: ReturnType<typeof useAuthStore.getState>['account'], player: ReturnType<typeof useAuthStore.getState>['player']): string {
  return player?.nickname || account?.username || i18n.t('msg_default_peer_nickname');
}

export interface CustomRoomPanelProps {
  /** 当前出战队伍 id（Showdown Hub 选中；与 AI/在线匹配同源）。缺省回退上次出战/首个可用队伍 */
  initialTeamId?: string | null;
  /** 对战格式（'singles66' 缺省 / 'draft3v3'；2026-10-15 房间同征召流程——
   *  draft3v3 房间 start 后进 /draft-live 征召而非直接对局；2026-10-26 起无队伍门槛）。 */
  format?: 'singles66' | 'draft3v3';
  /** 是否用 HarmonyCard 包装（/custom-room 直达页 true；Home 内嵌 false） */
  wrapCard?: boolean;
  /** 卡片最大宽度（wrapCard=true 生效，默认 560） */
  maxWidth?: number;
  /** 离开房间（离开按钮）后的宿主行为（Home 内嵌复位自身视图；直达页跳首页） */
  onExit?: () => void;
  /** 6v6 无出战阵容时的引导（Home 打开 Hub 选队弹窗，与「开始匹配」入口同口径） */
  onNeedTeam?: () => void;
}

/** 阶段卡片容器（wrapCard=false 时裸渲染，随宿主宽度自适应） */
function StageCard({
  wrapCard,
  maxWidth,
  marginTop,
  children,
}: {
  wrapCard: boolean;
  maxWidth: number;
  marginTop: number;
  children: React.ReactNode;
}) {
  if (!wrapCard) return <>{children}</>;
  return (
    <HarmonyCard style={{ maxWidth, margin: '0 auto', marginTop }}>{children}</HarmonyCard>
  );
}

export default function CustomRoomPanel({ initialTeamId, wrapCard = true, maxWidth = 560, onExit, format = 'singles66', onNeedTeam }: CustomRoomPanelProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  // ── 全局状态（房间 + 在线对战移交 + 登录） ──
  const { stage, error, isHost, roomId, playerId, roomCode, opponentName, opponentJoined, format: roomFormat } = useCustomRoomStore();
  // C6：对手头像 WS 通道真相源（evt_opponent_joined.opponent_avatar_url 经 onlineBattleStore
  // 透传；服务端未下发时为 null，胶囊回落首字母，与 HTTP 兜底同口径）
  const wsOpponentAvatarUrl = useOnlineBattleStore((s) => s.opponentAvatarUrl);
  const setLoading = useCustomRoomStore((s) => s.setLoading);
  const setActive = useCustomRoomStore((s) => s.setActive);
  const setError = useCustomRoomStore((s) => s.setError);
  const setStarting = useCustomRoomStore((s) => s.setStarting);
  const reset = useCustomRoomStore((s) => s.reset);
  const startPolling = useCustomRoomStore((s) => s.startPolling);
  const setMatched = useOnlineBattleStore((s) => s.setMatched);
  const account = useAuthStore((s) => s.account);
  const player = useAuthStore((s) => s.player);

  // ── 本地 UI 状态 ──
  const teams = useMemo(() => loadTeams(), []);
  /**
   * 出战队伍（2026-10-26 用户拍板）：唯一来源 = Hub 选中队伍（initialTeamId），
   * 本面板不再提供选队列表。直达页/深链缺省时按「上次出战 → 首个可用」静默回退，
   * 与 OnlineMatchmakingPage 同口径（选队动作统一在 Hub）。
   */
  const selectedTeam = useMemo(() => {
    const byParam = initialTeamId ? teams.find((tm) => tm.id === initialTeamId) : undefined;
    if (byParam) return byParam;
    const lastId = loadLastSelectedTeamId();
    const byLast = lastId ? teams.find((tm) => tm.id === lastId) : undefined;
    if (byLast) return byLast;
    return teams.find((tm) => tm.slots.filter((s) => s.pet).length >= 2) ?? teams[0] ?? null;
  }, [initialTeamId, teams]);
  const isDraft3v3 = format === 'draft3v3';
  /** 加入房间的 6 位码输入（数字过滤 + 截断，对齐 Android OutlinedTextField） */
  const [joinCode, setJoinCode] = useState('');
  /** 复制房间码后的「已复制」态 */
  const [copied, setCopied] = useState(false);
  /** 页面局部错误（如房间码格式、复制失败） */
  const [localError, setLocalError] = useState<string | null>(null);
  /** 对手头像 URL（B16：消费 status 轮询 opponent_avatar_url，见 battle_rest_client.dart:75） */
  const [opponentAvatarUrl, setOpponentAvatarUrl] = useState<string | null>(null);
  /** 粘贴房间码中（防抖动重复点击） */
  const [pasting, setPasting] = useState(false);

  // 对手在场时补一次 status 拉取对手头像（C6：WS 通道为主，此处仅作 HTTP 兜底；
  // Rust 端两路均暂未下发 → 恒 null，胶囊回落首字母，服务端补字段后即生效）
  useEffect(() => {
    if (stage !== 'active' || !roomId || !opponentName) return;
    let cancelled = false;
    roomStatus(roomId, playerId || undefined)
      .then((res) => {
        if (cancelled) return;
        const avatar = (res as RoomStatusResponse & { opponent_avatar_url?: string | null }).opponent_avatar_url;
        setOpponentAvatarUrl(avatar ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [stage, roomId, playerId, opponentName]);

  /** 胶囊头像（C6：WS 透传优先，HTTP status 兜底；两路皆空 → OpponentChip 首字母占位） */
  const chipAvatarUrl = wsOpponentAvatarUrl ?? opponentAvatarUrl;

  // V4（2026-09-09）：后台节流兜底——双开场景房主 tab 转后台超 5 分钟后，浏览器把 2s
// 轮询强节流到 1/min（hidden-tab intensive throttling），对手加入要等回前台才被轮询
  // 撞见（实测节流期恰 60.000s 间隔）。回前台瞬间补拉一次 status 立即回填对手字段，
  // 不改既有 2s 轮询间隔（对齐 Flutter 前台恢复即刷语义）；not_found 交由轮询路径统一处置。
  useEffect(() => {
    if (stage !== 'active' || !roomId) return;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      roomStatus(roomId, playerId || undefined)
        .then((res) => {
          if (res.status === 'starting' || res.status === 'in_battle') {
            useCustomRoomStore.getState().setStarting();
            return;
          }
          if (res.status === 'not_found') return;
          const opp = res.opponent_name || null;
          const s = useCustomRoomStore.getState();
          if (s.opponentName !== opp || s.opponentJoined !== Boolean(opp)) {
            useCustomRoomStore.setState({ opponentName: opp, opponentJoined: Boolean(opp) });
          }
          if (res.room_code && s.roomCode !== res.room_code) {
            useCustomRoomStore.setState({ roomCode: res.room_code });
          }
        })
        .catch(() => undefined);
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [stage, roomId, playerId]);

  // ── 对局移交标记：starting 跳转后卸载不得 DELETE 房间 ──
  const transferredRef = useRef(false);
  // 会话AD（P2，2026-09-09）：开始失败标记（409/403 时房间仍存续 → 错误态补「返回房间」
  // 温和选项；轮询 not_found 等房间已亡的错误不展示，防死房循环）。
  const startFailedRef = useRef(false);

  // 卸载：正常离开（未移交对局）发 DELETE 防房间悬挂；对局移交后不发（服务端保留）
  useEffect(() => {
    return () => {
      const s = useCustomRoomStore.getState();
      if (transferredRef.current || s.stage === 'starting' || s.stage === 'idle' || !s.roomId) return;
      leaveRoom(s.roomId).catch(() => undefined);
    };
  }, []);

  // 对局移交：starting → setMatched + 跳转在线对战页（对齐 Android LaunchedEffect(starting)）。
  // 跳转依据 = 服务端房间格式（客端 UI 的格式选择不可信：房间格式由房主建房时决定），
  // 状态尚未返回时回退本端格式。
  useEffect(() => {
    if (stage !== 'starting') return;
    transferredRef.current = true;
    // B3：移交带 room 标记——OnlineBattlePage 据此按 pvp_room 口径落本地战绩
    // （排除逐回合训练上传与赛后点评，对齐 Flutter startRoomBattle「完整排除训练与消费」）
    markRoomBattleTransfer();
    setMatched(roomId, playerId, opponentName);
    // 3v3 选秀房间（2026-10-15 D5 同流程）：start 后进征召页（完成后移交 /online-battle，
    // pvp_room 标记在 sessionStorage 待 OnlineBattlePage 消费，语义不变）。
    navigate((roomFormat ?? format) === 'draft3v3' ? '/draft-live' : '/online-battle');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, roomFormat]);

  // 客端格式以房主为准：实际房间是 6v6、而本端按 3v3 无队伍入房（占位空队伍）时
  // 主动退出并提示先选阵容，避免空队伍开战。
  useEffect(() => {
    if (stage !== 'active' || !roomId || roomFormat !== 'singles66' || selectedTeam) return;
    leaveRoom(roomId).catch(() => undefined);
    reset();
    setLocalError(t('custom_room_select_team_hint'));
  }, [stage, roomId, roomFormat, selectedTeam, reset, t]);

  /** 构建服务端 TeamSpec（加载图鉴/技能目录解析六维与技能）；无可用精灵返回 null */
  const buildSpec = async (team: Team): Promise<ServerTeamSpec | null> => {
    const [forms, skills] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
    const formMap = new Map<number, (typeof forms)[number]['forms'][number]>();
    forms.forEach((fam) => fam.forms.forEach((f) => formMap.set(f.formId, f)));
    const skillMap = new Map(skills.map((s) => [s.id, s]));
    // ADR-405 D8：共鸣魔法随 spec 上传（未配置 ⇒ null）。
    return teamToServerSpec(
      team,
      formMap as never,
      skillMap,
      team.magicId != null ? await resonanceMagicName(team.magicId) : null,
    );
  };

  /** 校验登录 + 队伍，返回 TeamSpec；不满足返回 null（已设置提示）。
   *  3v3 选秀房间无队伍门槛：Hub 有队伍则附带（征召完成后整体覆盖），无队伍用占位空队伍；
   *  6v6 无队伍 → 引导回 Hub 选队（与「开始匹配」入口同口径）。 */
  const resolveSpec = async (): Promise<ServerTeamSpec | null> => {
    const token = getAccessToken();
    if (!token) {
      setLocalError(t('battle_login_required'));
      return null;
    }
    if (!selectedTeam && !isDraft3v3) {
      setLocalError(t('custom_room_select_team_hint'));
      onNeedTeam?.();
      return null;
    }
    const spec = selectedTeam ? await buildSpec(selectedTeam) : null;
    if (!spec) {
      if (!isDraft3v3) {
        setLocalError(t('online_match_no_usable_pet'));
        return null;
      }
      // 3v3：征召现场配队，入房阶段只需占位（对齐 OnlineMatchmakingPage draft3v3 口径）
      return { name: t('draft_live_title'), pets: [], resonance_magic: null } as ServerTeamSpec;
    }
    // 6v6：进房时机持久化首发确认完整预览（3v3 由征召完成后写入真实 3 只）
    if (!isDraft3v3 && selectedTeam) {
      // ADR-493 P5：开局冻结我方队伍 id + 队卡快照（原样式冻结，不随赛后改卡变化）
      const frozen = freezeTeamCard(selectedTeam);
      useOnlineBattleStore.getState().setMyTeamCard(frozen.teamId, frozen.gamescriptSnapshot);
      void buildReadyPets(selectedTeam).then((pets) => useOnlineBattleStore.getState().setReadyPets(pets)).catch(() => undefined);
    } else if (isDraft3v3) {
      useOnlineBattleStore.getState().setMyTeamCard(null, null);
    }
    return spec;
  };

  /** 创建房间（房主）：POST /rooms/custom → 进入等待 + 启动轮询 */
  const handleCreate = async () => {
    setLocalError(null);
    const spec = await resolveSpec();
    if (!spec) return;
    setLoading();
    try {
      const res = await createCustomRoom({
        player_name: playerNameOf(account, player),
        team: spec,
        client_player_id: player?.id || account?.id,
        format,
      });
      if (!res.room_id || !res.player_id || !res.room_code) {
        setError(t('custom_room_create_response_invalid'));
        return;
      }
      setActive({ isHost: true, roomId: res.room_id, playerId: res.player_id, roomCode: res.room_code, format });
      startPolling();
    } catch (e) {
      setError(e instanceof Error ? t('custom_room_create_failed', { msg: e.message }) : t('custom_room_create_failed_generic'));
    }
  };

  /** 加入房间（客端）：POST /rooms/join-by-code → 进入等待 + 启动轮询 */
  const handleJoin = async () => {
    setLocalError(null);
    if (!ROOM_CODE_RE.test(joinCode)) {
      setLocalError(t('custom_room_code_invalid'));
      return;
    }
    const spec = await resolveSpec();
    if (!spec) return;
    setLoading();
    try {
      const res = await joinRoomByCode({
        room_code: joinCode,
        player_name: playerNameOf(account, player),
        team: spec,
        client_player_id: player?.id || account?.id,
      });
      if (!res.room_id || !res.player_id) {
        setError(t('custom_room_join_response_invalid'));
        return;
      }
      setActive({ isHost: false, roomId: res.room_id, playerId: res.player_id, roomCode: res.room_code ?? '' });
      startPolling();
    } catch (e) {
      // 404 → 房间不存在/已满/非自建/非 Waiting（对齐 Android HTTP 404 特判文案）
      const msg = e instanceof Error && (e as { response?: { status?: number } }).response?.status === 404
        ? t('custom_room_room_not_found')
        : e instanceof Error
          ? t('custom_room_join_failed', { msg: e.message })
          : t('custom_room_join_failed_generic');
      setError(msg);
    }
  };

  /** 房主开始对战：POST /rooms/{id}/start → starting（客端靠轮询感知） */
  const handleStart = async () => {
    setLocalError(null);
    if (!isHost || !roomId) return;
    // B19：在线对战版本校验（对齐 Flutter battle_entry._blockedByVersionMismatch——
    // 服务端已有新 build 时阻断并提示刷新；探测失败乐观放行）
    const gate = await checkWebUpdateBlocked();
    if (gate.blocked) {
      setLocalError(t('custom_room_version_blocked'));
      return;
    }
    try {
      await startRoom(roomId);
      setStarting();
    } catch (e) {
      // 会话AD（P2，2026-09-09）：409 语义化——服务端 OpponentNotJoined/OpponentOffline/
      // WrongStatus 三分支统一返回裸 409（referee.rs start_room），合并为一句可读文案；
      // 403 → 非房主。两者房间均存续 → 标记后错误态补「返回房间」温和选项。
      const status = e instanceof Error ? (e as { response?: { status?: number } }).response?.status : undefined;
      startFailedRef.current = status === 409 || status === 403;
      setError(
        status === 409
          ? t('custom_room_start_conflict')
          : status === 403
            ? t('custom_room_start_not_host')
            : e instanceof Error
              ? t('custom_room_start_failed', { msg: e.message })
              : t('custom_room_start_failed_generic'),
      );
    }
  };

  /** 会话AD（P2）：错误态温和选项「返回房间」（开始失败房间仍存续：清错误态回
   * active 等待视图并恢复轮询；对手回归后可直接重试开始，不必销房重建）。 */
  const handleReturnToRoom = () => {
    startFailedRef.current = false;
    useCustomRoomStore.setState({ stage: 'active', error: null });
    useCustomRoomStore.getState().startPolling();
  };

  /** 离开房间：DELETE（房主离开销毁；客端离开回 Waiting）→ 复位 → 宿主回调 */
  const handleLeave = async () => {
    if (roomId) {
      try {
        await leaveRoom(roomId);
      } catch {
        // 离开失败静默（本地仍需复位，对齐 Android runCatching）
      }
    }
    reset();
    onExit?.();
  };

  /** 复制房间码（ADR-Web-014 剪贴板容错） */
  const copyRoomCode = async () => {
    if (!roomCode) return;
    try {
      await navigator.clipboard.writeText(roomCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setLocalError(t('custom_room_copy_failed'));
    }
  };

  /** 粘贴房间码加入（B16，对齐 Flutter _showPasteDialog「粘贴房间码加入」：
   * 读取剪贴板 → 提取 6 位数字回填输入框（ADR-Web-014 readFromClipboard 双层降级），
   * 由用户再点「加入房间」提交，与 Flutter 对话框「加入」确认语义一致 */
  const pasteJoinCode = async () => {
    if (pasting) return;
    setPasting(true);
    setLocalError(null);
    try {
      const text = await readFromClipboard();
      const digits = (text ?? '').replace(/\D/g, '').slice(0, 6);
      if (digits.length !== 6) {
        setLocalError(t('custom_room_paste_invalid'));
        return;
      }
      setJoinCode(digits);
    } finally {
      setPasting(false);
    }
  };

  /** 错误态「重新创建」（B16，对齐 Flutter CustomRoomError → createRoom()：直接以当前选中队伍重建房间） */
  const handleRecreate = () => {
    startFailedRef.current = false;
    reset();
    void handleCreate();
  };

  // ── 渲染：阶段分发（对齐 Android CustomRoomPanel when 分支） ──
  return (
    <>
      {/* creating：创建/加入中 */}
      {stage === 'creating' && (
        <StageCard wrapCard={wrapCard} maxWidth={maxWidth} marginTop={spacing.xl}>
          <div style={{ textAlign: 'center', padding: spacing.lg, ...typography.body, color: colors.textSecondary }}>
            <div style={{ fontSize: 30, marginBottom: spacing.md }}>🛎️</div>
            {t('custom_room_creating')}
          </div>
        </StageCard>
      )}

      {/* error：错误 + 重新创建（对齐 Flutter CustomRoomError「重新创建」）/ 关闭复位 */}
      {stage === 'error' && (
        <StageCard wrapCard={wrapCard} maxWidth={maxWidth} marginTop={spacing.xl}>
          <div data-testid="custom_room_error" style={{ ...typography.body, color: colors.error, textAlign: 'center', padding: spacing.md }}>
            {error}
          </div>
          <div style={{ display: 'flex', justifyContent: 'center', gap: spacing.sm, paddingBottom: spacing.md }}>
            <button
              data-testid="custom_room_recreate"
              onClick={handleRecreate}
              style={{ padding: '10px 24px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, cursor: 'pointer', fontWeight: 600, fontSize: 14 }}
            >
              {t('custom_room_recreate')}
            </button>
            {/* 会话AD（P2）：温和选项「返回房间」——仅开始失败（409/403）且房间仍存续时展示；
                轮询 not_found 等房间已亡错误不展示（startFailedRef 只在 handleStart 置位） */}
            {startFailedRef.current && roomId && (
              <button
                data-testid="custom_room_return"
                onClick={handleReturnToRoom}
                style={{ padding: '10px 24px', borderRadius: borderRadius.md, border: `1px solid ${colors.borderStrong}`, background: colors.surface, color: colors.text, cursor: 'pointer', fontSize: 14 }}
              >
                {t('custom_room_return_room')}
              </button>
            )}
            <button
              onClick={() => {
                startFailedRef.current = false;
                reset();
                onExit?.();
              }}
              style={{ padding: '10px 24px', borderRadius: borderRadius.md, border: `1px solid ${colors.borderStrong}`, background: colors.surface, color: colors.text, cursor: 'pointer', fontSize: 14 }}
            >
              {t('custom_room_close')}
            </button>
          </div>
        </StageCard>
      )}

      {/* active：房主 / 客端等待视图 */}
      {stage === 'active' && (
        <StageCard wrapCard={wrapCard} maxWidth={maxWidth} marginTop={spacing.lg}>
          {isHost ? (
            /* 房主态：房间码大字 + 复制 + 对手状态 + 开始对战 */
            <div style={{ padding: spacing.lg, textAlign: 'center' }}>
            <div style={{ ...typography.bodySmall, color: colors.textSecondary }}>{t('custom_room_code_label')}</div>
              <div
                data-testid="custom_room_code"
                style={{ fontSize: 30, fontWeight: 700, color: colors.primary, letterSpacing: 6, margin: `${spacing.sm} 0` }}
              >
                {roomCode}
              </div>
              <button
                data-testid="custom_room_copy"
                onClick={copyRoomCode}
                style={{ padding: '8px 18px', borderRadius: borderRadius.round, border: 'none', background: colors.primarySoft, color: colors.primary, cursor: 'pointer', fontSize: 13, fontWeight: 600 }}
              >
                {copied ? t('custom_room_copied') : t('custom_room_copy')}
              </button>
              {/* 对手状态：已加入 → 对手胶囊（头像+昵称+✓，B16 对齐 Flutter _OpponentChip）；未加入 → 等待文案 */}
              <div data-testid="custom_room_status" style={{ ...typography.bodySmall, color: colors.textSecondary, margin: `${spacing.md} 0`, display: 'flex', justifyContent: 'center' }}>
                {opponentJoined ? (
                  <OpponentChip name={opponentName ?? ''} avatarUrl={chipAvatarUrl} />
                ) : (
                  t('custom_room_wait_host')
                )}
              </div>
              <button
                data-testid="custom_room_start"
                onClick={handleStart}
                disabled={!opponentJoined}
                style={{
                  width: '100%',
                  padding: '12px 0',
                  borderRadius: borderRadius.round,
                  border: 'none',
                  background: colors.primary,
                  color: '#fff',
                  cursor: opponentJoined ? 'pointer' : 'not-allowed',
                  fontWeight: 600,
                  fontSize: 15,
                  opacity: opponentJoined ? 1 : 0.38,
                }}
              >
                {t('custom_room_enter_battle_short')}
              </button>
            </div>
          ) : (
            /* 客端态：已加入 + 房间码回显（#28：客端入房已知，轮询 room_code 回填兜底）+
                房主胶囊（#28：样式复用 OpponentChip 语义；头像两路均未下发 → 首字母兜底） */
            <div style={{ padding: spacing.lg, textAlign: 'center' }}>
              <div style={{ fontSize: 30, marginBottom: spacing.sm }}>🤝</div>
              {roomCode && (
                <div style={{ marginBottom: spacing.md }}>
                  <div style={{ ...typography.bodySmall, color: colors.textSecondary }}>{t('custom_room_code_label')}</div>
                  <div
                    data-testid="custom_room_guest_code"
                    style={{ fontSize: 24, fontWeight: 700, color: colors.primary, letterSpacing: 6, marginTop: spacing.xs }}
                  >
                    {roomCode}
                  </div>
                </div>
              )}
              <div
                data-testid="custom_room_guest_status"
                style={{ ...typography.body, color: colors.text, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing.sm }}
              >
                {opponentName ? (
                  <>
                    <OpponentChip name={opponentName} avatarUrl={chipAvatarUrl} />
                    <span style={{ ...typography.bodySmall, color: colors.textSecondary }}>{t('custom_room_joined_waiting')}</span>
                  </>
                ) : (
                  t('custom_room_joined_waiting')
                )}
              </div>
            </div>
          )}
          {/* 离开房间（房主/客端通用） */}
          <div style={{ padding: `0 ${spacing.lg} ${spacing.lg}` }}>
            <button
              data-testid="custom_room_leave"
              onClick={handleLeave}
              style={{
                width: '100%',
                padding: '10px 0',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.borderStrong}`,
                background: colors.surface,
                color: colors.textSecondary,
                cursor: 'pointer',
                fontSize: 14,
              }}
            >
              {t('custom_room_leave')}
            </button>
          </div>
        </StageCard>
      )}

      {/* starting：对局移交中（短暂提示，随后跳转） */}
      {stage === 'starting' && (
        <StageCard wrapCard={wrapCard} maxWidth={maxWidth} marginTop={spacing.xl}>
          <div style={{ textAlign: 'center', padding: spacing.lg, ...typography.body, color: colors.textSecondary }}>
            {t('custom_room_enter_battle')}
          </div>
        </StageCard>
      )}

      {/* idle：出战阵容只读回显 + 创建/加入入口（选队统一在 Showdown Hub） */}
      {stage === 'idle' && (
        <StageCard wrapCard={wrapCard} maxWidth={maxWidth} marginTop={spacing.lg}>
          {/* 出战阵容：唯一来源 = Hub 当前选中队伍；本面板不再呈现选队列表（2026-10-26 用户拍板）。
              3v3 选秀无队伍门槛（征召阶段现场配队），不显示阵容要求。 */}
          <div
            data-testid="custom_room_lineup"
            style={{
              marginBottom: spacing.lg,
              padding: `${spacing.sm} ${spacing.md}`,
              borderRadius: borderRadius.r10,
              border: `1px solid ${colors.border}`,
              background: colors.surfaceSecondary,
              ...typography.bodySmall,
              color: colors.textSecondary,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: spacing.sm,
              flexWrap: 'wrap',
            }}
          >
            {isDraft3v3 ? (
              <span>{t('custom_room_draft_no_team')}</span>
            ) : selectedTeam ? (
              <span data-testid="custom_room_current_team" style={{ color: colors.text }}>
                {t('custom_room_current_team', { name: selectedTeam.name })}
                <span style={{ color: colors.textSecondary, marginLeft: spacing.xs }}>
                  {t('online_match_team_pet_count', { count: selectedTeam.slots.filter((s) => s.pet).length })}
                </span>
              </span>
            ) : (
              <span data-testid="custom_room_no_team" style={{ color: colors.warning }}>
                {t('custom_room_select_team_hint')}
              </span>
            )}
            {!isDraft3v3 && onNeedTeam && (
              <button
                type="button"
                data-testid="custom_room_pick_team"
                onClick={onNeedTeam}
                style={{
                  padding: '4px 12px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.borderStrong}`,
                  background: colors.surface,
                  color: colors.primary,
                  cursor: 'pointer',
                  fontSize: 12,
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                }}
              >
                {t('custom_room_pick_team')}
              </button>
            )}
          </div>

          {localError && (
            <div data-testid="custom_room_local_error" style={{ ...typography.bodySmall, color: colors.error, marginBottom: spacing.md, textAlign: 'center' }}>
              {localError}
            </div>
          )}

          {/* 创建房间（房主） */}
          <button
            data-testid="custom_room_create"
            onClick={handleCreate}
            style={{
              width: '100%',
              padding: '12px 0',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: '#fff',
              cursor: 'pointer',
              fontWeight: 600,
              fontSize: 15,
            }}
          >
            {t('custom_room_create')}
          </button>

          {/* 加入房间（客端） */}
          <div style={{ marginTop: spacing.lg, paddingTop: spacing.lg, borderTop: `1px solid ${colors.border}` }}>
            <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.sm }}>
              {t('custom_room_input_join_code')}
            </div>
            <div style={{ display: 'flex', gap: spacing.sm }}>
              <input
                data-testid="custom_room_code_input"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder={t('custom_room_code_placeholder')}
                inputMode="numeric"
                maxLength={6}
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: '10px 12px',
                  borderRadius: borderRadius.md,
                  border: `1px solid ${colors.borderStrong}`,
                  background: colors.surface,
                  color: colors.text,
                  fontSize: 15,
                  letterSpacing: 2,
                  outline: 'none',
                }}
              />
              {/* 粘贴加入（B16，对齐 Flutter 粘贴按钮：读剪贴板回填 6 位码） */}
              <button
                data-testid="custom_room_paste"
                onClick={() => void pasteJoinCode()}
                disabled={pasting}
                style={{
                  padding: '0 16px',
                  borderRadius: borderRadius.md,
                  border: `1px solid ${colors.borderStrong}`,
                  background: colors.primarySoft,
                  color: colors.primary,
                  cursor: pasting ? 'wait' : 'pointer',
                  fontWeight: 600,
                  fontSize: 13,
                  whiteSpace: 'nowrap',
                }}
              >
                {t('custom_room_paste')}
              </button>
              <button
                data-testid="custom_room_join"
                onClick={handleJoin}
                disabled={joinCode.length !== 6}
                style={{
                  padding: '0 24px',
                  borderRadius: borderRadius.round,
                  border: 'none',
                  background: colors.primary,
                  color: '#fff',
                  cursor: joinCode.length === 6 ? 'pointer' : 'not-allowed',
                  fontWeight: 600,
                  fontSize: 14,
                  opacity: joinCode.length === 6 ? 1 : 0.5,
                }}
              >
                {t('custom_room_join')}
              </button>
            </div>
          </div>
        </StageCard>
      )}
    </>
  );
}
