// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * ADR-206 B2 · 推断页（Windows）。
 *
 * 形态（用户拍板，ADR-206 D2 / 预览迭代定稿）：
 * - 顶部：我方 6 头像单行 │ 攻守切换箭头 │ 敌方 6 头像单行；配置条（性格/个体/特性）
 *   各随一侧，头像无 HP 微条；选中态独立视觉（粗环），在场 = 蓝/红细环；
 * - 技能区：**同一时刻只显示攻方一侧**，每侧最多 7 格；角标图标 ✓/?/!/↻/＋。
 *   ★ ADR-404 G+H（用户 2026-11-25）：单列逐行 + 块内滚动，顺序 = 携带 → 愿力 → 随机 → 参考；
 *   两个交互格（随机范围 / 本回合）已删除；随机格 = 变形技可能变成的威胁最高一技，点击弹候选列表；
 *   受奉献加成的技能（啃咬 / 虫群）在伤害行标注当前加成；
 * - 二级窗：独立图层叠在主窗内（浮窗之上的浮窗），按被点技能格定位、可拖动、
 *   底边钉在 tab 上沿；内容 = E1 三场景（直接命中 / 被候选防御挡下 / 应对成功）。
 *
 * 本组件是纯组件（D7）：只吃 InferencePageModel + 交互回调，不读 store、不调 wasm；
 * E1 调用经 `requestVariants` 回调上抛（主窗装配，ADR-095）。
 *
 * ✅ 符合 L1-003/016（纯渲染 + 页模型单点）、L2-008/018（≤200 行级组件 + 令牌引用）。
 */
import { CSSProperties, useCallback, useEffect, useRef, useState } from 'react';
import { isPlaceholderSkillName } from '../lib/skillNameGuards';
import { withIvPrefix } from '../lib/ivFormat';
// ADR-379：板行证据分级（协议面名成员 > PanelSnapshot.skillsKind > 旧侧别口径）
import { resolveSkillFaceEvidence } from '../lib/skillFaceEvidence';
// ADR-367：技能名→战斗元数据（category 缺省回查——治「攻击技显示变化」）
import {
  canonSkillName,
  getSkillMetaByName,
  protocolSkillNameOf,
} from '../lib/protocolTruthFeed';
import {
  skillIconUrl,
  skillIconUrlPng,
  wishStrikeIconUrl,
  wishStrikeIconUrlPng,
  isWishStrikeSkillName,
} from '@web/data/skillCatalog';
// 2026-11-13 局6：头像 URL 解析（组件早有 imgUrl 参数，调用处从未传 ⇒ 12 槽恒首字占位）。
import { petAvatarUrlByDisplayName, petHeadUrlByPetNameForm } from '@web/data/petCatalog';
// ADR-456 P0：本回合结算合成（纯函数；公式/每层伤害来自 Rust 结算 DTO）
import { combineSettlement, type StatusSettlementView } from '../lib/statusSettlement';
import { parseSkillStatusDelta, statusDeltaForView, statusTickProjection } from '../lib/skillStatusDelta';
import { statusIconUrl } from '@web/core/statusIcons';

/**
 * 技能图标（2026-11-12 局4）：webp（Web 产物）→ png（桌面包内只有 png）→ 首字兜底。
 * 桌面 raw exe 的资源来自仓库 assets（626 png / 2 webp），只拼 webp 会整片 404。
 *
 * 2026-11-23（ADR-388 附）：愿力冲击没有「名字→拼音」条目（种子表无愿力行），
 * 走按系别的 `JN_yuanlichongji_{系别}`；系别取自 cell.type（引擎 wish_strike.type）。
 * 占位格（未配置）系别为空 ⇒ wishStrikeIconUrl 返回 null ⇒ 保持首字兜底（不猜系别）。
 */
function SkillIcon({
  name,
  type,
  isWishStrike,
}: {
  name: string;
  type?: string;
  isWishStrike?: boolean;
}) {
  const wish = isWishStrike === true || isWishStrikeSkillName(name);
  const webp = wish ? wishStrikeIconUrl(type) : skillIconUrl(name);
  const png = wish ? wishStrikeIconUrlPng(type) : skillIconUrlPng(name);
  const srcs = [webp, png].filter((s): s is string => !!s);
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    setIdx(0);
  }, [webp, png]);
  if (srcs.length === 0 || idx >= srcs.length) {
    return <>{name.slice(0, 2)}</>;
  }
  return (
    <img
      src={srcs[idx]}
      alt=""
      draggable={false}
      style={{ width: '100%', height: '100%', objectFit: 'contain' }}
      onError={() => setIdx((i) => i + 1)}
    />
  );
}
import type {
  BenchEntryPreviewView,
  InferencePageModel,
  InferencePet,
  RandomSkillView,
  SkillBoardView,
  SkillCell,
  SkillCellDamage,
} from '../overlay/pageModel';
// ADR-367：类别归一 / 伤害展示口径（纯函数单点，可单测）
// ADR-377 G27-6：是否有预估的判据单点（hasSkillDamage）+ 愿力格追加（appendWishStrikeCell）
// ADR-404 B：默认呈现应对成功值（counterDamageOf）+ 替补行装配（benchRowDamage）
// ADR-404 F：E1 拒算原因 → 如实文案
// ADR-404 G+H：候选证据文案 / 候选预估 → 伤害对象 / 奉献标注与层数归并（标签单点）
import {
  appendWishStrikeCell,
  benchRowDamage,
  candidateEvidence,
  counterDamageOf,
  defaultDamageView,
  DEVOTION_LABELS,
  DEVOTION_ORDER,
  devotionBonusParts,
  formatSkillDamage,
  hasSkillDamage,
  mergedDevotionStacks,
  normalizeSkillCategory,
  randomSkillCells,
  selectionRowDamage,
  threatCellDamage,
  variantsUnavailableText,
} from '../overlay/pageModel';
import type { VariantsResponse } from '../overlay/pageModel';
// ★ ADR-377 G27-1（2026-11-21 用户裁定）：板行之后追加拼装面的候选格（随机/参考/威胁；
// 面完整后拼装面只剩随机+愿力，见 skillSlotComposition）。只搬格不造数据。
// ★ 2026-12-15：拼装面选槽范围判定收敛到纯函数 `scopeFallbackCells`（可单测）。
import {
  appendComposedCandidateCells,
  mergeObservedCellsIntoBoard,
  scopeFallbackCells,
} from '../overlay/skillCellAppend';
import type { DefenseScenarioPreview, SkillVariantsPreview } from '@web/wasm/battleCore';
// ★ 2026-12-02：防御技减伤表（生成产物；格上 `−X%` 与防御场景请求的减伤入参）。
import {
  defenseSkillMetaOf,
  loadDefenseCandidates,
  type DefenseCandidateFile,
} from './defenseCandidates';
// ★ ADR-404 G+H：随机候选卡顶部的规则原文（技能库描述；只取文案不参与判定）
import { MORPH_RANDOM_RULES } from '../lib/morphRandomCandidates';

export type AttackDirection = 'my' | 'enemy';

/** 二级窗内容请求（主窗调 E1 组装；skillJson 已是 SnapSkill 形状）。 */
export interface VariantsRequest {
  attackerSide: AttackDirection;
  skillName: string;
  skillJson: object;
  /**
   * ★ 2026-12-02（用户新功能）：点的是**防御技能格**时携带——请主窗反过来算
   * 「对方攻击技被此防御技挡下」的伤害范围（引擎 `after_defense` 单条）。
   * `attackerSide` 此时表示**防御方**（技能格所属侧）。
   */
  defenseSkill?: { name: string; reduction: number };
}

/** 主窗 variants 回包：普通三场景 / 防御场景二选一（形状判别靠 `defense_skill`）。 */
type VariantsPreview = SkillVariantsPreview | DefenseScenarioPreview;
const isDefensePreview = (v: VariantsPreview | null): v is DefenseScenarioPreview =>
  !!v && typeof (v as DefenseScenarioPreview).defense_skill === 'string';

/**
 * ADR-383：替补入场预估卡（DTO 直出；只渲染，不调 wasm）。
 * 仅在场下且入场有等级/形态/特性变化时显示（`changed` 由引擎判定）。
 */
function BenchEntryPreviewCard({
  side,
  petName,
  preview,
}: {
  side: 'my' | 'enemy';
  petName: string;
  preview: BenchEntryPreviewView;
}) {
  const traitText = preview.trait_name
    ? preview.original_trait_name && preview.original_trait_name !== preview.trait_name
      ? `${preview.original_trait_name} → ${preview.trait_name}`
      : preview.trait_name
    : '';
  return (
    <div className="ip-bench-preview" data-testid={`bench_preview_${side}`}>
      <div className="ip-bench-preview-head">
        <span className="tag">替补入场预估</span>
        <span className="name">{petName}</span>
        <span className="sub">
          若现在换上{preview.assumed_evolution ? '并使用进化之力' : ''} · 预估 Lv.{preview.projected_level}
        </span>
      </div>
      {traitText || preview.branch_pending ? (
        <div className="ip-bench-preview-trait">
          {traitText ? <span>{traitText}</span> : null}
          {preview.branch_pending ? (
            <span>· {preview.reason ?? '分支进化需选方向'}</span>
          ) : null}
        </div>
      ) : null}
      <div className="ip-bench-preview-rows">
        {preview.rows.map((r) => (
          <div className="row" key={`${r.index}-${r.name}`}>
            <span className="n">{r.name}</span>
            <span className="c">{r.energy_cost} 能</span>
            <span className="d">{r.damage}</span>
            <span className="p">{r.hp_percent.toFixed(1)}%</span>
          </div>
        ))}
      </div>
      {preview.incoming_multiplier > 1.0001 ? (
        <div className="warn">入场承伤 ×{preview.incoming_multiplier.toFixed(2)}</div>
      ) : null}
      <div className="note">预估，不作为真值；实际入场以协议等级为准。</div>
    </div>
  );
}

interface InferencePageProps {
  model: InferencePageModel;
  /** 攻守方向（UI 态，浮窗本地持有）。 */
  direction: AttackDirection;
  onDirectionChange(d: AttackDirection): void;
  /** 每侧选中槽（UI 态）。 */
  mySlot: number;
  enemySlot: number;
  onSlotChange(side: 'my' | 'enemy', slot: number): void;
  /** E1 请求（异步）。`preview = null` 时 `reason` 给出拒算原因码，弹层按它如实显示（ADR-404 F）。 */
  requestVariants(req: VariantsRequest): Promise<VariantsResponse<VariantsPreview>>;
  /** 防御候选（E1 入参；主窗按敌方形态组好传入）。 */
  /**
   * ★ ADR-404 G+H：本页「当前选中的精灵」回流（槽 0 基；null = 跟随场上）。技能条的随机技格与
   * 敌方愿力威胁格在主窗按它算——主窗另有 HUD / 存活面板的钉选状态，和这里点头像是两回事。
   */
  onStripFocusChange?: (side: 'my' | 'enemy', slot: number | null) => void;
  /**
   * ★ ADR-439 D2（2026-12-01 用户拍板「单一焦点：选中槽为唯一源」）：把本页**实际选中的槽**
   * （`effMySlot` / `effEnemySlot`，含 -1/越界）上抛给浮窗壳层，供速度线等其它页共享同一焦点。
   * 与 `onStripFocusChange` 的区别：那个只发「可回流 roster 的槽」给主窗装配用；这里如实发
   * 页面当前看到的那一格（-1 表示该侧无可选槽）。
   */
  onEffectiveSlots?: (my: number, enemy: number) => void;
}

/** 可回流的选中槽（名单 0..5 内才是真槽位；供给区等追加位不算）。 */
function pinSlotOrNull(slot: number): number | null {
  return slot >= 0 && slot < 6 ? slot : null;
}

/**
 * ADR-390：队伍级奉献累计（协议 0x1324 → 引擎 → 快照）。
 *
 * 键归并（旧别名 fly_cut/swarm/doze/bind/cocoon → 语义键）与标签在 pageModel 单点
 * （`mergedDevotionStacks` / `DEVOTION_LABELS`）——技能格的奉献标注走同一份层数，避免两处口径分叉。
 *
 * ★ ADR-404 D（用户口径 2026-11-24）：`showAll` = 该侧与奉献相关 ⇒ 五类**全列**（未累计的
 * 显 0 层）；否则沿用旧口径只列非零项。
 */
function devotionChips(
  devotions?: Record<string, number>,
  showAll = false,
): Array<{ key: string; label: string; count: number }> {
  if (!devotions && !showAll) return [];
  const merged = mergedDevotionStacks(devotions);
  return DEVOTION_ORDER.filter((k) => showAll || (merged[k] ?? 0) > 0).map((k) => ({
    key: k,
    label: DEVOTION_LABELS[k],
    count: merged[k] ?? 0,
  }));
}

/**
 * ★ ADR-364（局25 实机「为什么现在是鼠标放上去才知道技能来源」）：来源**常显短签**，
 * 不再只挂 hover title（title 仍留全句）。口径 = F-134「标使用率」+ 11-12 角标裁定
 *（✓已携带 / ？推断 / ↻随机 / ！威胁 / ＋愿力），短签补「推断」内部来源区分
 *（使用率 / 参考 / 图鉴——引擎预填不得冒充携带，CORR-RECOG-035）。
 */
function sourceLabelOf(cell: SkillCell): string {
  if (cell.marker === 'extra') return '愿力';
  if (cell.marker === 'random') return '随机';
  if (cell.marker === 'threat') return '威胁';
  // ★ ADR-377 G27-2：变形槽短签优先（借用/复写/取念）——该格是本回合随机到的队友技，
  // 旧实现落「已携带」⇒ 用户读作跨宠串档（实机：深蓝鲸「借用」抽到毒囊）。
  if (cell.morphTag) return cell.morphTag;
  switch (cell.evidence) {
    case 'observed':
      return '已携带';
    case 'server':
      return '使用率';
    case 'prior':
      return '参考';
    case 'learnset':
      return '图鉴';
    default:
      return '推断';
  }
}

/**
 * ★ ADR-364（局25 实机「敌方有些已观测的没小头像」定因）：头像查找链——形态名
 * displayName（如「单只海葵的样子」）直接当物种名查会整链落空 ⇒ 首字占位。
 * 取图序：⓪协议形态精确（`petHeadUrlByPetNameForm(物种名, 形态名)`，RM-UI-030：
 * 多形态家族按名字串查会落进索引字典序 tie-break 选错形态）→ ①「名（形态）」组合键
 *（形态级头像精确命中）→ ②物种桥 speciesName（昵称「罗隐」→「翠顶夫人」的图鉴头像）
 * → ③名单名 → ④displayName（旧行为保留）。
 */
function avatarUrlForPet(p: InferencePet): string | undefined {
  const name = (p.name ?? '').trim();
  const disp = (p.displayName ?? '').trim();
  const species = (p.speciesName ?? '').trim();
  const formName = (p.formName ?? '').trim();
  const baseName = species || name;
  if (formName && baseName) {
    const u = petHeadUrlByPetNameForm(baseName, formName);
    if (u) return u;
  }
  const candidates = [
    name && disp && disp !== name ? `${name}（${disp}）` : '',
    species,
    name,
    disp,
  ].filter(Boolean);
  for (const c of candidates) {
    const u = petAvatarUrlByDisplayName(c);
    if (u) return u;
  }
  return undefined;
}

function petClasses(p: InferencePet, selected: boolean, side: 'my' | 'enemy'): string {
  const cls = ['ip-avatar'];
  if (p.onField) cls.push(side === 'my' ? 'on-my' : 'on-en');
  if (selected) cls.push('sel');
  if (p.fainted) cls.push('fainted');
  if (!p.name) cls.push('unknown');
  return cls.join(' ');
}

/** 头像环（图鉴头像由调用方传入 url；本组件只画环与占位）。 */
function Avatar({
  pet, selected, side, onClick, imgUrl, projectedLevel,
}: {
  pet: InferencePet;
  selected: boolean;
  side: 'my' | 'enemy';
  onClick(): void;
  imgUrl?: string;
  /** ADR-383：场下替补「若现在换上」的预估等级（仅 changed 时传入）。 */
  projectedLevel?: number;
}) {
  const hasLevel = typeof pet.level === 'number' && pet.level > 0;
  const projected =
    typeof projectedLevel === 'number' && projectedLevel > 0 ? projectedLevel : undefined;
  const showProjected = projected !== undefined && (!hasLevel || projected > (pet.level as number));
  const levelText = showProjected
    ? `${hasLevel ? `Lv${pet.level}` : 'Lv?'}→${projected}`
    : hasLevel
      ? `Lv${pet.level}`
      : '—';
  const levelTitle = showProjected
    ? `当前 ${hasLevel ? `Lv.${pet.level}` : '等级未知'} → 若换上 Lv.${projected}`
    : hasLevel
      ? `Lv.${pet.level}`
      : '等级未知';
  return (
    <button
      type="button"
      className={petClasses(pet, selected, side)}
      onClick={onClick}
      aria-pressed={selected}
      aria-label={pet.name || '未揭示'}
      data-testid={`infer_avatar_${side}_${pet.slot}`}
    >
      <span className="ip-avatar-wrap">
        <span className="ip-ring">
          {imgUrl ? (
            <img src={imgUrl} alt="" draggable={false} />
          ) : (
            <span className="ip-initial">{pet.name ? pet.name.slice(0, 1) : '?'}</span>
          )}
        </span>
        {/* ADR-390 后续批（用户拍板「全部槽常显」）：战斗内等级角标；未知显 —（不猜）。
            ADR-383：场下替补有「若换上」预估时显示 `当前→预估`（阿布 combo 一眼可见）。 */}
        <span
          className={`ip-lv${hasLevel ? '' : ' unknown'}${showProjected ? ' projected' : ''}`}
          title={levelTitle}
        >
          {levelText}
        </span>
      </span>
    </button>
  );
}

/**
 * ADR-456 P0：常驻「本回合结算」区（每列一条，放受方 HP/状态/死线）。
 *
 * 只渲染主窗 Rust `battle_status_settlement` 的单点结果；不在这里算公式。
 * - 常驻显示：每项 DoT 层数/伤害、合计、冻结死线/免疫；
 * - 不致死也显示（用户口径 2026-12-04：「有些不会斩杀但也有伤害，可以帮忙计算」）；
 * - 「假设本回合不下场」只进 title/悬停，不占常驻视觉。
 */
function SettlementStrip({
  side, settlement, targetOnField, hasTarget,
}: {
  side: 'my' | 'enemy';
  settlement: StatusSettlementView | null;
  targetOnField: boolean;
  hasTarget: boolean;
}) {
  if (!hasTarget) return null;
  // 阵亡优先于「场下」：出战宠刚死时 onField 可能已转 false，不能读成替补。
  if (settlement?.fainted) {
    return <div className="ip-settle ip-settle-empty" data-testid={`settle_${side}`}>已阵亡</div>;
  }
  if (!targetOnField) {
    return <div className="ip-settle ip-settle-empty" data-testid={`settle_${side}`}>场下：不参与本回合结算</div>;
  }
  if (!settlement) {
    return <div className="ip-settle ip-settle-empty" data-testid={`settle_${side}`}>本回合结算不可用</div>;
  }
  const kindLabel: Record<string, string> = {
    poisonMark: '毒印', poison: '中毒', burn: '灼烧', parasite: '寄生',
  };
  const rows = settlement.statuses.filter((s) => s.stacks > 0 && s.total > 0);
  const freeze = settlement.freeze;
  const weatherText =
    settlement.weather === 'Snow'
      ? `雪天${settlement.weatherTurns > 0 ? `${settlement.weatherTurns}回合` : ''}`
      : '';
  const immuneSrc =
    freeze.immuneSource === 'type:ice'
      ? '冰系'
      : freeze.immuneSource === 'trait'
        ? '特性'
        : freeze.immuneSource === 'type+trait'
          ? '冰系+特性'
          : '';
  // 假设只进 title（悬停）；常驻不出现这行字（用户 2026-12-04 口径）。
  const title = [
    '假设这只本回合不下场（不换人/不回复）',
    settlement.weather === 'Snow' ? '雪天+2在回合末冻毙检查前' : '',
    '免疫只拦新施加，不清除已有层数',
    ...settlement.assumptions,
  ].filter(Boolean).join('；');
  return (
    <div className={`ip-settle ${side}`} data-testid={`settle_${side}`} title={title}>
      <div className="ip-settle-line">
        <span className={`ip-settle-side ${side}`}>{side === 'my' ? '我方' : '敌方'}</span>
        <span className="ip-settle-hp">
          HP {settlement.hp}/{settlement.maxHp}
        </span>
        {weatherText && <span className="ip-settle-weather">{weatherText}</span>}
        {rows.length === 0 && settlement.tickTotal === 0 && (
          <span className="ip-settle-none">无持续伤害</span>
        )}
        {rows.map((s) => (
          <span
            key={s.kind}
            className={`ip-settle-chip ${s.kind}`}
            title={`${kindLabel[s.kind] ?? s.kind} ${s.stacks}层 · 每次 ${s.perTick} × ${s.ticks}次`}
          >
            {kindLabel[s.kind] ?? s.kind}{s.stacks} <b>{s.total}</b>
            {s.kind === 'burn' ? '↘' : ''}
          </span>
        ))}
        {settlement.tickTotal > 0 && (
          <span className="ip-settle-total">结算 {settlement.tickTotal}</span>
        )}
      </div>
      {(freeze.stacks > 0 || freeze.immune || freeze.weatherReplacedByMeteor > 0 || freeze.weatherAdd > 0) && (
        <div className="ip-settle-line">
          {freeze.stacks > 0 ? (
            <span
              className={`ip-settle-chip freeze${settlement.hp < freeze.lineAfterWeather ? ' over' : ''}`}
              title={`冻结 ${freeze.stacks}层 · 每层死线 ${freeze.perLayer}${freeze.weatherAdd > 0 ? ` · 雪天+${freeze.weatherAdd}` : ''}`}
            >
              冻{freeze.stacks} 死线{freeze.lineAfterWeather}
              {freeze.weatherAdd > 0 ? `（雪天+${freeze.weatherAdd}）` : ''}
              {settlement.hp < freeze.lineAfterWeather ? ' · 已低于死线' : ''}
            </span>
          ) : freeze.weatherAdd > 0 ? (
            <span className="ip-settle-chip freeze" title={`雪天回合末 +${freeze.weatherAdd} 冻结`}>
              雪天+{freeze.weatherAdd}冻 死线{freeze.lineAfterWeather}
            </span>
          ) : null}
          {freeze.immune && (
            <span className="ip-settle-chip freeze-immune" title={`冻结免疫（${immuneSrc || '属性/特性'}）；只拦新施加，已有层照算`}>
              {freeze.stacks > 0 ? '免疫新增' : '冻结免疫'}
            </span>
          )}
          {freeze.weatherReplacedByMeteor > 0 && (
            <span className="ip-settle-chip meteor">
              雪天→星陨{freeze.weatherReplacedByMeteor}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** 技能格（3×3 内一格；点击 → 二级窗）。 */
function SkillTile({
  cell, selected, onClick, direction, devotionBonus, devotionBonusDetail, settlement,
}: {
  cell: SkillCell | null;
  selected: boolean;
  /** my = 我方出手打敌方（口径：**百分比**）；enemy = 敌方打我（口径：**数值**）。 */
  direction: 'my' | 'enemy';
  onClick(): void;
  /** ★ ADR-439 D6（用户 2026-12-01）：技能格只标「奉献」（顶部已有层数明细）；无 = 不标。 */
  devotionBonus?: string | null;
  /** 奉献加成明细（如「威力+80·连击+7·能耗−2」；ADR-439 D6 起只进 title/hover，不上格）。 */
  devotionBonusDetail?: string | null;
  /** ADR-456 P0：受方本回合末结算（存量 DoT + 冻结死线 + 雪天 + 免疫）。 */
  settlement?: StatusSettlementView | null;
}) {
  if (!cell) {
    return <div className="ip-tile ip-tile-empty" aria-hidden="true" />;
  }
  const dmg = cell.damage;
  // ★ ADR-367：主/副值 + % 区间配对由纯函数单点（formatSkillDamage，可单测）。
  // ★ ADR-377 G27-6：是否有预估也走单点判据（`typical>0 || pct>0`——愿力冲击预览可能
  // 只有百分比无绝对值；旧 `typical>0` 会把整格退回「—」）。
  // ★ ADR-404 B（用户口径 2026-11-24 调整）：有应对成功值 ⇒ **默认呈现应对值**（威胁按保守
  // 算），未应对值悬停 / 键盘聚焦才切换。旧口径默认未应对，且应对值在页模型里没有出口。
  // ADR-457：0 直伤攻击技只要带星陨构成，同样按「有伤害」进入构成块。
  const dmgStarfall = (dmg as SkillCellDamage | undefined)?.starfall;
  const hasBaseDamage = hasSkillDamage(dmg);
  const counterView = hasBaseDamage ? counterDamageOf(dmg) : undefined;
  const dmgView = hasBaseDamage ? (counterView ?? dmg) : null;
  const dmgText = hasBaseDamage && dmgView ? formatSkillDamage(dmgView, direction) : null;
  const baseText = hasBaseDamage && counterView ? formatSkillDamage(dmg, direction) : null;
  /**
   * ADR-457：星陨构成块跟随当前直伤视图——应对视图用引擎返回的 counterStarfall，
   * 未应对视图用普通 starfall；两者都不拿另一分支的数字冒充。
   */
  const starfall = counterView?.starfall ?? dmgStarfall;
  const useStarfallBlock = !!starfall && !cell.collapsed;
  const settlementTick = settlement?.tickTotal ?? 0;
  const starfallRequired = starfall?.requiredLayers ?? null;
  const starfallReady = !!starfall
    && (starfall.lethal
      || (starfallRequired != null && starfall.totalStacks >= starfallRequired));
  const starfallIcon = statusIconUrl('mark_xingyunyinji.png');
  const starfallTitle = starfall
    ? `｜预计伤害：直伤 ${dmgView?.typical ?? 0} + 星陨 ${starfall.damage}${
        settlementTick > 0 ? ` + 结算 ${settlementTick}` : ''
      } = ${starfall.combinedDamage}（${starfall.combinedPct.toFixed(1)}% 当前 HP）${
        starfall.lethal ? '；可击杀' : ''
      }；所需 ${starfallRequired ?? '>99'} 层，当前 ${starfall.totalStacks} 层${
        starfall.extraStacks > 0 ? `（含特性额外 ${starfall.extraStacks} 层）` : ''
      }`
    : '';
  // ADR-456 P0：本次施放新增异常（图鉴文案估算；应对视图跟随技能格默认视图）。
  const delta = cell.statusDelta ? statusDeltaForView(cell.statusDelta, !!counterView) : null;
  // ★ ADR-470 批3（2026-12-12 用户口径「引燃的层数可以直接算出来」）：状态技 tick 伤害投影
  // ——新增层数 × 目标侧 perLayer（引擎结算视图单点，含灼烧末次 floor 判别修正）。
  // 目标=我方时 maxHp/类型全已知（不依赖敌方六维）；目标=敌方按引擎注入值 ⇒ 估算语义。
  // 纯状态技（无直伤）此行即伤害预估本体；冻结投影为死线（不 tick）。
  const statusProjection = delta && settlement && !hasBaseDamage
    ? statusTickProjection(delta, settlement)
    : null;
  // 只有「直伤」或「本次新增」至少一项时才合成斩杀；纯存量 tick 交给常驻结算区，
  // 避免每个状态技都误显「结算斩杀」而不是本技能造成的。
  const combined = settlement && (dmgView || delta)
    ? combineSettlement(settlement, dmgView?.typical ?? 0, delta)
    : null;
  const isLethal = combined ? combined.lethal != null : !!(dmgView && dmgView.pct >= 100);
  const deltaParts = delta
    ? [
        delta.poison ? `毒+${delta.poison}` : '',
        delta.poisonMark ? `毒印+${delta.poisonMark}` : '',
        delta.burn ? `灼+${delta.burn}` : '',
        delta.freeze ? `冻+${delta.freeze}` : '',
        delta.parasite ? `寄+${delta.parasite}` : '',
      ].filter(Boolean)
    : [];
  const deltaTag = deltaParts.length > 0
    ? `${counterView ? '应对' : '本次'} ${deltaParts.join(' ')}`
    : null;
  const settleTitle = combined
    ? `｜本回合结算：直伤${combined.direct} + 存量${combined.stockTick}${
        combined.deltaTick ? ` + 本次${combined.deltaTick}` : ''
      } = ${combined.direct + combined.tickTotal}（假设目标本回合不下场）${
        combined.freezeStacksAfterWeather > 0
          ? `；冻结${combined.freezeStacksAfterWeather}层死线${combined.freezeLineAfterWeather}`
          : ''
      }`
    : '';
  const srcKind = cell.isWishStrike
    ? 'wish'
    : cell.evidence === 'observed' || cell.marker === 'confirmed'
      ? 'carried'
      : 'ref';
  const dmgToneClass = dmgText
    ? direction === 'my'
      ? isLethal
        ? ' dmg-my-lethal'
        : ' dmg-my'
      : isLethal
        ? ' dmg-en-lethal'
        : ' dmg-en'
    : ' dmg-status';
  // ★ 2026-11-28（用户纠正）：**推断 tab 只呈现预估**。协议「已发生」伤害不属于推断，
  // 不在此呈现（已发生值保留在回合记录/账本，供校对与语料）。
  return (
    <button
      type="button"
      className={`ip-tile${selected ? ' sel' : ''}${cell.collapsed ? ' ip-tile-collapsed' : ''}${srcKind === 'ref' ? ' ip-tile-ref' : ''}${cell.cooldown ? ' ip-tile-cd' : ''}${useStarfallBlock ? ' ip-tile-starfall' : ''}`}
      onClick={onClick}
      aria-pressed={selected}
      data-testid={`infer_skill_${cell.key}`}
      data-counter={counterView ? 'default' : undefined}
      title={`${cell.name}${cell.sourceText ? ` · ${cell.sourceText}` : ''}${
        !cell.collapsed ? `（${sourceLabelOf(cell)}）` : ''
      }${cell.cooldown ? `｜冷却中：剩余 ${cell.cooldown} 回合` : ''}${
        counterView && baseText
          ? `｜应对成功 ${dmgText!.main}${dmgText!.sub ? ` / ${dmgText!.sub}` : ''} · 未应对 ${baseText.main}${baseText.sub ? ` / ${baseText.sub}` : ''}`
          : ''
      }${cell.estimated ? `｜估算（${(cell.estimateAssumptions ?? []).join('；') || '按当前已知配置'}）` : ''}${
        devotionBonus
          ? `｜奉献加成${devotionBonusDetail ? ` ${devotionBonusDetail}` : ''}（伤害预估已含）`
          : ''
      }${useStarfallBlock ? starfallTitle : settleTitle}`}
    >
      <span className="ip-tile-icon">
        <SkillIcon name={cell.iconKey || cell.name} type={cell.type} isWishStrike={cell.isWishStrike} />
        {typeof cell.energyCost === 'number' && !cell.collapsed && (
          <span className="ip-tile-cost">{cell.energyCost}</span>
        )}
        {/* ★ ADR-451 D3：冷却中角标（剩余回合；引擎 skill_cooldowns 直出） */}
        {typeof cell.cooldown === 'number' && cell.cooldown > 0 && (
          <span className="ip-tile-cd-badge" title={`冷却中：剩余 ${cell.cooldown} 回合`}>
            CD {cell.cooldown}
          </span>
        )}
      </span>
      <span className="ip-tile-main">
        <span className="ip-tile-name-line">
          {!cell.collapsed && (
            <span
              className={`ip-src-dot src-${srcKind}`}
              title={sourceLabelOf(cell)}
              aria-hidden="true"
            />
          )}
          <span className="ip-tile-name-txt">{cell.name}</span>
        </span>
        {(devotionBonus || cell.estimated || deltaTag) && !cell.collapsed && (
          <span className="ip-tile-tags-inline">
            {cell.estimated && (
              <em
                className="ip-tile-tag ip-tile-tag-estimate"
                data-testid="infer_estimate_tag"
                title={(cell.estimateAssumptions ?? []).join(' / ') || '按当前已知配置估算'}
              >
                估算
              </em>
            )}
            {deltaTag && (
              <em
                className="ip-tile-tag ip-tile-tag-status"
                data-testid="infer_status_delta_tag"
                title={`本次施放新增异常（按图鉴文案估算；P1 换引擎）：${deltaParts.join(' ')}`}
              >
                {deltaTag}
              </em>
            )}
            {statusProjection && (
              <em
                className="ip-tile-tag ip-tile-tag-status-tick"
                data-testid="infer_status_tick_projection"
                title={`状态技 tick 伤害投影（按目标侧结算视图 perLayer；层数衰减/重施以结算区为准）${
                  statusProjection.freezeLine != null
                    ? `；冻结死线 ≈ ${statusProjection.freezeLine}`
                    : ''
                }`}
              >
                {statusProjection.parts
                  .map((pp) => `${pp.label}×${pp.layers} ⇒ ${pp.firstTick}`)
                  .join(' ')}
                {statusProjection.parts.length > 1
                  ? `（合计 ${statusProjection.firstTickTotal}）`
                  : ''}
                {statusProjection.freezeLine != null
                  ? `${statusProjection.parts.length > 0 ? ' ' : ''}冻死线≈${statusProjection.freezeLine}`
                  : ''}
              </em>
            )}
            {devotionBonus && (
              <em className="ip-tile-tag ip-tile-tag-devotion" data-testid="infer_devotion_bonus">
                {devotionBonus}
              </em>
            )}
          </span>
        )}
      </span>
      {useStarfallBlock && starfall ? (
        <>
          <span
            className={`ip-sfd${starfall.lethal ? ' lethal' : ''}`}
            data-testid="infer_starfall_expr"
          >
            {starfall.lethal && <span className="ip-sfd-ko">KO</span>}
            <span className="ip-sfd-label">预计伤害</span>
            <span className="ip-sfd-expr">
              <b>{dmgView?.typical ?? 0}</b>
              <i>+</i>
              <b className="ip-sfd-star">{starfall.damage}</b>
              {settlementTick > 0 && (
                <>
                  <i>+</i>
                  <b className="ip-sfd-dot">{settlementTick}</b>
                </>
              )}
            </span>
            <span className="ip-sfd-pct">{starfall.combinedPct.toFixed(1)}%</span>
          </span>
          <span
            className={`ip-sfr${starfallReady ? ' ready' : ''}`}
            data-testid="infer_starfall_req"
            title={starfallTitle}
          >
            {starfallIcon ? (
              <img src={starfallIcon} alt="星陨印记" />
            ) : (
              <span className="ip-sfr-star" aria-hidden="true">★</span>
            )}
            <span className="ip-sfr-num">
              {starfall.totalStacks}/{starfallRequired ?? '>99'}
              <span>层</span>
            </span>
          </span>
        </>
      ) : (
      <span className={`ip-tile-dmg${dmgToneClass}`}>
        {cell.collapsed ? (
          <b>…</b>
        ) : dmgText ? (
          counterView && baseText ? (
            <>
              <span className="ip-tile-view ip-tile-view-counter">
                <b>
                  {dmgText.main}
                </b>
                <i>
                  应对{dmgText.sub ? ` · ${dmgText.sub}` : ''}
                  {combined && combined.tickTotal > 0 ? ` · +结算 ${combined.tickTotal}` : ''}
                </i>
              </span>
              <span className="ip-tile-view ip-tile-view-base">
                <b>{baseText.main}</b>
                <i>未应对{baseText.sub ? ` · ${baseText.sub}` : ''}</i>
              </span>
            </>
          ) : (
            <>
              <b>
                {dmgText.main}
              </b>
              {(dmgText.sub || (combined && combined.tickTotal > 0)) && (
                <i>
                  {dmgText.sub ?? ''}
                  {combined && combined.tickTotal > 0
                    ? `${dmgText.sub ? ' · ' : ''}+结算 ${combined.tickTotal}`
                    : ''}
                </i>
              )}
            </>
          )
        ) : cell.defense ? (
          <b>−{Math.round(cell.defense.reduction * 100)}%</b>
        ) : combined && combined.tickTotal > 0 ? (
          <>
            <b>
              +结算 {combined.tickTotal}
            </b>
            {cell.statusEffectText && <i>{cell.statusEffectText}</i>}
          </>
        ) : (
          <>
            <b className={cell.damageNote ? 'ip-dmg-note' : undefined}>
              {cell.category === 'status' ? cell.statusEffectText ?? '变化' : cell.damageNote ?? '—'}
            </b>
            {cell.power ? (
              <i>威力 {cell.power}</i>
            ) : cell.shareText ? (
              <i>{cell.shareText}</i>
            ) : null}
          </>
        )}
      </span>
      )}
    </button>
  );
}

/**
 * ★ ADR-404 G+H：随机技候选二级卡（点技能条的「随机」格弹出）。
 *
 * 用户 2026-11-25：「其实可以单独做一个可点击的二级卡片呈现敌方当前可能随机到的技能的列表」。
 * 数据 = 主窗 `randomSkill`（`assistantSkillStrip` 装配：候选已按**对当前选中精灵**的预估伤害
 * 降序，证据分级随行——协议确证携带 / 使用率样本 / 可学未观测）。本组件只排版，不排序不造数。
 */
function RandomCandidatesCard({
  side, random, popStyle, onClose,
}: {
  side: 'my' | 'enemy';
  random: RandomSkillView;
  popStyle: CSSProperties | undefined;
  onClose(): void;
}) {
  const rule = MORPH_RANDOM_RULES[random.morphName];
  const morphEvidenceText =
    random.morphEvidence === 'confirmed'
      ? '变形技：协议确证携带'
      : random.morphEvidence === 'observed'
        ? '变形技：对局中观测到施放'
        : '变形技：推断携带（未确证）';
  const target = random.targetName || '当前出战';
  const stateText =
    random.previewState === 'ok'
      ? `按对「${target}」的预估伤害降序；有应对形态的按应对成功算`
      : random.previewState === 'partial'
        ? `部分候选未演算（图鉴缺条目 ${random.unresolved} 个）；其余按对「${target}」的预估伤害降序`
        : random.previewState === 'no_candidates'
          ? '候选池为空（协议 / 图鉴数据未就绪）'
          : `暂不可算：${random.reason ?? '原因未知'}——只列候选，不编数字`;
  return (
    <div className="ip-pop" style={popStyle} data-testid="infer_random_card" data-state={random.previewState}>
      <div className="ip-pop-head">
        <b>{side === 'enemy' ? '敌方' : '我方'}「{random.morphName}」的随机候选</b>
        <span className="src">{morphEvidenceText}</span>
        <button type="button" className="x" aria-label="关闭" onClick={onClose}>×</button>
      </div>
      <div className="ip-pop-body">
        <div className="ip-random-note">
          {rule?.ruleText ?? '—'} · 变形技本体不呈现，技能条显示威胁最高的一技
        </div>
        <div className="ip-random-rows">
          {random.candidates.map((c) => {
            const damage = threatCellDamage(c.threat);
            const text = damage ? formatSkillDamage(defaultDamageView(damage), side) : null;
            return (
              <div className="ip-random-row" key={c.name} data-rank={c.rank} data-origin={c.origin}>
                <span className="rank">{c.rank}</span>
                <span className="nm">{c.name}</span>
                <span className="v">
                  {damage && text ? (
                    <>
                      {c.rank === 1 ? <em>技能条显示</em> : null}
                      {damage.counter ? <em>应对</em> : null}
                      <b>{text.main}</b>
                      {text.sub ? <i>{text.sub}</i> : null}
                    </>
                  ) : (
                    <i>{c.power > 0 ? `威力 ${c.power}` : '未演算'}</i>
                  )}
                </span>
                <span className="ev">{candidateEvidence(c)}</span>
              </div>
            );
          })}
        </div>
        <div className="ip-pop-foot">{stateText}</div>
      </div>
    </div>
  );
}

/** 主组件。二级窗以绝对定位图层渲染在本组件根内（不撑高、不进文档流末尾）。 */
export default function InferencePage(props: InferencePageProps) {
  const { model, direction, mySlot, enemySlot, requestVariants } = props;
  const [selectedSkill, setSelectedSkill] = useState<string | null>(null);
  const [variants, setVariants] = useState<VariantsPreview | null>(null);
  /**
   * ★ 2026-12-02：防御技减伤表（生成产物；加载失败 = null ⇒ 防御格不标数字，不猜）。
   * 只在挂载时取一次（模块级 Promise 缓存，失败不重试避免每帧打网络）。
   */
  const [defenseData, setDefenseData] = useState<DefenseCandidateFile | null>(null);
  useEffect(() => {
    let alive = true;
    void loadDefenseCandidates().then((d) => {
      if (alive) setDefenseData(d);
    });
    return () => {
      alive = false;
    };
  }, []);
  /** ADR-404 F：最近一次请求的拒算原因码（有 variants 时为 null）。 */
  const [variantsReason, setVariantsReason] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [popAnchor, setPopAnchor] = useState<{ top: number } | null>(null);
  /**
   * ADR-316 D3：威胁条点击 → 打开该技三场景。
   *
   * 威胁条是「敌攻」视角的数据，点击要先把方向切到敌方，再按技能名在**下一帧**的
   * 敌方技能格里定位并打开二级窗（方向由父层持有，不能同步重渲染）。
   * 敌方 7 格里没有该技（威胁候选截断）时只切方向，不假装打开。
   */
  const [pendingThreat, setPendingThreat] = useState<string | null>(null);

  /**
   * ★ 2026-11-13 局7 P1-1：**技能格与号位块同源**。
   *
   * 旧实现：技能格走 `buildInferenceModelFromView` 的 mySkills/enemySkills（带入配置 →
   * 协议 → 引擎 → 使用率 → 愿力 的拼装），号位块走 Rust `skill_board`（引擎携带面 +
   * 传动序）⇒ 同一只精灵在上下两处显示**不同集合与不同顺序**，用户实机反复反馈
   * 「下方是对的、上方不对」。
   *
   * 现规则：**选中槽有 board 就用 board**（按 board `slot` 排序 = 传动后真实号位序），
   * board 缺席（引擎会话未建/该槽无数据）才回落到原拼装面 —— 回落不是猜测，是如实降级。
   * 结构上「上方 = 下方」不再可能不一致。
   */
  /**
   * ★ 2026-11-13 局7 P2：**焦点默认跟随场上，点击才钉**。
   *
   * 旧实现：`mySlot/enemySlot` 由父组件持有、初值 0、**只有点击会改**、从不跟场上同步
   * ⇒ 换人/首领化后标题与技能面停在旧宠（用户实机：「场上已经是独角兽了，选中还是方舟」）。
   * 现规则：未手动钉选时，选中槽 = 该侧 `onField` 那只（`toPet` 已按 activeName 标好）；
   * 点击 = 钉住（想看替补）；点回场上那只 = 解除钉选、恢复跟随。
   *
   * ★ 2026-11-24 用户裁定（实机「我方场上精灵为什么一直圈的是花衣蝶」）：**钉选不跨换人
   * 存活**。旧实现点过一次替补后 `pin` 永久为真，此后无论场上怎么换人都钉死在那一只——
   * 与「场上凡是有精灵切换，都默认视角换到场上，不管是我方还是敌方」直接冲突。
   * 现规则：任一侧场上槽变化 ⇒ **两侧钉选一并解除**（看的是「当前对局」，不是某一只）。
   * 钉选仍可临时看替补，但下一次换人即回到场上。
   */
  const [pinMy, setPinMy] = useState(false);
  const [pinEnemy, setPinEnemy] = useState(false);
  // ★ 2026-11-28（用户「敌方精灵换上场之后为什么不跟随」）：出战位优先用**协议真值槽**
  // （DTO `activeSlot`）；旧实现只按 onField（= 名字匹配产物）⇒ 昵称/物种不同串或换人后
  // 名字未归一时恒 -1，于是推断页钉在旧槽不动。activeSlot 越界时回落 onField。
  const slotInRange = (v: number | undefined, pets: Array<{ name: string }>): number =>
    typeof v === 'number' && v >= 0 && v < pets.length ? v : -1;
  const activeMySlot = (() => {
    const byTruth = slotInRange(model.mySide.activeSlot, model.mySide.pets);
    return byTruth >= 0 ? byTruth : model.mySide.pets.findIndex((p) => p.onField);
  })();
  const activeEnemySlot = (() => {
    const byTruth = slotInRange(model.enemySide.activeSlot, model.enemySide.pets);
    return byTruth >= 0 ? byTruth : model.enemySide.pets.findIndex((p) => p.onField);
  })();
  /** ★ ADR-404 G+H：打开中的随机候选卡（点「随机」格弹出；同格再点 = 关闭）。 */
  const [randomCard, setRandomCard] = useState<{ side: 'my' | 'enemy'; key: string } | null>(null);
  /**
   * ★ ADR-404 G+H：**选中场下精灵时，拼装面里只有「跟随当前选中精灵」的格才可信**。
   *
   * 拼装面（`model.mySkills` / `enemySkills`）是按**出战那只**组装的：携带面、使用率 / 威胁参考、
   * 我方愿力格全是出战宠的数据。旧实现把它们原样追加到场下精灵的板行后面 ⇒ 场下精灵的技能条里
   * 混进出战宠的参考技和愿力伤害（错数字比没数字更贵）。现在只搬两类「跟随选中精灵」的格：
   * - 随机格：主窗按推断页选中的精灵算（`assistantSkillStrip`，出击者 = 本侧选中、受击 = 对侧选中）；
   * - 敌方愿力威胁格（`wish|threat`）：同上，且还取决于我方当前选中的受击精灵。
   *
   * **一致性校验**：回流是异步的（点选 → 主窗重算 → 回包），所以必须等主窗回显的
   * `stripFocusSlot` 与当前选中槽对上才用——对不上就先不显示这几类格，绝不拿按别的精灵算出来的数顶上
   * （回流事件丢失时表现为「不出格」而不是「出错数」）。选中的就是出战那只时整面照用。
   */
  /**
   * ★ 2026-11-28：主窗回显一致性判据。
   *
   * 旧实现「场上看 null、场下看具体槽」——而推断页**现在恒发具体槽**（含出战那只），
   * 让主窗用 `slotMap` 精确映射引擎下标（敌方换人后名字不可靠，这正是「不跟随」的根因）。
   * 兼容旧回显：具体槽相等即通过；回显 null 且该槽就是当前出战位也通过。
   */
  const stripFocusMatches = (side: 'my' | 'enemy', slot: number): boolean => {
    const activeSlot = side === 'my' ? activeMySlot : activeEnemySlot;
    const echoed = model.stripFocusSlot[side];
    if (echoed === slot) return true;
    return echoed === null && slot === activeSlot;
  };
  /**
   * ★ 2026-12-15（实机「花衣蝶最后看起来像合并了铠甲虫的技能」）：旧实现 `slot === activeSlot
   * || activeSlot < 0` 把「出战槽未知」等同「选中槽 = 出战槽」⇒ 出战槽 -1 的窗口（阵亡换人 /
   * 出战未确认）里把按**引擎当前宠**组装的拼装面整面返回 ⇒ 追加到选中宠板行后面出现别只的技能。
   * 判定收敛到纯函数 `scopeFallbackCells`（出战槽未知只留「跟随选中精灵」的格）。
   */
  const focusScopedFallback = (side: 'my' | 'enemy', slot: number, fallback: readonly SkillCell[]): SkillCell[] => {
    const activeSlot = side === 'my' ? activeMySlot : activeEnemySlot;
    // 敌方愿力威胁格的受击方 = 我方当前选中的精灵，所以它还要求我侧回显一致。
    const defenderOk = side !== 'enemy' || stripFocusMatches('my', effMySlot);
    return scopeFallbackCells(
      side,
      slot,
      activeSlot,
      stripFocusMatches(side, slot),
      defenderOk,
      fallback,
    );
  };
  // 任一侧场上槽变化 ⇒ 两侧钉选一并解除（上面注释的 2026-11-24 裁定）。
  // 仅在「确有场上精灵」（槽 ≥ 0）时触发：阵亡强制换人间隙槽为 -1，此时不清钉选
  // （用户可能正趁间隙看替补选谁上），等新宠入场那拍再回到场上。
  // ★ 2026-11-26 用户口径（设置项「视角自动跟随」，默认开）：
  //   - 开：换人 ⇒ 视角自动回到该侧场上（下方逻辑不变）；
  //   - 关：**保持用户点选的精灵**，只有「被点选的那只阵亡/不在场」才回场上。
  const focusAuto = model.focusAutoFollow !== false;
  useEffect(() => {
    if (!focusAuto) return;
    if (activeMySlot >= 0 || activeEnemySlot >= 0) {
      setPinMy(false);
      setPinEnemy(false);
    }
    // 故意只依赖两个槽位：换人 = 槽位变，这是唯一要响应的信号。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMySlot, activeEnemySlot, focusAuto]);
  // ★ ADR-450 D2（2026-12-03 用户口径）：阵亡强制换人窗口 ⇒ 页内焦点**直接落到换人候选首位**
  //（数据源 = ADR-244 forcedSwitch：引擎 sessionSwitchOptions 已按价值网/未排序；不做第二套推荐）。
  // 无候选（pending/空）⇒ 保持原选中（不猜）；用户点选（pin）优先于自动。
  const forcedSwitch = model.forcedSwitch ?? null;
  const forcedMySlot =
    forcedSwitch?.active && forcedSwitch.candidates.length > 0
      ? forcedSwitch.candidates[0]?.petIndex
      : undefined;
  const forcedSlotValid =
    typeof forcedMySlot === 'number' &&
    forcedMySlot >= 0 &&
    forcedMySlot < model.mySide.pets.length;
  const effMySlot =
    activeMySlot < 0 && !pinMy && forcedSlotValid
      ? (forcedMySlot as number)
      : pinMy || activeMySlot < 0
        ? mySlot
        : activeMySlot;
  const effEnemySlot = pinEnemy || activeEnemySlot < 0 ? enemySlot : activeEnemySlot;
  // ★ ADR-442（2026-12-01 实机 T6「切我方精灵没有伤害预估」）：**钉选目标阵亡 ⇒ 立刻释放**，
  // 不再只在「关闭自动跟随」时检查。事故：敌方钉在已阵亡的龙息帕尔上，选中我方后备精灵
  // 时主窗按「打尸体」算 ⇒ `pet not combatant` ⇒ 整面「—」；页面 VS 却显示当前场上。
  useEffect(() => {
    if (pinMy) {
      const p = model.mySide.pets[effMySlot];
      if (!p || p.fainted) setPinMy(false);
    }
    if (pinEnemy) {
      const p = model.enemySide.pets[effEnemySlot];
      if (!p || p.fainted) setPinEnemy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinMy, pinEnemy, effMySlot, effEnemySlot, model.mySide.pets, model.enemySide.pets]);
  // ★ ADR-404 G+H：把「当前选中的精灵」回流主窗（钉选了场下精灵 ⇒ 该槽；否则 null = 跟随场上）。
  // 随机技格与敌方愿力威胁格在主窗按它算，所以选中的精灵一变就要重算（主窗收到即重建 DTO）。
  const { onStripFocusChange } = props;
  // ★ 2026-11-28：**恒发具体槽**（含出战那只）——主窗据此用 slotMap 精确映射引擎下标；
  // null 只在该侧无有效槽时发（主窗回落引擎当前位）。敌方换人 ⇒ activeSlot 变 ⇒ eff 变 ⇒ 重算。
  useEffect(() => {
    onStripFocusChange?.('my', pinSlotOrNull(effMySlot));
  }, [onStripFocusChange, effMySlot]);
  useEffect(() => {
    onStripFocusChange?.('enemy', pinSlotOrNull(effEnemySlot));
  }, [onStripFocusChange, effEnemySlot]);
  // ★ ADR-439 D2：把「本页实际选中的槽」上抛（速度线据此高亮同一只；含初始值，不只变化时）。
  const { onEffectiveSlots } = props;
  useEffect(() => {
    onEffectiveSlots?.(effMySlot, effEnemySlot);
  }, [onEffectiveSlots, effMySlot, effEnemySlot]);
  const buildCells = (side: 'my' | 'enemy', slot: number): SkillCell[] => {
    const board = (side === 'my' ? model.skillBoards?.my : model.skillBoards?.enemy)?.[
      String(slot)
    ];
    const rows = (board?.skills ?? []).slice().sort((a, b) => a.slot - b.slot);
    const fallback = side === 'my' ? model.mySkills : model.enemySkills;
    /* ★ 2026-11-24 用户反馈（B1 包实机「当我选中我方的其他非场上精灵的时候，为什么没有
       伤害预估」）：引擎伤害预览 `fallback`（`preview_skill_damages`）**只算当前出战那一只**
       ⇒ 选中场下精灵时每格都查不到 ⇒ 全部显示「—」。
       修：选中槽为**场下**时，改读 ADR-383 的「替补入场预估」（`benchEntryPreviews`，
       引擎克隆状态 + 真实公式逐技能演算，rows[] 与引擎预览同口径）。该 DTO 对所有场下槽
       都已产出（`changed` 只是下方替补卡的显示闸，不是数据闸），这里只接线不重算。
       命中顺序：`index`（= 引擎行动面下标，与预览同槽位空间）→ 技能名。场上精灵不走此路。 */
    const benchRows = (side === 'my' ? effMySlot : effEnemySlot) === slot
      ? model.benchEntryPreviews?.[side]?.[String(slot)]?.rows
      : undefined;
    const benchByIndex = new Map((benchRows ?? []).map((r) => [r.index, r] as const));
    const benchByName = new Map((benchRows ?? []).map((r) => [r.name, r] as const));
    /**
     * ★ 2026-11-26（实机「我方伤害没呈现」「点后备精灵虫群伤害没变化」）：**选中对逐技预估**。
     *
     * 与旧链路的差别：旧链路只算引擎当前出战那只（T1 协议未定出战 / 用户点场下精灵时名字对不上
     * ⇒ 全「—」），且不换受击对象（点敌方后备精灵伤害不变）。这里是主窗用引擎 `skills_against`
     * 对「本侧选中攻方 × 对侧选中受方」逐技演算的结果，**与板行同序**（按 slot 升序）。
     *
     * 闸门：两侧回显槽位都必须与当前选中一致（回流异步 / 事件丢失时宁可不显示，不出错数）。
     */
    const selection = side === 'my' ? model.mySelectionPreview : model.enemySelectionPreview;
    const selectionUsable =
      !!selection
      && selection.state !== 'unavailable'
      && selection.rows.length > 0
      && stripFocusMatches('my', effMySlot)
      && stripFocusMatches('enemy', effEnemySlot);
    // ★ 2026-11-13 局11：撤「敌方以协议携带面为准」覆盖（局9 未提交稿）。
    // 立项依据是对拍日志「敌方引擎面 2 技 vs 协议 5 技」——该 truth 侧已证实是
    // getProtocolClusterForSlot 段基反推**串侧取到我方携带面**的污染证据（我方
    // 幻影灵菇的技能被当敌方真值）。「敌方面不全」这一前提不成立，覆盖整块移除；
    // 敌方面证据链修复后如需再立，必须先有正确归侧的对拍数据。
    // ★ ADR-404 G+H：钉选了场下精灵时，拼装面（按出战那只组装）里没有它自己的随机格 ⇒
    // 用主窗为「选中的精灵」算好的数据现装一格（回显一致才用），排在它的其它候选之前。
    const random = side === 'my' ? model.myRandomSkill : model.enemyRandomSkill;
    const activeSlot = side === 'my' ? activeMySlot : activeEnemySlot;
    const pinnedBench = slot !== activeSlot && activeSlot >= 0;
    const randomUsable = !!random && stripFocusMatches(side, slot);
    const scopedCandidates = (): SkillCell[] => {
      const list = focusScopedFallback(side, slot, fallback);
      if (randomUsable && random && pinnedBench) {
        const shown = new Set(list.map((c) => canonSkillName(c.name)));
        list.unshift(...randomSkillCells(random, (n) => shown.has(canonSkillName(n))));
      }
      return list;
    };
    if (rows.length === 0) {
      // ★ 2026-11-14 局12（用户第 N 次：「还是有撞击」）：**回落面也要过占位闸**。
      // fallback 来自页模型（引擎面/协议面），其中可能含空槽默认动作「撞击」「聚能」
      // 或 pak 代号名（水1/S3…）。此前只在页模型侧过滤一条路径，这里再兜一层，
      // 保证任何来源都不把占位动作当技能格上屏（单点判据 import，不另造名单）。
      // ★ ADR-404 G+H：场下精灵只保留「跟随选中精灵」的格（见 focusScopedFallback）。
      return scopedCandidates().filter((c) => !isPlaceholderSkillName(c.name));
    }
    const byName = new Map(fallback.map((c) => [c.name, c] as const));
    // ★ ADR-363（2026-11-19）：板行**证据分级**——CORR-RECOG-035「引擎预填/猜测不得压过
    // 真值、不把默认 4 技冒充实际携带」。板行源 = 引擎 carried_skills；技能面来源
    //（PanelSnapshot.skillsKind，槽 1..6）为 carried/pool（协议/带入确认）才标 ✓ 已携带，
    // engine/assumed/none ⇒ ? 未观测候选（带伤害预估，来源写明）；来源缺席时旧口径回落
    //（我方=带入/协议常态、敌方=推断常态）。
    // ★ ADR-364（局25 实机「角标哪去了」定因二）：面板来源表按**宠槽**（1..6）键，
    // 旧实现却拿**技能行**号位（r.slot，1..4）去查 ⇒ 串键/漏键（宠物 3 的行读宠物 1..4
    // 的来源）。宠槽是本函数 slot 参数（0 基）⇒ `slot + 1`；整板一种来源，只查一次。
    const faceKind = model.panelSkillsKind?.[side]?.[String(slot + 1)];
    /**
     * ★ 2026-11-28（用户「大部分还是 —」定因）：选中对预估按 **skillId / 规范名**建索引对齐。
     * 旧实现按 `selection.rows[rowIdx]` 下标对齐——只要主窗因图鉴缺条目丢了任一行（partial），
     * 后面所有行整体错位、`selAligned` 全 false ⇒ 退回「只算出战那只」的旧链路 ⇒ 大面积 —。
     */
    const selById = new Map<number, NonNullable<typeof selection>['rows'][number]>();
    const selByName = new Map<string, NonNullable<typeof selection>['rows'][number]>();
    if (selectionUsable && selection) {
      for (const row of selection.rows) {
        if (row.skillId > 0) selById.set(row.skillId, row);
        if (row.name) selByName.set(canonSkillName(row.name), row);
      }
    }
    const cells = rows.map((r): SkillCell => {
      const k = faceKind;
      // ★ 2026-11-20（用户「振翅还是虫蛊 / 还是没有伤害预估」）：板行名先按 **skillId**
      // 走协议权威名（SKILL_CONF 优先），再按旧名别名正名；伤害预估优先按 **skillIndex**
      // 与引擎预览对齐（与 `SkillDamagePreviewItem.index` 同一槽位空间），名字只作兜底。
      // 旧实现只按 `r.name` 查 fallback —— 图鉴旧名（虫蛊/相位移动）与引擎预览名不一致即
      // 整格无伤害，正是「十个版本还在犯」的同一条链。
      const idNum = r.skillId != null ? Number(r.skillId) : NaN;
      const displayName =
        (Number.isFinite(idNum) ? protocolSkillNameOf(idNum) : null) ?? canonSkillName(r.name);
      const faceConfirmed = k ? k === 'carried' || k === 'pool' : side === 'my';
      // ★ 2026-11-26（实机「我方伤害没呈现」「点后备精灵虫群伤害没变化」）：**选中对预估优先**。
      // 主窗按「本侧选中攻方 × 对侧选中受方」逐技算好，且与板行同序（按 slot 升序）⇒ 按**下标**
      // 对齐（并用 skillId 做安全校验：板行内容变了 / 载荷陈旧 ⇒ 该行回落旧链路）。
      // 旧链路（live / benchRow）只在选中对预估缺席时使用；`idxCell` 增加名字校验防串格。
      const rowId = Number(r.skillId);
      const selRow =
        (Number.isFinite(rowId) && rowId > 0 ? selById.get(rowId) : undefined)
        ?? selByName.get(canonSkillName(displayName));
      const selAligned = !!selRow;
      const idxCellRaw =
        typeof r.skillIndex === 'number' && r.skillIndex >= 0
          ? fallback.find((c) => c.skillIndex === r.skillIndex)
          : undefined;
      // 名字也吻合才认索引命中（同一空格里的不同技能不得互相顶替）。
      const idxCell =
        idxCellRaw
        && (idxCellRaw.name === displayName || idxCellRaw.name === r.name)
          ? idxCellRaw
          : undefined;
      // ★ ADR-367（局26 实机「伤害还是没有预估」）：**有真预览才用**——旧实现拿
      // effectivePower（威力）兜底冒充伤害，实机把「威力130」显示成裸数字「130」，
      // 用户读作「还是没有预估」。威力改由副行如实标注「威力 N」。
      const live = (idxCell ?? byName.get(displayName) ?? byName.get(r.name))?.damage;
      // ★ 2026-11-24：选中场下精灵 ⇒ 引擎只算出战位，`live` 查不到 ⇒ 改读替补入场预估
      // （ADR-383，引擎克隆状态真实公式演算，与预览同口径：damage=绝对值 / hp_percent=占HP%）。
      // 预估只有单一最可能值、无区间 ⇒ 不带 pctMin/pctMax（不造区间）。`live` 优先（场上精灵）。
      // ★ 匹配以**技能名**为准：预估的 `index` 是在「替补已切到出战位」的克隆状态上枚举的，
      // 与号位板在真实状态上对场下那只枚举的下标**不保证同一空间**（出战者才有愿力授予技
      // 等）。盲信 index 会把 A 技的伤害贴到 B 技格上——错数字比没数字更贵。index 仅在名字
      // 也吻合时作为同名多技（连击段/变形槽）的消歧，不单独作为命中依据。
      const benchRow =
        benchByName.get(r.name)
        ?? benchByName.get(displayName)
        ?? (() => {
          const byIdx = r.skillIndex != null ? benchByIndex.get(r.skillIndex) : undefined;
          return byIdx && (byIdx.name === r.name || byIdx.name === displayName) ? byIdx : undefined;
        })();
      // ★ ADR-404 B：替补行同样带应对值（`benchRowDamage` 与实时预览同一判据）。
      // ★ 2026-11-26：选中对预估（selAligned）是三路里唯一「按当前选中的攻守双方算」的来源，优先。
      const selectedPreview = selAligned && selRow ? selectionRowDamage(selRow) : undefined;
      const benchPreview = benchRow ? benchRowDamage(benchRow) : undefined;
      const truthPreview = selectedPreview ?? live ?? benchPreview;
      // ADR-457：星陨构成只在**直伤取自当前出战对的引擎预览行**时挂载；选中替补/换人
      // 预估是另一组攻守，层数/构成不可挪用（错数字比没数字更贵）。
      // ADR-457：星陨构成已由主窗镜像写入 `SkillCell.damage.starfall`（preview v2 行）；
      // 只在直伤确实取自当前出战对的引擎预览时才消费，选中替补/换人预估不挪用。
      // 受方必须是**当前出战**那只（选中替补时 `live` 仍是场上对的旧预估，不能挪用）。
      const targetIsActive = side === 'my'
        ? activeEnemySlot >= 0 && effEnemySlot === activeEnemySlot
        : activeMySlot >= 0 && effMySlot === activeMySlot;
      const truthFromLive =
        targetIsActive && !selectedPreview && live !== undefined && truthPreview === live;
      const starfall = truthFromLive ? live?.starfall ?? null : null;
      // ★ ADR-423 P0.5：真值预估缺席 ⇒ 用薄预估（Rust `battle_quick_damage`）兜底，
      // 并**必须**标「估算」+ 假设（它不是引擎真值，不进决策链）。
      const quickSlot = (side === 'my' ? model.mySide.quickDamage : model.enemySide.quickDamage)?.[
        String(slot)
      ];
      const quickRow = quickSlot?.byId?.[String(r.skillId)];
      const quickPreview =
        quickRow && quickRow.totalDamage > 0
          ? { typical: quickRow.totalDamage, pct: quickRow.hpPercent }
          : undefined;
      const usedQuick = !hasSkillDamage(truthPreview) && !!quickPreview;
      const preview = hasSkillDamage(truthPreview) ? truthPreview : quickPreview;
      // ADR-377 G27-6：判据单点（有百分比也算；两者都缺才不显示）。
      const dmg = hasSkillDamage(preview)
        ? { ...preview, ...(starfall ? { starfall } : {}) }
        : undefined;
      const power = typeof r.effectivePower === 'number' && r.effectivePower > 0 ? r.effectivePower : undefined;
      // ★ ADR-367：类别归一（单点纯函数）；引擎缺失时按名查技能目录；
      // 都查不到 = undefined（渲染「—」）。旧实现 ?? 'status' ⇒ 攻击技显「变化」。
      const category =
        normalizeSkillCategory(r.category) ?? normalizeSkillCategory(getSkillMetaByName(displayName)?.category);
      // ADR-456 P0：板行也要带本次新增异常层数（板行自身无 description，按名查官方文案）。
      const statusDelta = parseSkillStatusDelta(getSkillMetaByName(displayName)?.description);
      return {
        key: `board|${r.slot}|${displayName}`,
        name: displayName,
        iconKey: displayName,
        type: r.type ?? '',
        category,
        energyCost: r.effectiveEnergyCost,
        marker: faceConfirmed ? 'confirmed' : 'unknown',
        evidence: faceConfirmed ? 'observed' : 'prior',
        sourceText:
          r.transmission > 0
            ? `${r.slot}号位 · 传动${r.transmission}`
            : faceConfirmed
              ? `${r.slot}号位 · 已携带（协议/带入）`
              : `${r.slot}号位 · 引擎推演（未校准，非实际携带）`,
        ...(power ? { power } : {}),
        damage: dmg,
        ...(statusDelta ? { statusDelta } : {}),
        ...(usedQuick
          ? { estimated: true as const, estimateAssumptions: quickRow?.assumptions ?? [] }
          : {}),
        shareText: undefined,
      };
    });
    // ★ ADR-377 G27-6：号位板行（真携带面）+ 决策期授予技格（愿力冲击）。
    // 愿力冲击不在 carried_skills() ⇒ 板行永远没有它；旧实现「板存在即只渲染板行」把
    // 这一格连同引擎伤害预估整段丢掉（局27 实机「愿力冲击伤害没有呈现」根因）。
    // 只追加显式标记格（不按名字猜、不补使用率/威胁候选）。
    // ★ ADR-377 G27-1（2026-11-21）：板行之后补拼装面的候选格（随机/参考/威胁，面完整后
    // 只剩随机——由 composeSkillSlots 单点裁定）。
    // ★ ADR-404 G+H（用户 2026-11-25）：顺序 = **板行 → 愿力 → 随机 / 参考候选**——单列滚动区里
    // 「愿力恒占最后一格」= 滚到最下面才看得到。另外变形技本体（借用 / 复写 / 取念）不占格：
    // 用户原话「即使协议里有，我们也不应该呈现随机技能的本身」，它的格位由随机候选格接管。
    // 只在「随机格确实会顶上」时才隐藏本体那一行（主窗回显与本槽一致）——回显没对上 / 旧载荷时
    // 保留原格，不丢信息。场下精灵只搬「跟随选中精灵」的格。
    const stripCells = randomUsable && random
      ? cells.filter((c) => canonSkillName(c.name) !== random.morphName)
      : cells;
    const candidates = scopedCandidates();
    // ★ ADR-544 D3（2026-12-25 实机「银月狼王只剩泥浆铠甲/地刺」）：板行（引擎携带面）
    // 与协议已确认面可能不一致（会话重建后引擎只剩观测 2 技、协议面 4 技）。旧实现
    // `appendComposedCandidateCells` 跳过 observed/confirmed 格（视为板行职责）⇒ 协议
    // 已确认但板行缺失的技被静默丢弃。此处先把它们按原序并到板行之后（同名保留板行），
    // 再交愿力/候选单点函数补齐。
    const boardWithObserved = mergeObservedCellsIntoBoard(stripCells, candidates);
    const composed = appendComposedCandidateCells(appendWishStrikeCell(boardWithObserved, candidates), candidates);
    /**
     * ★ ADR-423 P0.5 V2：使用率候选技能没有板行 ⇒ 用主窗按同一薄公式算好的**按名**估算补上
     * （标「估算」）。只补「还没有任何伤害」的候选格，已有真值预估的格一律不动。
     */
    const quickByName = (side === 'my' ? model.mySide.quickDamage : model.enemySide.quickDamage)?.[
      String(slot)
    ]?.byName;
    if (!quickByName) return composed;
    return composed.map((c) => {
      if (c.damage || c.estimated) return c;
      const q = quickByName[canonSkillName(c.name)];
      if (!q || q.totalDamage <= 0) return c;
      return {
        ...c,
        damage: { typical: q.totalDamage, pct: q.hpPercent },
        estimated: true as const,
        estimateAssumptions: q.assumptions ?? [],
      };
    });
  };
  /**
   * ★ ADR-379（局27 G27-3「敌方已揭示的技还是标参考」）：**协议面成员升级**。
   *
   * 根因：桌面 Rust 适配层从不装配 `PanelSnapshot.skills`/`skillsKind`
   * （`panel_truth_state.rs` 头注「v1 已知缺口」）⇒ 快照每槽恒 `none` ⇒ 上方 `faceConfirmed`
   * 在桌面端**恒假** ⇒ 板行两侧一律「参考」，协议已携带/已观测的技也标不上。
   *
   * 修法（只升级、不降级；判定单点 `resolveSkillFaceEvidence`）：主窗页模型随 DTO 下发
   * **协议面名**（ADR-370 锚定后的面）⇒ 板行名在面里 ⇒ 证据升为 `observed`（✓ 已携带）；
   * 不在面里 = 引擎推断，维持 `prior`。已确认格/愿力格/变形格等非 `prior` 一律原样
   *（绝不把已确认面降回参考）。
   */
  const withFaceEvidence = (
    side: 'my' | 'enemy',
    slot: number,
    cells: SkillCell[],
  ): SkillCell[] => {
    const faceNames = (side === 'my' ? model.skillFaceNames?.my : model.skillFaceNames?.enemy) ?? [];
    if (faceNames.length === 0) return cells;
    const slotKind = model.panelSkillsKind?.[side]?.[String(slot + 1)];
    return cells.map((c) => {
      if (c.evidence !== 'prior' || c.marker !== 'unknown') return c;
      const r = resolveSkillFaceEvidence({
        side,
        skillName: c.name,
        faceNames,
        slotKind,
        canon: canonSkillName,
      });
      if (r.evidence !== 'observed') return c;
      return {
        ...c,
        marker: 'confirmed',
        evidence: 'observed',
        sourceText: c.sourceText
          ? c.sourceText.replace('引擎推演（未校准，非实际携带）', '已携带（协议/带入）')
          : c.sourceText,
      };
    });
  };
  // ★ ADR-442：选中对不可算的**可读原因**（目标阵亡 / 我方阵亡）——旧实现只有裸「—」，
  // 用户无法区分「引擎没数据」与「这一对本来就不该算」。
  const pairDamageNote = (() => {
    const mp = model.mySide.pets[effMySlot];
    const ep = model.enemySide.pets[effEnemySlot];
    const myDead = !mp || mp.fainted;
    const enDead = !ep || ep.fainted;
    if (myDead && enDead) return '双方已阵亡';
    if (enDead) return '目标已阵亡';
    if (myDead) return '我方已阵亡';
    return undefined;
  })();
  const withDamageNote = (list: SkillCell[]): SkillCell[] =>
    pairDamageNote
      ? list.map((c) => (!c.damage && !c.estimated && c.category !== 'status' ? { ...c, damageNote: pairDamageNote } : c))
      : list;
  /**
   * ★ 2026-12-02（用户「防御技能都没有什么呈现」）：给防御技格补减伤标记。
   *
   * 数据源 = 生成产物 `overlay_defense_candidates.json` 的 `defense_skills`（技能名 → 减伤率，
   * 出自种子库/PVP 先验；只标比例，不做任何伤害乘算）。命中即把格归为 `defense` 并在格上
   * 显示 `−X%`；点击时再请主窗按引擎减伤通道逐条演算对方攻击技的伤害范围。
   */
  const withDefense = (list: SkillCell[]): SkillCell[] =>
    list.map((c) => {
      if (c.damage || c.estimated) return c;
      const meta = defenseData ? defenseSkillMetaOf(defenseData, c.name) : null;
      if (!meta) return c;
      return { ...c, category: 'defense' as const, defense: { reduction: meta.reduction } };
    });
  const myCells = withDamageNote(withDefense(withFaceEvidence('my', effMySlot, buildCells('my', effMySlot))));
  const enemyCells = withDamageNote(withDefense(withFaceEvidence('enemy', effEnemySlot, buildCells('enemy', effEnemySlot))));
  /** 兼容旧引用（威胁条定位仍用当前方向的面）。 */
  const actingCells = direction === 'my' ? myCells : enemyCells;

  useEffect(() => {
    if (!pendingThreat || direction !== 'enemy') return;
    const idx = model.enemySkills.findIndex((c) => c.name === pendingThreat);
    setPendingThreat(null);
    if (idx < 0) return;
    const cell = model.enemySkills[idx];
    const el = rootRef.current?.querySelector<HTMLElement>(
      `[data-testid="infer_skill_${cell.key}"]`,
    );
    if (cell && el) void onSkillClick(cell, el);
    // onSkillClick 依赖 selectedSkill/direction，故意不入依赖：本 effect 只在待办名/方向变化时跑。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingThreat, direction, model.enemySkills]);
  // ★ ADR-393 附：`pets` 可能为空数组（名单未就绪 / 身份判反 ⇒ roster 整列为空）⇒ 两值可为
  // undefined。类型如实标可空，让 tsc 把所有无守卫解引用指出来（崩溃条 natureText 的根治）。
  const myPet: InferencePet | undefined = model.mySide.pets[effMySlot] ?? model.mySide.pets[0];
  const enemyPet: InferencePet | undefined = model.enemySide.pets[effEnemySlot] ?? model.enemySide.pets[0];
  /**
   * ADR-457：顶部状态行按**出战宠**归属（不是选中宠）——用户 2026-12-04 拍板
   * 「状态跟持有方」；选中场下宠时不能把场下状态冒充场上。
   */
  const activeMyPet = activeMySlot >= 0 ? model.mySide.pets[activeMySlot] : undefined;
  const activeEnemyPet = activeEnemySlot >= 0 ? model.enemySide.pets[activeEnemySlot] : undefined;

  const onSkillClick = useCallback(
    async (cell: SkillCell, el: HTMLElement) => {
      // ★ ADR-404 G+H：三场景二级窗与随机候选卡互斥（同一时刻只开一个浮层）。
      setRandomCard(null);
      if (selectedSkill === cell.key) {
        setSelectedSkill(null);
        setVariants(null);
        setVariantsReason(null);
        setPopAnchor(null);
        return;
      }
      setSelectedSkill(cell.key);
      setVariants(null);
      setVariantsReason(null);
      setLoading(true);
      // 二级窗锚：技能格上方（grid 之上），底边不越过 tab（CSS clamp）。
      const grid = el.closest('.ip-grid');
      if (grid) {
        const gridTop = (grid as HTMLElement).offsetTop;
        setPopAnchor({ top: Math.max(34, gridTop - 4) });
      }
      try {
        // ★ 2026-12-02（用户新功能）：防御技格 ⇒ 请主窗反过来算「对方攻击技被此防御技
        // 挡下」的伤害范围；其余格仍是原三场景（我方打敌方 / 敌方打我方）。
        const defReduction = cell.defense?.reduction
          ?? (defenseData ? defenseSkillMetaOf(defenseData, cell.name)?.reduction : undefined);
        // 类别已判为防御但减伤率未加载 ⇒ 明确拒算（绝不按 0% 减伤假装演算）。
        if (cell.category === 'defense' && typeof defReduction !== 'number') {
          setVariants(null);
          setVariantsReason('defense_meta_unavailable');
          return;
        }
        /**
         * ★ 2026-12-02：防御场景走引擎 `preview_skill_variants`，只演算**双方当前出战位**
         * （引擎口径）。选中场下精灵时不能拿场上那只的减伤冒充它——如实拒算。
         */
        const selectedSlot = direction === 'my' ? effMySlot : effEnemySlot;
        const activeSlot = direction === 'my' ? activeMySlot : activeEnemySlot;
        if (typeof defReduction === 'number' && activeSlot >= 0 && selectedSlot !== activeSlot) {
          setVariants(null);
          setVariantsReason('defense_bench_unsupported');
          return;
        }
        const defenseSkill =
          typeof defReduction === 'number'
            ? { name: cell.name, reduction: defReduction }
            : undefined;
        const res = await requestVariants({
          attackerSide: direction,
          skillName: cell.name,
          skillJson: {
            name: cell.name,
            power: 0, // 主窗从图鉴/引擎快照补真威力（装配层职责）
            type: cell.type,
            category: cell.category === 'attack' ? 'physical' : cell.category,
            energy_cost: cell.energyCost,
          },
          ...(defenseSkill ? { defenseSkill } : {}),
        });
        setVariants(res.preview);
        setVariantsReason(res.preview ? null : res.reason);
      } finally {
        setLoading(false);
      }
    },
    [direction, requestVariants, selectedSkill, defenseData, effMySlot, effEnemySlot, activeMySlot, activeEnemySlot],
  );

  /** ★ ADR-404 G+H：点「随机」格 ⇒ 弹候选二级卡（数据随 DTO 已到，不发请求）；同格再点 = 关闭。 */
  const openRandomCard = (side: 'my' | 'enemy', cell: SkillCell, el: HTMLElement) => {
    setSelectedSkill(null);
    setVariants(null);
    setVariantsReason(null);
    if (randomCard?.key === cell.key) {
      setRandomCard(null);
      setPopAnchor(null);
      return;
    }
    setRandomCard({ side, key: cell.key });
    // 浮层锚点与三场景二级窗同口径：该侧技能区之上（底边不越过 tab，由 CSS clamp）。
    const grid = el.closest('.ip-grid');
    if (grid) setPopAnchor({ top: Math.max(34, (grid as HTMLElement).offsetTop - 4) });
  };

  /**
   * ★ ADR-404 G+H（用户 2026-11-25：「技能受奉献影响的伤害主要是啃咬和虫群」）：受奉献加成技能的
   * **当前加成**标注。名单与每层规则值 = 引擎导出（`devotionConsumers`，前端不自备名单）；
   * 层数 = 该侧队伍级奉献累计（与奉献面板同一份归并）。引擎未就绪 / 相关三类都 0 层 ⇒ 不标。
   */
  const devotionBonusFor = (
    side: 'my' | 'enemy',
    cell: SkillCell | null,
  ): { tag: string; detail: string } | null => {
    if (!cell || cell.collapsed) return null;
    const name = canonSkillName(cell.name);
    const rule = (model.devotionConsumers ?? []).find((c) => c.name === name);
    if (!rule) return null;
    // ADR-439 D6：格上只标「奉献」（tag），明细走 hover（detail）。
    const detail = devotionBonusParts(
      rule,
      side === 'my' ? model.mySide.devotions : model.enemySide.devotions,
    );
    return detail ? { tag: '奉献', detail } : null;
  };

  /** ADR-383：场下替补「若现在换上」的预估等级（仅 supported + changed 时给头像角标）。 */
  const projectedLevelOf = (
    side: 'my' | 'enemy',
    slot: number,
    onField: boolean,
  ): number | undefined => {
    if (onField) return undefined;
    const pv = model.benchEntryPreviews?.[side]?.[String(slot)];
    return pv?.supported && pv.changed ? pv.projected_level : undefined;
  };

  /**
   * ★ ADR-393 附：`p` 可为 `undefined`（该侧 `pets` 为空——名单未就绪的开局瞬间 / 身份判反
   * 导致 roster 整列为空）。旧签名声明非空但调用方传 `pets[0]`，空数组 ⇒ 读 `.natureText`
   * 抛错 ⇒ **整页崩溃**（实机崩溃条 `overlay crash: Cannot read properties of undefined
   * (reading 'natureText')`，把「数据暂空」升级成「面板全灭」）。数据暂空是合法态 ⇒ 显式
   * 空态，不猜值（L1-019）。
   */
  // ADR-436 D4 / CORR-UI-039：性格/特性仅呈现已确定非空项（未定不铺 6 行占位），
  // 并且与下方「奉献独立行」在语义与布局上彻底分隔。
  const cfgTagsOf = (p: InferencePet | undefined, side: 'my' | 'enemy'): string[] => {
    if (!p) return [];
    const tags: string[] = [];
    // ★ 2026-12-01（用户「从来没看到过敌方性格个体推断」的显示层定因二）：
    // 旧实现对敌方要求 `natureKnown`（= 候选去重后**恰好 1 个**）才显示性格，多候选被
    // 整段隐藏；现按页模型已有的诚实文案显示（单解=「性格 X+/Y-」，多解=「性格候选×N」）。
    const nat = p.natureText ?? '';
    if (nat && nat !== '—' && nat !== '未知') tags.push(nat);
    const trait = side === 'enemy' ? p.traitNameByForm : p.traitName;
    if (trait && trait !== '按形态' && trait !== '—') tags.push(trait);
    // 个体：敌方优先显示 belief 反解区间（已按用户刻度、只列收窄维），无 belief 才回落
    // obsBasis（未揭示槽的占位说明）。旧实现只读 obsBasis ⇒ 已算好的 ivText 永远不上屏。
    const iv = p.ivText ? withIvPrefix(p.ivText) : p.obsBasis;
    if (iv && iv !== '—' && iv !== '推断中') tags.push(iv);
    return tags;
  };
  const myCfgTags = cfgTagsOf(myPet, 'my');
  const enCfgTags = cfgTagsOf(enemyPet, 'enemy');
  const hasAnyCfg = myCfgTags.length > 0 || enCfgTags.length > 0;

  // ADR-436 D4：奉献独立成行，且默认仅展示 >0 层（全 0 时整行隐藏，消除开局 10 个 ×0 噪声）。
  const myDevNonZero = devotionChips(model.mySide.devotions, false);
  const enDevNonZero = devotionChips(model.enemySide.devotions, false);
  const hasAnyDevotion = myDevNonZero.length > 0 || enDevNonZero.length > 0;

  const popStyle: CSSProperties | undefined = popAnchor
    ? { top: popAnchor.top }
    : undefined;

  return (
    <div className="ip-root" ref={rootRef} data-testid="inference_page">
      {/* ADR-436 D4：顶部固定区（头像带 + 性格/特性非空行 + 独立奉献行），
          下方左右技能列各自独立滚动，滚技能时不把头像滚出视野。 */}
      <div className="ip-top-fixed">
        <div
          className="ip-roster"
          style={{ gridTemplateColumns: 'minmax(0,1fr) 26px minmax(0,1fr)' }}
        >
          <div className="ip-side">
            {model.mySide.pets.map((p, i) => (
              <Avatar key={`my${p.slot}`} pet={p} side="my" selected={i === effMySlot}
                imgUrl={avatarUrlForPet(p)}
                projectedLevel={projectedLevelOf('my', i, p.onField)}
                onClick={() => {
                  props.onSlotChange('my', i);
                  setPinMy(i !== activeMySlot);
                }} />
            ))}
          </div>
          <span className="ip-vs" aria-hidden="true">VS</span>
          <div className="ip-side">
            {model.enemySide.pets.map((p, i) => (
              <Avatar key={`en${p.slot}`} pet={p} side="enemy" selected={i === effEnemySlot}
                imgUrl={avatarUrlForPet(p)}
                projectedLevel={projectedLevelOf('enemy', i, p.onField)}
                onClick={() => {
                  props.onSlotChange('enemy', i);
                  setPinEnemy(i !== activeEnemySlot);
                }} />
            ))}
          </div>
        </div>

        {/* ADR-457：状态行按持有方（我方/敌方）各一条，放头像下；
            不再挂在攻击列下（旧实现把敌方中毒显示在我方列，用户 2026-12-04 实报）。 */}
        <div className="ip-statusrow" data-testid="infer_status_row">
          <SettlementStrip
            side="my"
            settlement={model.statusSettlement?.my ?? null}
            targetOnField={!!activeMyPet?.onField && !activeMyPet?.fainted}
            hasTarget={!!activeMyPet}
          />
          <SettlementStrip
            side="enemy"
            settlement={model.statusSettlement?.enemy ?? null}
            targetOnField={!!activeEnemyPet?.onField && !activeEnemyPet?.fainted}
            hasTarget={!!activeEnemyPet}
          />
        </div>

        {/* 语义行①：单宠性格/特性（仅显已确定非空项，未定不占位） */}
        {hasAnyCfg && (
          <div className="ip-cfgs" data-testid="infer_cfg_strip">
            <div className="ip-cfg my" data-testid="infer_cfg_my">
              {myCfgTags.map((tag, i) => (
                <span className="ip-cfg-pill my" key={`mc-${i}`}>{tag}</span>
              ))}
            </div>
            <div className="ip-cfg en" data-testid="infer_cfg_enemy">
              {enCfgTags.map((tag, i) => (
                <span className="ip-cfg-pill en" key={`ec-${i}`}>{tag}</span>
              ))}
            </div>
          </div>
        )}

        {/* 语义行②：队伍级奉献（独立成行，与单宠性格/特性分隔；全 0 时默认隐藏） */}
        {hasAnyDevotion && (
          <div className="ip-devotions" data-testid="infer_devotions">
            <span className="ip-devotions-label">奉献</span>
            <div className="ip-devotions-col my" data-testid="infer_devotions_my">
              {myDevNonZero.map((c) => (
                <span className="ip-devotion-chip my" key={c.key} title={`我方奉献 · ${c.label}×${c.count}`}>
                  {c.label}×{c.count}
                </span>
              ))}
            </div>
            <span className="ip-devotions-div" aria-hidden="true" />
            <div className="ip-devotions-col enemy" data-testid="infer_devotions_enemy">
              {enDevNonZero.map((c) => (
                <span className="ip-devotion-chip en" key={c.key} title={`敌方奉献 · ${c.label}×${c.count}`}>
                  {c.label}×{c.count}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* ADR-383：场下替补的「若现在换上」预估（只读 DTO；仅 changed 时显示）。 */}
        {(['my', 'enemy'] as const).map((side) => {
          const slot = side === 'my' ? effMySlot : effEnemySlot;
          const preview = model.benchEntryPreviews?.[side]?.[String(slot)];
          const pet = side === 'my' ? myPet : enemyPet;
          if (!preview?.supported || !preview.changed || !pet || pet.onField) return null;
          return (
            <BenchEntryPreviewCard
              key={`bench-${side}`}
              side={side}
              petName={pet.name}
              preview={preview}
            />
          );
        })}
      </div>

      {/* 下方技能区：横宽 ≥640px 左右并排各自独立滚动；窄竖 <640px 上下排布各自独立滚动 */}
      <div className="ip-dual">
        {(['my', 'enemy'] as const).map((side) => {
          const cells = side === 'my' ? myCells : enemyCells;
          const atkPet = side === 'my' ? myPet : enemyPet;
          const defPet = side === 'my' ? enemyPet : myPet;
          const atkName = atkPet?.displayName || atkPet?.name || (side === 'my' ? '我方' : '敌方');
          const defName = defPet?.displayName || defPet?.name || (side === 'my' ? '敌方' : '我方');
          // ADR-456 P0：本列受方 = 对侧在场精灵；结算只对场上目标生效（场下不参与回合末）。
          const targetSettlement = side === 'my' ? model.statusSettlement?.enemy : model.statusSettlement?.my;
          const targetOnField = !!defPet?.onField && !defPet?.fainted;
          const settlementForTiles = targetOnField ? targetSettlement ?? null : null;
          return (
            <section className="ip-dual-col" key={`dual-${side}`}>
              <div className={`ip-dual-head ${side}`}>
                <span className="dot" />
                <span className="pair">{atkName} → {defName}</span>
                <span className="sub">
                  {side === 'my' ? '占敌HP%' : '对己伤害'}
                </span>
              </div>
              <div className="ip-grid dual" data-testid={`infer_grid_${side}`}>
                {cells.slice(0, 7).map((cell, i) => {
                  const devotion = devotionBonusFor(side, cell);
                  return (
                  <SkillTile
                    key={cell.key ?? `empty${side}${i}`}
                    direction={side}
                    cell={cell}
                    selected={randomCard?.key === cell.key || selectedSkill === cell.key}
                    devotionBonus={devotion?.tag ?? null}
                    devotionBonusDetail={devotion?.detail ?? null}
                    settlement={settlementForTiles}
                    onClick={() => {
                      const el = rootRef.current?.querySelector<HTMLElement>(
                        `[data-testid="infer_skill_${cell.key}"]`,
                      );
                      if (!cell || !el) return;
                      if (cell.marker === 'random') {
                        openRandomCard(side, cell, el);
                        return;
                      }
                      void onSkillClick(cell, el);
                    }}
                  />
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      {/* ★ 2026-11-12 用户裁决（局3 #7/#9）：**号位与传动常驻区块**（B 补齐 A 的能力）。
          此前只在点头像的二级窗里可见 ⇒ 用户看不到"当前实际号位/传动结果"，只能看技能格
          （技能格按优先级序排，不是号位）。数据 = Rust `skill_board` 直出，本块只排版。 */}
      {(() => {
        const side = direction;
        const pet = side === 'my' ? myPet : enemyPet;
        if (!pet) return null;
        const board: SkillBoardView | undefined =
          (side === 'my' ? model.skillBoards?.my : model.skillBoards?.enemy)?.[String(pet.slot)];
        if (!board) return null;
        const rows = (board.skills ?? []).slice().sort((a, b) => a.slot - b.slot);
        /**
         * ★ 2026-11-13 局7 P1-4：**无传动技就不该出现"传动"这块**（对齐 A 面板
         * `hasTransmission` 门槛）。旧实现无条件渲染 ⇒ 用户看到「一只没有传动技的精灵
         * 也占一大块位置，还给出 3 回合'后续号位'变化」，而那种变化在引擎里其实不会发生。
         * 判定 = 该宠任一技能 `transmission > 0`（板行自带该字段）或本回合确有传动发生。
         */
        const hasTransmission =
          rows.some((r) => (r.transmission ?? 0) > 0)
          || (board.lastTransmissionChanges ?? []).length > 0;
        if (!hasTransmission) return null;
        return (
          <div className="ip-trans" data-testid="infer_transmission_block">
            <div className="ip-trans-head">
              <b>号位与传动</b>
              <span className="src">
                {pet.displayName || pet.name || '—'} · 实际号位
                {board.slotOrderFrozen ? '（场下冻结）' : ''}
              </span>
            </div>
            {rows.length > 0 ? (
              <div className="ip-trans-rows">
                {rows.map((sk) => (
                  <div key={`${sk.slot}-${sk.skillIndex}`} className="ip-trans-row">
                    <span className="slot">{sk.slot}号位</span>
                    <span className="nm">
                      {sk.name}
                      {/* ★ ADR-377 G27-2：变形槽来源（借用/复写/取念 本回合随机到的队友技） */}
                      {sk.morphTag ? `（${sk.morphTag}变形）` : ''}
                    </span>
                    <span className="meta">
                      {(sk.transmission ?? 0) > 0 ? `传动${sk.transmission} · ` : ''}
                      威力 {sk.effectivePower}
                      {sk.positionPowerBonus ? `（号位 +${sk.positionPowerBonus}）` : ''} · 能耗{' '}
                      {sk.effectiveEnergyCost}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="ip-trans-foot">无号位板技能行（该帧未产出）</div>
            )}
            {(board.lastTransmissionChanges ?? []).length > 0 && (
              <div className="ip-trans-foot">
                本回合传动：{(board.lastTransmissionChanges ?? []).join('；')}
              </div>
            )}
            {/* 场下冻结（slotOrderFrozen）：号位不随回合变化 ⇒ 未来推演无意义，不呈现。 */}
            {!board.slotOrderFrozen && (board.previewNames ?? []).length > 0 && (
              <div className="ip-trans-foot">
                下回合预览：
                {(board.previewNames ?? [])
                  .map((names, i) =>
                    (board.turn ?? 0) > 0
                      ? `第${(board.turn ?? 0) + i + 1}回合 ${names.join('/')}`
                      : `后续第${i + 1}回合 ${names.join('/')}`,
                  )
                  .join(' · ')}
                （不含特性锁定/覆写）
              </div>
            )}
          </div>
        );
      })()}
      {selectedSkill && (
        <div className="ip-pop" style={popStyle} data-testid="infer_popover">
          <div className="ip-pop-head">
            <b>{actingCells.find((c) => c.key === selectedSkill)?.name}</b>
            <span className="src">
              {isDefensePreview(variants)
                ? `${direction === 'my' ? '我方' : '敌方'}防御 · 对方攻击技被挡下`
                : direction === 'my'
                  ? '我方 · 打敌方出战'
                  : '敌方候选 · 打我方出战'}
            </span>
            <button
              type="button"
              className="x"
              aria-label="关闭"
              onClick={() => {
                setSelectedSkill(null);
                setVariants(null);
                setVariantsReason(null);
                setPopAnchor(null);
              }}
            >×</button>
          </div>
          {loading && <div className="ip-pop-body">演算中…</div>}
          {/* ★ 2026-12-02（用户新功能）：防御技能场景——对方每个攻击技被此防御技挡下的伤害范围。 */}
          {!loading && variants && isDefensePreview(variants) && (
            <div className="ip-pop-body" data-testid="infer_defense_scenarios">
              {variants.rows.length === 0 ? (
                <div className="ip-pop-foot">对方当前没有可演算的攻击技（携带面未就绪）</div>
              ) : (
                variants.rows.map((r) => (
                  <div className="ip-scene" key={r.name}>
                    <span className="k">{r.name}</span>
                    <b>{r.damage}</b>
                    <i>{r.hp_percent_min}~{r.hp_percent_max} · {r.hp_percent}%</i>
                  </div>
                ))
              )}
              <div className="ip-pop-foot">
                {`${variants.defense_skill} −${Math.round(variants.reduction * 100)}% · 按引擎减伤通道逐技演算（% 以防御方最大 HP 为分母；仅当前场上双方）`}
              </div>
            </div>
          )}
          {!loading && variants && !isDefensePreview(variants) && (
            <div className="ip-pop-body">
              <div className="ip-scene">
                <span className="k">直接命中</span>
                <b>{variants.normal?.damage ?? '—'}</b>
                <i>
                  {variants.normal
                    ? `${variants.normal.hp_percent_min}~${variants.normal.hp_percent_max} · ${variants.normal.hp_percent}%`
                    : ''}
                </i>
              </div>
              {(variants.after_defense ?? []).map((d) => (
                <div className="ip-scene" key={d.name}>
                  <span className="k">{d.name} −{Math.round(d.reduction * 100)}%</span>
                  <b>{d.damage}</b>
                  <i>{d.hp_percent_min}~{d.hp_percent_max} · {d.hp_percent}%</i>
                </div>
              ))}
              {variants.counter && (
                <div className="ip-scene">
                  <span className="k">应对成功</span>
                  <b>{variants.counter.damage}</b>
                  <i>{variants.counter.hp_percent}%</i>
                </div>
              )}
              <div className="ip-pop-foot">
                {direction === 'enemy'
                  ? `我方候选防御 ${(variants.after_defense ?? []).map((d) => d.name).join(' / ') || '无'}`
                  : '被挡场景按敌方候选防御技演算（引擎减伤通道）'}
              </div>
            </div>
          )}
          {!loading && !variants && (
            // ★ ADR-404 F（用户实机「不出现应对的伤害反而出现：暂无演算数据（wasm 未就绪或
            // 无会话）」）：旧文案把一切失败都说成 wasm 没就绪——失实。最常见的拒因是阵亡
            // 换人间隙的「出战位不可战」（引擎只算当前出战位）。现按回包的原因码如实显示。
            <div className="ip-pop-body" data-testid="infer_variants_unavailable" data-reason={variantsReason ?? undefined}>
              {variantsUnavailableText(variantsReason)}
            </div>
          )}
        </div>
      )}

      {/* ★ ADR-404 G+H：随机候选二级卡（点「随机」格弹出；与三场景二级窗互斥）。 */}
      {randomCard && !selectedSkill
        ? (() => {
            const random = randomCard.side === 'my' ? model.myRandomSkill : model.enemyRandomSkill;
            if (!random) return null;
            return (
              <RandomCandidatesCard
                key={`random-${randomCard.side}`}
                side={randomCard.side}
                random={random}
                popStyle={popStyle}
                onClose={() => {
                  setRandomCard(null);
                  setPopAnchor(null);
                }}
              />
            );
          })()
        : null}

      {/* ADR-316 D4 头像二级窗（配置详情 + 号位/传动板）已于 2026-11-24 按用户裁定移除：
          「点击我方精灵和敌方精灵不要出现这个卡片，没用啊，还挡视线」。
          配置详情主面板配置条已有；号位/传动板暂无呈现入口（数据仍由 Rust skill_board 产出并随 DTO 下发，
          见 ADR-399 §「移除」）。 */}
      {/* ADR-316 D3：受击威胁条（Rust `threat_ko_rows` 单点直出，≤4 条；KO 未知显 ?）。
          空数组/缺省 ⇒ 整条不渲染（不补 0、不猜）。 */}
      {(model.threatRows ?? []).length > 0 && (
        <div className="ip-threat" data-testid="infer_threat_strip">
          <span className="k">受击威胁</span>
          {(model.threatRows ?? []).map((t) => (
            <button
              key={`threat-${t.name}`}
              type="button"
              className="ip-threat-row"
              title={`${t.name}：${t.min === t.max ? t.damage : `${t.min}-${t.max}`} 伤害 · ${
                t.hpPctMin === t.hpPctMax ? `${t.hpPctMin}%` : `${t.hpPctMin}%-${t.hpPctMax}%`
              }（按最可能伤害估 KO 回合）`}
              onClick={() => {
                // 点威胁条 = 打开该技三场景：先切敌方攻向，再由 effect 按名定位技能格。
                props.onDirectionChange('enemy');
                setPendingThreat(t.name);
              }}
            >
              <span className="n">{t.name}</span>
              <span className="v">
                {t.koTurns == null ? '?' : `${t.koTurns} 回合`}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
