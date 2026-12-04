/**
 * 首页对战入口组（W4 · 在线对战域，相位2，2026-09-08）
 *
 * 对齐 Flutter showdown_hub_page _BattlePanel（web HomePage BattlePanel 为其已验收实现，
 * 本组件自该实现移植；web HomePage 为 web 并行批热点文件禁改，故落桌面侧新文件）：
 * - 模式下拉：AI 对战 / 在线匹配（66 单打）/ 自定义房间（对齐 Flutter 三模式）
 * - AI / 在线匹配：开始匹配胶囊按钮 + 当前出战阵容槽位（点击「换队」弹窗选队）
 * - 自定义房间：内嵌 CustomRoomPanel（对齐 Flutter CustomRoomBanner「Hub 内浮窗、不跳页」）
 *
 * 门禁顺序（对齐 Flutter startMatchWithTeam）：队伍 → 登录（toast 提示不跳页）→ 66 单打版本校验；
 * 匹配页内另有 token 兜底门（无 token navigate('/login')，桌面已挂该路由）。
 *
 * 桌面离线契约：切到自建房间/开始匹配触发的 API（rooms/match/version 探测）经 offlineApiGate
 * 拒绝 → 面板/匹配页既有 catch 错误分支；队伍库/图鉴/技能读本地种子不受影响。
 *
 * 2026-09-18 令牌收敛：动作型手写按钮（开始匹配 / 换队 / 版本弹窗操作）改复用 shared-ui `Button`
 * （主/次变体 + 按压缩放 + 令牌化过渡）；圆角（999/12/10/'50%'）改 borderRadius 令牌；字号字面量
 * 改 typography 档位；间距改 spacing；弹窗宽度改 dimensions.dialogMaxWidth（原 460/380 超出
 * ui.md §2.6 对话框最大宽 400）。队伍选项行仍是原生 button——其为「卡片式选中态行」，
 * 非 Button 变体语义（选中态底色/边框随 isSelected 变），强套变体会与选中态样式相互覆盖。
 * 遗留字面量：槽位/头像尺寸 56/26（PetAvatar size 取数值，令牌无对应档）、`+` 字号取 h3.fontSize。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-014（房间状态在 customRoomStore 全局容器）
 * ✅ 符合 UI 规范（令牌消费 / 设计模式归化 / 3 色约束 / 跨端对齐）
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, typography, dimensions, Button, Dropdown, Modal, PetAvatar, petAvatarRadius, useToast } from '@loyshowdown/shared-ui';
import { loadTeams, type Team } from '@web/data/teamStore';
import { petAvatarUrlBySlot } from '@web/data/petCatalog';
import { usePetFamilyMap } from '@web/hooks/usePetFamilyMap';
import { useAuthStore } from '@web/stores/authStore';
import { useCustomRoomStore } from '@web/stores/customRoomStore';
import { leaveRoom } from '@web/api/rooms';
import { checkWebUpdateBlocked } from '@web/utils/webUpdateChecker';
import CustomRoomPanel from '@web/components/customRoom/CustomRoomPanel';

/** 首页对战入口组（模式选择 + 开始匹配 + 出战阵容 / 内嵌自建房间面板） */
export default function HomeBattlePanel() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  // 队伍槽位头像形态级解析（2026-11-06）：槽位数据带 familyId + formId，
  // 只按名字查会恒画默认形态（见 usePetFamilyMap doc 的「头像串形态」根因）。
  const familyById = usePetFamilyMap();
  // 登录态（B10 登录门：在线对战模式要求登录，对齐 Flutter startMatchWithTeam）
  const account = useAuthStore((s) => s.account);
  const [mode, setMode] = useState('aiBattle');
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamPickerOpen, setTeamPickerOpen] = useState(false);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  // 版本不一致阻断弹窗（B19：在线对战入口版本校验）
  const [versionDialogOpen, setVersionDialogOpen] = useState(false);
  const modeOptions = [
    { value: 'aiBattle', label: t('home_mode_ai_battle') },
    { value: 'singles66', label: t('home_mode_online_match') },
    { value: 'customRoom', label: t('home_mode_custom_room') },
    /* 2026-11-05（ADR-283）：左右互搏并入 66 组玩法，不再单独占首页工具行 */
    { value: 'selfCombat', label: t('home_tool_self_battle') },
  ];

  // 加载队伍库：默认选首个满编队伍（无满编时取首个非空）
  // W21（2026-09-09）：slots 容错——teams.json 镜像为跨启动持久化（历史版本/手改/同步冲突
  // 可产出无 slots 字段的畸形队伍），原裸 T.slots.filter 在 find 内抛 TypeError 会让整个
  // 应用启动白屏（HomePage 挂载即崩，打包态实测复现），此处按缺失视为空槽位降级。
  useEffect(() => {
    const loaded = loadTeams().map((x) => ({ ...x, slots: Array.isArray(x.slots) ? x.slots : [] }));
    setTeams(loaded);
    const firstFull = loaded.find((x) => x.slots.filter((s) => s.pet).length === 6);
    const firstNonEmpty = loaded.find((x) => x.slots.some((s) => s.pet));
    setSelectedTeamId((firstFull ?? firstNonEmpty)?.id ?? null);
  }, []);

  /** 当前出战队伍（选中队伍；缺省取首个满编/非空队伍） */
  const selectedTeam = teams.find((x) => x.id === selectedTeamId) ?? null;
  /** 出战成员（选中队伍中的槽位） */
  // 2026-10-27：保留原槽位顺序（含随机槽），与 Web HomePage 同源。
  const selectedMembers = selectedTeam ? selectedTeam.slots.slice(0, 6) : [];

  /** 切换对战模式：进入自建房间模式在入口阶段校验登录（10C-3 A12，对齐 web HomePage:180-184 /
   *  Flutter Hub 切模式即校验，未登录 toast 拦截不跳页）；离开自建房间模式时关闭/销毁房间
   *  （对齐 Flutter 切模式 notifier.close） */
  const handleModeChange = (next: string) => {
    if (next === 'customRoom' && !account) {
      toast(t('battle_login_required'), 'error');
      return;
    }
    if (mode === 'customRoom' && next !== 'customRoom') {
      const s = useCustomRoomStore.getState();
      if (s.stage === 'active' && s.roomId) {
        // 先 DELETE 离开（房主销毁/客端退出），再本地复位；失败静默（卸载防悬挂兜底）
        leaveRoom(s.roomId).catch(() => undefined);
      }
      useCustomRoomStore.getState().reset();
    }
    setMode(next);
  };

  /** 开始匹配（AI/在线匹配用；自建房间模式由 CustomRoomPanel 接管，不再跳页）
   * 门禁顺序对齐 Flutter startMatchWithTeam：队伍 → 登录 → （66 单打）版本校验
   * 左右互搏（ADR-283）：页内自选双方阵容，无队伍 / 无登录门槛 */
  const handleStartMatch = () => {
    if (mode === 'selfCombat') {
      navigate('/self-combat');
      return;
    }
    if (!selectedTeam) {
      setTeamPickerOpen(true); // 无队伍：弹窗引导选队
      return;
    }
    // B10 登录门：在线对战（66 单打 / AI 对战）均要求登录，防匿名滥用与评分污染
    if (!account) {
      toast(t('battle_login_required'), 'error');
      return;
    }
    if (mode === 'singles66') {
      void startOnlineMatch(selectedTeam.id);
      return;
    }
    if (mode !== 'aiBattle') return;
    navigate(`/ai-battle?teamId=${encodeURIComponent(selectedTeam.id)}`);
  };

  /** 66 单打入口版本校验（B19，对齐 Flutter _blockedByVersionMismatch：新版本 → 阻断弹窗） */
  const startOnlineMatch = async (teamId: string) => {
    const check = await checkWebUpdateBlocked();
    if (check.blocked) {
      setVersionDialogOpen(true);
      return;
    }
    navigate(`/online-match?teamId=${encodeURIComponent(teamId)}`);
  };

  return (
    <div>
      {/* 模式选择（对齐 Flutter _BattlePanel：maxWidth 360 + bodyLarge + 圆角 12 菜单） */}
      <div data-testid="battle_mode" style={{ maxWidth: 360 }}>
        <Dropdown value={mode} options={modeOptions} onChange={handleModeChange} style={{ width: '100%', marginBottom: spacing.md }} />
      </div>
      {mode === 'customRoom' ? (
        /* 自建房间：首页内嵌房间面板（选队/创建/加入/等待对手/开始对战全部在卡片内完成；
           CustomRoomPanel 内部由 customRoomStore 状态机驱动 idle→active→starting 移交在线对战页） */
        <div data-testid="custom_room_embedded" style={{ marginTop: spacing.xs }}>
          <CustomRoomPanel
            initialTeamId={selectedTeamId}
            wrapCard={false}
            onExit={() => {
              /* 离开/关闭房间后：store 已复位 idle，面板自动回到选队视图（无需跳转） */
            }}
          />
        </div>
      ) : (
        <>
          {/* 开始匹配胶囊按钮（对齐 Flutter FilledButton StadiumBorder：胶囊圆角 + 竖向 padding） */}
          <Button
            data-testid="start_match_button"
            variant="primary"
            size="md"
            fullWidth
            onClick={handleStartMatch}
            style={{
              borderRadius: borderRadius.full,
              padding: `${spacing.md}px 0`,
              marginBottom: spacing.lg,
            }}
          >
            {mode === 'selfCombat' ? t('home_start_self_combat') : t('home_start_match')}
          </Button>
          {/* 当前出战阵容槽位（真实队伍头像，点击切换队伍）；左右互搏页内自选双方阵容，不消费 Hub 阵容 */}
          {mode !== 'selfCombat' && (
          <>
          <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.sm }}>
            {t('home_current_lineup')}
            {selectedTeam && <span style={{ color: colors.primary, marginLeft: spacing.xs }}>{selectedTeam.name}</span>}
          </div>
          <div data-testid="team_slots" style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap' }}>
            {Array.from({ length: 6 }, (_, i) => {
              const member = selectedMembers[i];
              if (member?.slotType === 'random') {
                return (
                  <div key={i} title="随机精灵" style={{
                    width: 56, height: 56, borderRadius: borderRadius.lg,
                    border: `1px solid ${colors.primary}`, background: colors.primarySoft,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 18, color: colors.primary, fontWeight: 600,
                  }}>?</div>
                );
              }
              return member?.pet ? (
                // 已填槽位 = 槽位外框 + 精灵小头像（对齐队伍编辑页槽位形态；与 Web HomePage 同源）
                <div
                  key={i}
                  title={member.pet!.name}
                  style={{
                    width: 56,
                    height: 56,
                    borderRadius: borderRadius.lg,
                    border: `1px solid ${colors.border}`,
                    background: colors.surface,
                    overflow: 'hidden',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <PetAvatar name={member.pet!.name} size={56} src={petAvatarUrlBySlot(familyById, member.pet!) ?? undefined} />
                </div>
              ) : (
                <div
                  key={i}
                  style={{
                    width: 56,
                    height: 56,
                    borderRadius: borderRadius.lg,
                    border: `1px dashed ${colors.borderStrong}`,
                    background: colors.surface,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: typography.h3.fontSize,
                    color: colors.textTertiary,
                  }}
                >
                  +
                </div>
              );
            })}
            {/* 快速编辑阵容（2026-12-03 用户：Android/Web 首页有，桌面缺）——
                与 Web HomePage current_lineup_edit 同入口：有队进编辑页，无队进新建页。 */}
            <Button
              data-testid="current_lineup_edit"
              variant="secondary"
              size="sm"
              onClick={() => navigate(selectedTeam ? `/teams/${selectedTeam.id}` : '/teams/new')}
              style={{ minWidth: 56, height: 56, padding: '0 10px', borderRadius: borderRadius.lg }}
            >
              {selectedTeam ? t('common_edit') : t('team_list_create')}
            </Button>
            {/* 切换队伍 */}
            <Button
              data-testid="pick_team"
              variant="secondary"
              size="sm"
              onClick={() => setTeamPickerOpen(true)}
              style={{ width: 56, height: 56, padding: 0, borderRadius: borderRadius.lg }}
            >
              {t('home_switch_team')}
            </Button>
          </div>
          </>
          )}
        </>
      )}

      {/* 队伍选择弹窗（开始匹配 / 换队用） */}
      <Modal open={teamPickerOpen} onClose={() => setTeamPickerOpen(false)} title={t('home_select_team')} maxWidth={dimensions.dialogMaxWidth}>
        {teams.length === 0 ? (
          <div style={{ ...typography.body, color: colors.textTertiary, textAlign: 'center', padding: spacing.lg }}>
            {t('home_no_team')}
          </div>
        ) : (
          teams.map((team) => {
            const count = team.slots.filter((s) => s.pet).length;
            const isSelected = team.id === selectedTeamId;
            return (
              <button
                key={team.id}
                data-testid="team_opt"
                onClick={() => {
                  setSelectedTeamId(team.id);
                  setTeamPickerOpen(false);
                }}
                style={{
                  width: '100%',
                  padding: spacing.md,
                  borderRadius: borderRadius.md,
                  border: `1px solid ${isSelected ? colors.primary : colors.border}`,
                  background: isSelected ? colors.primarySoft : colors.surfaceSecondaryStrong,
                  cursor: 'pointer',
                  marginBottom: spacing.sm,
                  textAlign: 'left',
                }}
              >
                <div style={{ ...typography.titleSmall, color: colors.text }}>
                  {t('home_team_count_format', { name: team.name, count })}{isSelected && ' ✓'}
                </div>
                <div style={{ display: 'flex', gap: spacing.xs, marginTop: spacing.xs }}>
                  {Array.from({ length: 6 }, (_, i) =>
                    team.slots[i]?.pet ? (
                      <PetAvatar key={team.slots[i].slotId} name={team.slots[i].pet!.name} size={26} src={petAvatarUrlBySlot(familyById, team.slots[i].pet!) ?? undefined} />
                    ) : team.slots[i]?.slotType === 'random' ? (
                      <div key={i} title="随机精灵" style={{ width: 26, height: 26, borderRadius: petAvatarRadius(26), border: `1px solid ${colors.primary}`, background: colors.primarySoft, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: colors.primary }}>?</div>
                    ) : (
                      <div key={i} style={{ width: 26, height: 26, borderRadius: petAvatarRadius(26), border: `1px dashed ${colors.border}` }} />
                    ),
                  )}
                </div>
              </button>
            );
          })
        )}
      </Modal>

      {/* 版本不一致阻断弹窗（B19：检测到新版本时阻止进入在线匹配） */}
      <Modal open={versionDialogOpen} onClose={() => setVersionDialogOpen(false)} title={t('version_mismatch_title')} maxWidth={dimensions.dialogMaxWidth}>
        <div style={{ ...typography.body, color: colors.textSecondary, marginBottom: spacing.lg }}>
          {t('version_mismatch_web_desc')}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm }}>
          <Button variant="secondary" size="sm" onClick={() => setVersionDialogOpen(false)}>
            {t('home_cancel')}
          </Button>
          <Button
            data-testid="version_reload"
            variant="primary"
            size="sm"
            onClick={() => window.location.reload()}
          >
            {t('version_mismatch_go_update')}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
