// @theme-fixed: 战斗域固定视觉语言（血条/伤害描边字/天气与技能图标），不随应用主题；主题相关取色仍走 colors.*（ADR-274 §9.12）
/**
 * 服务端协议事件 → 彩色文本行视图（共享模块）。
 *
 * 文案规则对齐 Flutter battle_feature BattleEventTile._eventToView：
 * - 解析 {kind, payload}，按 kind 映射事件行文案（wire→文案映射收敛 UI 层）
 * - player_id/pet_id 经权威 state 反查名字（兜底「玩家XXXX/未知精灵XXXX」，不裸奔 ID）
 * - 我方/敌方通过侧别字段区分（蓝/红），关键行（暴击/应对/倒下/复活）加粗高亮
 * - 未知 kind 兜底「未知事件: kind」，不丢弃
 *
 * 文案 i18n（2026-09-10 BV）：行模板与 label map 走双轨（label=简体中文兜底 + i18nKey），
 * 经 i18next.t 取词、键缺失回退 label（对齐 shared-ui typeColors 先例）；
 * 插值变量统一 {{name}}/{{num}}（禁 {{count}}，避开 i18next 复数机制）。
 * 参考端无 i18n 体系（中文裸串），本批是补 web 自有 i18n 的洞而非抄参考端文案。
 *
 * 消费方：BattleLogSheet（完整战报）/ TurnEventBanner（回合浮层）/ BattleDetailPage（结构化战报 tile）。
 * 2026-09-08 自 BattleLogSheet 抽出（B7/B18 复用，防三处复制粘贴）。
 */
import { useEffect, useState } from 'react';
import { colors, battleState } from '@loyshowdown/shared-ui';
import i18next from 'i18next';
import { loadSkillCatalog } from '../../data/skillCatalog';
import { normalizeResonanceKind } from './resonanceKind';

/** 服务端协议事件（对齐 battle-protocol BattleEvent：kind + payload + phase?）。
 * 2026-10-30（回合动态分阶段呈现）：payload 放宽为可选——本地引擎链路（wasm/ffi
 * finish_json 的 events，battle_event_to_json 平铺形状）字段直接在事件顶层，
 * 与 wire 的 payload 嵌套形状在 eventToView 内统一兼容。
 * 2026-11-11：类型与解析器迁往 `wireEvent.ts`（纯模块，node:test 可直接锁真实链路——
 * 旧 `payload: e.payload ?? {}` 会把扁平事件字段全丢，本地链路动效/战报零命中），
 * 此处保留既有出口兼容，消费方零改动。 */
import { parseEventsJson as parseEventsJsonImpl } from './wireEvent';
import type { WireEvent } from './wireEvent';
export const parseEventsJson = parseEventsJsonImpl;
export type { WireEvent };

/** 单行渲染视图（文本 + 颜色 + 侧别 + 是否加粗，对齐 Flutter _EventView）。
 * isPhaseHeader = 阶段头行（phase_start，消费方渲染为分组小标题而非普通事件行）。 */
export interface EventLineView {
  text: string;
  color: string;
  side: 'me' | 'opp' | 'none';
  bold?: boolean;
  isPhaseHeader?: boolean;
}

/** 双轨标签条目（label=简体中文兜底；i18nKey=翻译键，消费点 t() 回退 label，对齐 shared-ui typeColors 先例） */
export interface I18nLabelEntry {
  label: string;
  i18nKey: string;
}

/** 双轨映射取词：翻译键命中走译文，键缺失回退中文 label；脏 wire 值未命中映射时原样返回 */
export function labelOf(map: Record<string, I18nLabelEntry>, key: string): string {
  const entry = map[key];
  if (!entry) return key;
  return i18next.t(entry.i18nKey, { defaultValue: entry.label });
}

/** 行模板取词（键必有 zh/en 双语，键缺失时显式回退由 labelOf 双轨语义兜住 label map，模板键不加 defaultValue） */
function tx(key: string, options?: Record<string, unknown>): string {
  return i18next.t(key, options);
}

/** 安全取 payload 字符串字段 */
function s(payload: Record<string, unknown>, key: string): string {
  const v = payload[key];
  return typeof v === 'string' ? v : '';
}

/** 安全取 payload 数值字段 */
function n(payload: Record<string, unknown>, key: string): number {
  const v = payload[key];
  return typeof v === 'number' ? v : 0;
}

/** 安全取 payload 布尔字段 */
function b(payload: Record<string, unknown>, key: string): boolean {
  return payload[key] === true;
}

// ── 会话AD（2026-09-09，P2）：技能名解析（裸 skill_name 兜底翻译）──
// 服务端 skill_name 多为中文现名，但兜底技能（teamToServerSpec TACKLE_SKILL id='tackle'）
// 等场景可能下发原始 id → 直接渲染裸串。解析顺序：技能图鉴（gameSkillId / 名称）→
// i18n 兜底键（skill_name_<raw>）→ 原样返回。

/** 技能名解析器（原始 skill_name 串 → 展示名） */
export type SkillNameResolver = (raw: string) => string;

/** 由技能图鉴条目构建解析器（图鉴加载失败传 null/空 → 仅 i18n 兜底键） */
export function buildSkillNameResolver(entries: Array<{ gameSkillId: number; name: string }> | null | undefined): SkillNameResolver {
  const byGameId = new Map<number, string>();
  const byName = new Map<string, string>();
  for (const e of entries ?? []) {
    byGameId.set(e.gameSkillId, e.name);
    byName.set(e.name, e.name);
  }
  return (raw) => {
    if (!raw) return '';
    const asId = Number.parseInt(raw, 10);
    if (Number.isFinite(asId)) {
      const hit = byGameId.get(asId);
      if (hit) return hit;
    }
    if (byName.has(raw)) return byName.get(raw) as string;
    const key = `skill_name_${raw}`;
    if (i18next.exists(key)) return i18next.t(key);
    return raw;
  };
}

/** 全局解析器（SPA 单实例；由消费方在技能图鉴加载后注册，未注册 = 原样透传，
 * BattleLogSheet/TurnEventBanner 等既有调用方零改动获得解析） */
let globalSkillNameResolver: SkillNameResolver | null = null;

/** 注册全局技能名解析器（幂等，后注册覆盖） */
export function registerSkillNameResolver(resolver: SkillNameResolver): void {
  globalSkillNameResolver = resolver;
}

/** 解析 skill_name 展示名（显式 resolver 优先，其次全局注册，兜底原样返回） */
function resolveSkillName(raw: string, explicit?: SkillNameResolver): string {
  if (explicit) return explicit(raw);
  if (globalSkillNameResolver) return globalSkillNameResolver(raw);
  return raw;
}

/** 冷启动兜底 hook（N4-②）：BattleDetailPage 等直进页面不经 OnlineBattlePage，
 * 全局注册器永不存在 → 显式传 resolver。目录加载完成后 setState 触发重渲染，
 * 首帧已渲染的裸 id 行自动补齐；未就绪返回 undefined → eventToView 回退全局注册，
 * OnlineBattlePage 既有路径零改动。loadSkillCatalog 内存缓存幂等，多消费点共享一次加载。 */
export function useSkillNameResolver(): SkillNameResolver | undefined {
  const [resolver, setResolver] = useState<SkillNameResolver | undefined>(() => globalSkillNameResolver ?? undefined);
  useEffect(() => {
    if (resolver) return;
    let cancelled = false;
    loadSkillCatalog()
      .then((list) => {
        if (cancelled) return;
        const built = buildSkillNameResolver(list);
        registerSkillNameResolver(built); // 幂等全局注册，惠及其他未迁移消费点
        setResolver(built);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [resolver]);
  return resolver;
}

/** 事件 → 行视图（文案规则对齐 Flutter BattleEventTile._eventToView，ID→名字反查后拼装；
 * skillNameOf 可选显式技能名解析，缺省用全局注册解析器，未注册原样透传）
 *
 * `sideOfPet`（2026-11-10 修，ADR-336 前置）：`attacker_id` 是**精灵 id**（引擎
 * `skill_phase_resolver` 填 `spec.id`），不是玩家 id。原实现把它交给 `playerNameOf`
 * 与 `myPlayerId` 比较 ⇒ 攻方名显示为「未知玩家」、侧别色条恒为敌方色。
 * 传入本回调后：攻方名走 `petNameOf`，侧别按「这只精灵是不是我的」判定。
 * 不传则保持旧行为（兼容未迁移消费方）。 */
export function eventToView(ev: WireEvent, petNameOf: (id: string) => string, playerNameOf: (id: string) => string, myPlayerId: string | null, skillNameOf?: SkillNameResolver, sideOfPet?: (petId: string) => 'me' | 'opp' | null): EventLineView {
  // 双形状兼容：wire（payload 嵌套）优先 payload；本地引擎平铺（payload 缺省）取事件顶层。
  // 字段名两形状同源（battle_event_to_json 与 wire.rs 同一 BattleEvent 映射），无需额外映射。
  const p = (ev.payload ?? ev) as Record<string, unknown>;
  const sideOf = (playerId: string): 'me' | 'opp' => (myPlayerId != null && playerId === myPlayerId ? 'me' : 'opp');
  /** 伤害行专用：攻方是精灵 ⇒ 名字/侧别都按精灵判定。 */
  const attackerName = (id: string): string => (sideOfPet ? petNameOf(id) : playerNameOf(id));
  const attackerSide = (id: string, fallback: 'me' | 'opp'): 'me' | 'opp' => {
    const s = sideOfPet?.(id) ?? null;
    return s ?? fallback;
  };

  switch (ev.kind) {
    case 'phase_start':
      // 阶段头（2026-10-30 起不再被消费方过滤丢弃）：label 为引擎侧阶段名
      // （如「1.5 复活扫描」「2.4 技能阶段」，与文本日志 ═══ 头同源），透传不翻译。
      return {
        text: s(p, 'phase_label') || s(p, 'phase_code'),
        color: colors.primary,
        side: 'none',
        bold: true,
        isPhaseHeader: true,
      };
    case 'damage': {
      const attackerId = s(p, 'attacker_id');
      const attacker = attackerName(attackerId);
      const defender = petNameOf(s(p, 'defender_id'));
      const counterMark = b(p, 'is_counter_success') ? tx('battle_event_counter') : '';
      const hitCount = n(p, 'hit_count');
      const comboMark = hitCount > 1 ? tx('battle_event_combo', { num: hitCount }) : '';
      return {
        text: tx('battle_event_damage', {
          name: attacker,
          prefix: counterMark,
          skill: resolveSkillName(s(p, 'skill_name'), skillNameOf),
          target: defender,
          num: n(p, 'damage'),
          combo: comboMark,
          hp: n(p, 'defender_hp_after'),
        }),
        color: b(p, 'is_counter_success') ? colors.error : colors.text,
        // 侧别按攻方精灵判定（旧实现用玩家 id 比较，恒为 opp）。
        side: attackerSide(attackerId, sideOf(attackerId)),
        bold: b(p, 'is_counter_success'),
      };
    }
    // ADR-336 前置（2026-11-10）：协议 19 种 kind 收齐。此前这两类落到 default
    // 显示「未知事件」——骰子是 S5 二阶机制（ADR-303），玩家在战报里看不到就无从判断。
    case 'dice_rolled': {
      // holder_side: 0/1（引擎侧索引，非玩家 id）⇒ 与 myPlayerId 无关，只做中性色呈现。
      const roll = n(p, 'roll');
      const stage = n(p, 'stage');
      return {
        text: tx('battle_event_dice_rolled', { roll, stage }),
        color: battleState.warn,
        side: 'none',
      };
    }
    case 'dice_effects_cleared':
      return {
        text: tx('battle_event_dice_cleared', { num: n(p, 'cleared') }),
        color: battleState.info,
        side: 'none',
      };
    case 'faint':
      return { text: tx('battle_event_faint', { name: petNameOf(s(p, 'pet_id')) }), color: colors.error, side: sideOf(s(p, 'player_id')), bold: true };
    case 'revive':
      return { text: tx('battle_event_revive', { name: petNameOf(s(p, 'pet_id')), num: n(p, 'hp_after') }), color: battleState.positive, side: sideOf(s(p, 'player_id')), bold: true };
    case 'switch':
      return { text: tx('battle_event_switch_in', { name: petNameOf(s(p, 'new_pet_id')) }), color: '#1e88e5', side: sideOf(s(p, 'player_id')) };
    case 'resonance':
      return {
        text: tx('battle_event_resonance', {
          name: playerNameOf(s(p, 'player_id')),
          label: labelOf(
            RESONANCE_LABELS,
            normalizeResonanceKind(s(p, 'resonance_type')) ?? s(p, 'resonance_type'),
          ),
        }),
        color: '#8e24aa',
        side: sideOf(s(p, 'player_id')),
        bold: true,
      };
    case 'leader_transform':
      return { text: tx('battle_event_leader_transform', { name: petNameOf(s(p, 'pet_id')) }), color: battleState.warn, side: sideOf(s(p, 'player_id')), bold: true };
    case 'form_transform':
      return { text: tx('battle_event_form_transform', { name: petNameOf(s(p, 'pet_id')) }), color: '#00897b', side: sideOf(s(p, 'player_id')) };
    case 'status_applied': {
      const stacks = n(p, 'stacks');
      return {
        text: tx('battle_event_status_applied', {
          name: petNameOf(s(p, 'pet_id')),
          label: labelOf(STATUS_LABELS, s(p, 'status_type')),
          stacks: stacks > 0 ? tx('battle_event_stacks', { num: stacks }) : '',
        }),
        color: colors.warning,
        side: 'none',
      };
    }
    case 'status_tick':
      return {
        text: tx('battle_event_status_tick', {
          name: petNameOf(s(p, 'pet_id')),
          label: labelOf(STATUS_LABELS, s(p, 'status_type')),
          num: n(p, 'damage'),
        }),
        color: colors.error,
        side: 'none',
      };
    case 'status_cleared':
      return { text: tx('battle_event_status_cleared', { name: petNameOf(s(p, 'pet_id')) }), color: battleState.positive, side: 'none' };
    case 'weather_changed': {
      const weather = s(p, 'weather');
      if (weather === 'none') return { text: tx('battle_event_weather_clear'), color: '#8d6e63', side: 'none' };
      return { text: tx('battle_event_weather', { label: labelOf(WEATHER_LABELS, weather), num: n(p, 'turns') }), color: '#8d6e63', side: 'none' };
    }
    case 'mark_applied': {
      const stacks = n(p, 'stacks');
      return {
        text: tx('battle_event_mark_applied', {
          name: playerNameOf(s(p, 'player_id')),
          label: labelOf(MARK_LABELS, s(p, 'mark_type')),
          stacks: stacks > 0 ? tx('battle_event_stacks', { num: stacks }) : '',
        }),
        color: colors.primary,
        side: sideOf(s(p, 'player_id')),
      };
    }
    case 'mark_consumed': {
      const stacks = n(p, 'stacks');
      return {
        text: tx('battle_event_mark_consumed', {
          name: playerNameOf(s(p, 'player_id')),
          label: labelOf(MARK_LABELS, s(p, 'mark_type')),
          stacks: stacks > 0 ? tx('battle_event_stacks', { num: stacks }) : '',
        }),
        color: '#8e24aa',
        side: sideOf(s(p, 'player_id')),
      };
    }
    case 'stat_stage_changed': {
      const delta = n(p, 'delta');
      return {
        text: tx('battle_event_stat_changed', {
          name: petNameOf(s(p, 'pet_id')),
          label: labelOf(STAT_LABELS, s(p, 'stat_name')),
          delta: `${delta >= 0 ? '+' : '-'}${Math.abs(delta)}`,
        }),
        color: delta >= 0 ? '#00897b' : colors.textSecondary,
        side: 'none',
      };
    }
    case 'trait_triggered':
      return {
        text: tx('battle_event_trait', {
          name: petNameOf(s(p, 'pet_id')),
          trait: s(p, 'trait_name'),
          brief: s(p, 'effect_brief'),
        }),
        color: battleState.warn,
        side: 'none',
      };
    case 'skill_used': {
      const counterMark = b(p, 'is_counter_success') ? tx('battle_event_counter') : '';
      return {
        text: tx('battle_event_skill_used', {
          name: petNameOf(s(p, 'pet_id')),
          prefix: counterMark,
          label: labelOf(CATEGORY_LABELS, s(p, 'category')),
          skill: resolveSkillName(s(p, 'skill_name'), skillNameOf),
        }),
        color: b(p, 'is_counter_success') ? colors.error : '#546e7a',
        side: sideOf(s(p, 'player_id')),
        bold: b(p, 'is_counter_success'),
      };
    }
    default:
      return { text: tx('battle_event_unknown', { kind: ev.kind }), color: colors.textSecondary, side: 'none' };
  }
}

// ───────────────────────── wire → 标签双轨映射（label 兜底 + i18nKey；仅 UI 层，不污染协议；对齐 Flutter BattleEventTile 底部映射表） ─────────────────────────
// 两份 MARK/WEATHER 语义与 pages/battleView.tsx 观察区同名 map 的中文值刻意不同
// （本表对齐 BattleEventTile 事件行，彼表对齐 side_info_bar 观察区），勿合并。

// ADR-373：引擎事件发 snake_case（`willpower_enhance` 等）；此处键必须是归一化后的
// 引擎类型，否则 labelOf 找不到就显示原始键。中文名统一为「愿力强化」（用户口径）。
const RESONANCE_LABELS: Record<string, I18nLabelEntry> = {
  willpower_enhance: { label: '愿力强化', i18nKey: 'battle_event_resonance_willpower' },
  evolution_power: { label: '进化之力', i18nKey: 'battle_event_resonance_evolution' },
  photosynthesis_heal: { label: '光合治愈', i18nKey: 'battle_event_resonance_photosynthesis' },
};

const STATUS_LABELS: Record<string, I18nLabelEntry> = {
  poison: { label: '中毒', i18nKey: 'battle_event_status_poison' },
  burn: { label: '灼烧', i18nKey: 'battle_event_status_burn' },
  freeze: { label: '冻结', i18nKey: 'battle_event_status_freeze' },
  parasite: { label: '寄生', i18nKey: 'battle_event_status_parasite' },
  stun: { label: '眩晕', i18nKey: 'battle_event_status_stun' },
  paralysis: { label: '麻痹', i18nKey: 'battle_event_status_paralysis' },
};

const WEATHER_LABELS: Record<string, I18nLabelEntry> = {
  // 事件行语义 none=「晴天」（观察区 self_battle_weather_none=「无天气」不同值，独立键）；
  // 其余四值与 self_battle_weather_* 既有键完全同值，直接复用不造键。
  none: { label: '晴天', i18nKey: 'battle_event_weather_none' },
  snow: { label: '雪天', i18nKey: 'self_battle_weather_snow' },
  sandstorm: { label: '沙暴', i18nKey: 'self_battle_weather_sandstorm' },
  rain: { label: '雨天', i18nKey: 'self_battle_weather_rain' },
  thunder: { label: '雷鸣', i18nKey: 'self_battle_weather_thunder' },
  dreamland: { label: '霞光梦境', i18nKey: 'self_battle_weather_dreamland' },
};

const MARK_LABELS: Record<string, I18nLabelEntry> = {
  wet: { label: '湿润', i18nKey: 'battle_event_mark_wet' },
  dragon: { label: '龙系', i18nKey: 'battle_event_mark_dragon' },
  charge: { label: '充能', i18nKey: 'battle_event_mark_charge' },
  wind: { label: '风系', i18nKey: 'battle_event_mark_wind' },
  electric: { label: '电系', i18nKey: 'battle_event_mark_electric' },
  photo: { label: '光系', i18nKey: 'battle_event_mark_photo' },
  attack: { label: '攻击', i18nKey: 'battle_event_mark_attack' },
  sprout: { label: '萌芽', i18nKey: 'battle_event_mark_sprout' },
  slow: { label: '迟缓', i18nKey: 'battle_event_mark_slow' },
  spirit: { label: '魂系', i18nKey: 'battle_event_mark_spirit' },
  meteor: { label: '星陨', i18nKey: 'battle_event_mark_meteor' },
  poison: { label: '剧毒', i18nKey: 'battle_event_mark_poison' },
  thorn: { label: '荆棘', i18nKey: 'battle_event_mark_thorn' },
  electric_induction: { label: '引电', i18nKey: 'battle_event_mark_electric_induction' },
  electricInduction: { label: '引电', i18nKey: 'battle_event_mark_electric_induction' },
  dark_surge: { label: '暗涌', i18nKey: 'battle_event_mark_dark_surge' },
  darkSurge: { label: '暗涌', i18nKey: 'battle_event_mark_dark_surge' },
};

const STAT_LABELS: Record<string, I18nLabelEntry> = {
  attack: { label: '物攻', i18nKey: 'battle_event_stat_attack' },
  magic_attack: { label: '魔攻', i18nKey: 'battle_event_stat_magic_attack' },
  defense: { label: '物防', i18nKey: 'battle_event_stat_defense' },
  magic_defense: { label: '魔防', i18nKey: 'battle_event_stat_magic_defense' },
  speed: { label: '速度', i18nKey: 'battle_event_stat_speed' },
  power: { label: '技能威力', i18nKey: 'battle_event_stat_power' },
};

const CATEGORY_LABELS: Record<string, I18nLabelEntry> = {
  defense: { label: '防御', i18nKey: 'battle_event_category_defense' },
  status: { label: '状态', i18nKey: 'battle_event_category_status' },
};

/** 侧别 → 左侧色条颜色（我方主色/敌方红/中性灰，对齐 Flutter BattleTheme 语义） */
export const EVENT_SIDE_COLOR: Record<EventLineView['side'], string> = {
  me: colors.primary,
  opp: colors.error,
  none: colors.borderStrong,
};

