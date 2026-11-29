/**
 * 对战状态图标映射（2026-10-14 用户验收反馈：对战界面缺状态图标——
 * 游戏形态 = 名词图鉴图标 + 层数数字，超 5 个折叠为「…」点击展开列表）。
 *
 * 图标资产 = `public/assets/icons/buffs/`（45 张，冻结参考端 assets/icons/buffs
 * 同源拷贝；此前 Web 仅 2 张）。映射纯静态（引擎 status_type / 属性 buff label /
 * 印记中文名 → 图标文件名），未命中返回 null（调用方回退文字 chip）。
 *
 * ✅ 符合 L1-003（纯函数）、L2-011（buffIconUrl 同一 URL 约定复用 assetUrl）
 */
import { assetUrl } from '../utils/assetPath';

/** 引擎异常状态（status_type_str 口径）→ 名词图鉴图标 */
export const STATUS_ICON_FILE: Record<string, string> = {
  poison: 'debuff_zhongdu.png',
  burn: 'debuff_zhuoshao.png',
  freeze: 'debuff_dongjie.png',
  parasite: 'debuff_jisheng.png',
  // stun / paralysis：名词图鉴暂无对应词条图标（眩晕/麻痹无 icon_path）→ 回退文字 chip
};

/** 属性增益/减益：引擎 label 前缀（"物攻+100%"/"速度+1"/"能耗-2"...）+ 极性 → 图标 */
const STAT_ICON_RULES: Array<{ match: (label: string) => boolean; buff?: string; debuff?: string }> = [
  { match: (l) => l.startsWith('魔攻'), buff: 'buff_mogongzengjia.png', debuff: 'debuff_mogongjiangdi.png' },
  { match: (l) => l.startsWith('物攻'), buff: 'buff_wugongzengjia.png', debuff: 'debuff_wugongjiangdi.png' },
  { match: (l) => l.startsWith('魔防'), buff: 'buff_mofangzengjia.png', debuff: 'debuff_mofangjiangdi.png' },
  { match: (l) => l.startsWith('物防'), buff: 'buff_wufangzengjia.png', debuff: 'debuff_wufangjiangdi.png' },
  { match: (l) => l.startsWith('速度'), buff: 'buff_suduzengjia.png', debuff: 'debuff_sudujiangdi.png' },
  { match: (l) => l.startsWith('威力'), buff: 'buff_jinengweilizengjia.png', debuff: 'debuff_jinengweilijiangdi.png' },
  { match: (l) => l.startsWith('吸血'), buff: 'buff_xixue.png' },
  { match: (l) => l.startsWith('能耗-'), buff: 'buff_nenghaojianshao.png' },
  { match: (l) => l.startsWith('能耗+'), debuff: 'debuff_nenghaozengjia.png' },
  { match: (l) => l.startsWith('连击'), buff: 'buff_lianjicishuzengjia.png' },
  { match: (l) => l.startsWith('先手'), buff: 'other_xianshou.png', debuff: 'debuff_xianshoujiangdi.png' },
];

/** 属性增益/减益 label + kind（buff/debuff）→ 图标文件；未命中 null */
export function statBuffIconFile(label: string, kind: string): string | null {
  for (const rule of STAT_ICON_RULES) {
    if (rule.match(label)) {
      return kind === 'debuff' ? (rule.debuff ?? null) : (rule.buff ?? null);
    }
  }
  return null;
}

/** 印记中文名关键词 → mark 图标（StateSide 的 mark.type 为中文名，如「中毒印记」） */
const MARK_ICON_RULES: Array<[string, string]> = [  ['湿润', 'mark_shirunyinji.png'],
  ['龙噬', 'mark_longshiyinji.png'],
  ['蓄势', 'mark_xushiyinji.png'],
  ['风起', 'mark_fengqiyinji.png'],
  ['蓄电', 'mark_xudianyinji.png'],
  ['光合', 'mark_guangheyinji.png'],
  ['攻击', 'mark_gongjiyinji.png'],
  ['中毒', 'mark_zhongduyinji.png'],
  ['减速', 'mark_jiansuyinji.png'],
  ['荆棘', 'mark_jiciyinji.png'],
  ['暗涌', 'mark_anyongyinji.png'],
  ['降灵', 'mark_jianglingyinji.png'],
  ['萌芽', 'mark_mengyayinji.png'],
  ['幸运', 'mark_xingyunyinji.png'],
];

/** 印记中文名 → 图标文件；未命中 null */
export function markIconFile(markName: string): string | null {
  for (const [kw, file] of MARK_ICON_RULES) {
    if (markName.includes(kw)) return file;
  }
  return null;
}

/**
 * 引擎/协议印记键（英文 `MarkType`，如 `wet`/`electric_induction`）→ 图标 + 中文名。
 *
 * 为什么需要（2026-10-26 侦察定案）：`StatusIconRow` 收到的是 `marks[].type`（英文键），
 * 而旧 `markIconFile` 只匹配中文名 ⇒ 对战里 **0/15 印记图标命中**（全部回退文字）。
 * 本表为引擎 `MarkType` 的跨端静态投影（与 `core/battle-core/src/models/team_mark.rs`
 * 及 Android `MarkClearType` 同源；L1-016）。
 */
export const MARK_META_BY_TYPE: Record<string, { label: string; file: string }> = {
  wet: { label: '湿润印记', file: 'mark_shirunyinji.png' },
  dragon: { label: '龙噬印记', file: 'mark_longshiyinji.png' },
  charge: { label: '蓄势印记', file: 'mark_xushiyinji.png' },
  wind: { label: '风起印记', file: 'mark_fengqiyinji.png' },
  electric: { label: '蓄电印记', file: 'mark_xudianyinji.png' },
  photo: { label: '光合印记', file: 'mark_guangheyinji.png' },
  attack: { label: '攻击印记', file: 'mark_gongjiyinji.png' },
  sprout: { label: '萌芽印记', file: 'mark_mengyayinji.png' },
  slow: { label: '减速印记', file: 'mark_jiansuyinji.png' },
  spirit: { label: '降灵印记', file: 'mark_jianglingyinji.png' },
  meteor: { label: '星陨印记', file: 'mark_xingyunyinji.png' },
  poison: { label: '中毒印记', file: 'mark_zhongduyinji.png' },
  thorn: { label: '棘刺印记', file: 'mark_jiciyinji.png' },
  electric_induction: { label: '引电', file: 'debuff_yindian.png' },
  dark_surge: { label: '暗涌印记', file: 'mark_anyongyinji.png' },
};

/** 印记英文键 → 图标文件（未命中再回落中文名规则）。 */
export function markIconFileByType(type: string): string | null {
  return MARK_META_BY_TYPE[type]?.file ?? null;
}

/** 印记英文键 → 中文展示名（未命中返回原值，不猜）。 */
export function markLabelByType(type: string): string {
  return MARK_META_BY_TYPE[type]?.label ?? type;
}

/** 图标文件名 → 可访问 URL（与名词图鉴页 buffIconUrl 同一约定；assetUrl 可回 null） */
export function statusIconUrl(iconFile: string): string | null {
  return assetUrl(`/assets/icons/buffs/${iconFile}`);
}

/** 官方效果帧（ADR-199 §2.8，`assets/icons/effects/`，按 buffId 命中）→ URL。
 * 2026-10-31 接线：状态栏效果族按 **id** 取官方图标（成熟做法，同同类工具）；
 * 文字规则映射（buffs/ 45 张）降为 id 未命中时的兜底。 */
export function effectIconUrl(effectFile: string): string | null {
  return assetUrl(`/assets/icons/effects/${effectFile}`);
}

// ── 管理端覆盖层（2026-10-14：管理员可补充图标，见服务端 routes/effect_icons.rs）──
// 消费次序：override（按引擎状态键或中文效果名）> 上述内置静态映射。

/** 覆盖映射缓存 Promise（进程内一次；失败不缓存可重试、fail-soft 不阻塞对战 UI） */
let overridesPromise: Promise<Record<string, string>> | null = null;

/** 拉取管理端效果图标覆盖映射（公开端点 /api/effect-icons/map；值 = 图标文件名） */
export function loadEffectIconOverrides(): Promise<Record<string, string>> {
  overridesPromise ??= fetch('/api/effect-icons/map')
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`))))
    .then((d: { items?: Record<string, string> }) => d.items ?? {})
    .catch((e) => {
      overridesPromise = null; // 失败不缓存（下次重试），静默回退静态映射
      console.warn('[statusIcons] 覆盖映射加载失败，回退内置图标', e);
      return {};
    });
  return overridesPromise;
}

/** 覆盖图标 URL（override 值为文件名 → /api/effect-icons/f/{file}；未命中 null） */
export function overrideIconUrl(overrides: Record<string, string>, ...keys: string[]): string | null {
  for (const k of keys) {
    const file = overrides[k];
    if (file) return `/api/effect-icons/f/${file}`;
  }
  return null;
}
