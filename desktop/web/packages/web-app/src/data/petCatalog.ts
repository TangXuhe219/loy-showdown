/**
 * 精灵图鉴数据层（pets.json → 应用模型映射）
 *
 * 数据源：/data/pets.json（与原生客户端同源，见 seedDataSource）
 * 结构：442 个精灵家族（family），每个含 1+ 形态（form）。
 * 图鉴列表以「家族」为单位展示，主形态 = form_type 为 default 的形态（兜底第一个）。
 *
 * 字段映射说明：
 * - pets.json 为 snake_case（base_stats / primary_type / sprite_url），
 *   本模块转换为应用层 camelCase，页面只消费本模块类型（禁止直接依赖原始 JSON 结构）。
 * - sprite_url 为客户端本地资源路径（assets/sprites/pets/JL_*.png），
 *   Web 端不可直接访问，需经 CDN 前缀拼接（见 config）；icon_url 为 Bwiki 完整 URL，可直接加载。
 *
 * 立绘展示（2026-08-24 阶段一）：
 * - Web 端**不再使用 Bwiki icon_url 作展示**（数据错配 + 非立绘），
 *   改用与 Flutter/Android 同源的 `JL_{拼音}.webp` 立绘（见 spriteAssetNameOf）。
 * - 主源为打包进 public/ 的 default 形态立绘；未打包形态（首领/变体/异色）走 S2/R2 CDN 兜底。
 * - 资源同步：tools/sync_web_assets.py（真相源 → public 打包 + TS 映射）；
 *   S2/R2 上传：tools/upload_assets_to_r2.py。
 *
 * ✅ 符合 L1-001（数据层独立）、L1-002（数据层收口）、L1-008（资源路径集中）
 */
import { seedDataSource } from './seedDataSource';
import { canonicalSkillGameId } from './skillNameFixes';
import { PET_SPRITE_ASSET_MAP } from './petSpriteMap';
import { PET_HEAD_ASSET_MAP } from './petHeadMap';
import { PET_HEAD_BIG_ASSET_MAP } from './petHeadBigMap';
import { assetUrl } from '../utils/assetPath';

/**
 * S2/R2 立绘兜底 CDN 基础 URL（唯一常量，禁止散落硬编码，L1-008）。
 *
 * 与 tools/upload_assets_to_r2.py 的约定一致：
 * - R2 Key = `assets/sprites/pets/JL_*.webp`（asset_prefix `assets/` + 清单路径 `sprites/pets/`）
 * - 公开 URL = {LOY_R2_DIST_PUBLIC_BASE_URL}/assets/sprites/pets/...
 * 仅当本地打包未命中（首领/变体/异色/未来新形态）时兜底使用。
 */
export const SPRITE_CDN_BASE_URL =
  'https://dist.loyshowdown.com/assets/sprites/pets/';

/**
 * 精灵立绘解析（对齐 Flutter pet_sprite_image.dart 的 _presetAssetNameOf）：
 * 1. 精确 key：`{精灵名}|{form_type}|{form_name}`（首领形态用 form.pet_name 作前缀，
 *    leader 形态的 key 前缀是首领化名而非家族名）
 * 2. 兜底：同精灵 default 形态立绘（`{family.name}|default|`，首领/变体缺精确图时
 *    显示家族基础形态立绘，保证有图可显，对齐 Flutter _SpriteLoadFallback）
 * 3. 族系名兜底：`{form.petName}|default|`（族系改名后映射表可能只剩物种名键，见函数内注释）
 * 4. 仍未命中返回 null（调用方显示首字占位）
 *
 * 实测覆盖率：594 形态命中 587，default 形态 0 缺失（图鉴列表 100% 本地命中）。
 */
export function spriteAssetNameOf(
  familyName: string,
  form: PetFormEntry,
): string | null {
  const petName = form.formType === 'leader' ? form.petName : familyName;
  const exact = PET_SPRITE_ASSET_MAP[
    `${petName}|${form.formType}|${form.formName ?? ''}`
  ];
  if (exact) return exact;
  const familyDefault = PET_SPRITE_ASSET_MAP[`${familyName}|default|`];
  if (familyDefault) return familyDefault;
  // 2026-11-23：族系改名后 `{族系名}|default|` 未随立绘映射补键（11-22 pak 1.112 补形态把
  // 白金独角兽→伊里斯、伊兰亚龙→伊兰龙、圣剑-Ⅹ→圣剑骑士 改成首领名），整链落空会让
  // 图鉴列表/详情显示首字占位。末级用形态自身物种名再查一次 default（映射表按 form.pet_name 建键）。
  if (form.formType === 'leader') return null;
  return PET_SPRITE_ASSET_MAP[`${form.petName}|default|`] ?? null;
}

/** 本地打包立绘 URL（主源，web-app/public/ 静态托管，离线可用） */
export function spriteLocalUrl(assetName: string): string {
  return assetUrl(`/assets/sprites/pets/${assetName}.webp`) ?? '';
}

/** S2/R2 CDN 立绘 URL（兜底，与打包主源同源同文件，仅主机不同） */
export function spriteCdnUrl(assetName: string): string {
  return `${SPRITE_CDN_BASE_URL}${assetName}.webp`;
}

/**
 * 本地打包立绘缩略图 URL（256px，thumb/ 子目录，2026-09-02 新增）。
 *
 * 背景：图鉴网格/小尺寸场景（展示 ≈120px）此前加载 1024px 全尺寸原图，
 * 下载与解码开销约为所需的 70 倍（图鉴列表加载慢根因）。缩略图由
 * tools/sync_web_assets.py 从打包立绘派生，详情大图仍用原图（spriteLocalUrl）。
 */
export function spriteThumbLocalUrl(assetName: string): string {
  return assetUrl(`/assets/sprites/pets/thumb/${assetName}.webp`) ?? '';
}

/** S2/R2 CDN 立绘缩略图 URL（兜底；由 upload_assets_to_r2.py 上传 thumb/ 目录） */
export function spriteThumbCdnUrl(assetName: string): string {
  return `${SPRITE_CDN_BASE_URL}thumb/${assetName}.webp`;
}

/**
 * 立绘 URL 候选链（**唯一实现**：PetSpriteImage 组件与分享图 Canvas 共用，L1-016 / L2-011）。
 *
 * 顺序（对齐 Flutter _presetAssetNameOf + _SpriteLoadFallback）：
 * 1. 精确形态 本地（打包主源，default 形态直接命中）
 * 2. 家族 default 形态 本地（variant/leader 精确立绘未打包时的本地兜底）
 * 3. 精确形态 CDN（S2/R2，内容与主源同源同文件）
 * 4. 家族 default 形态 CDN
 *
 * `preferThumb` 时在 1/3 前插入缩略图候选：thumb本地 → thumbCDN → 原图本地 → 原图CDN
 * （任一缩略图缺失自动降级到原图，不丢图；小尺寸场景单张 ~17KB vs 原图 ~100KB）。
 *
 * 家族 default 的 key 规则：强制 formType='default'、formName=''，
 * 使 key 前缀回到家族名（leader 形态不再用首领化名）。
 */
export function petSpriteUrlChain(
  familyName: string,
  form: PetFormEntry,
  preferThumb = false,
): string[] {
  const exact = spriteAssetNameOf(familyName, form);
  const familyDefault = spriteAssetNameOf(familyName, {
    ...form,
    formType: 'default',
    formName: '',
  });
  const names: string[] = [];
  for (const n of [exact, familyDefault]) {
    if (n && !names.includes(n)) names.push(n);
  }
  const urls: string[] = [];
  if (preferThumb) {
    for (const n of names) urls.push(spriteThumbLocalUrl(n));
    for (const n of names) urls.push(spriteThumbCdnUrl(n));
  }
  for (const n of names) urls.push(spriteLocalUrl(n));
  for (const n of names) urls.push(spriteCdnUrl(n));
  // assetUrl 在缺 BASE_URL 时会给出空串，空串必然加载失败，直接剔除以省一次超时
  return urls.filter((u) => u !== '');
}

// ── 精灵头像解析（2026-08-24 真实接入，对齐 Flutter PetAvatarSlot）──

/** 头像映射查找（key 规则与立绘一致：leader 用 form.pet_name，其他用家族名） */
function headAssetNameOf(
  familyName: string,
  form: PetFormEntry,
  map: Record<string, string>,
): string | null {
  const petName = form.formType === 'leader' ? form.petName : familyName;
  const exact = map[`${petName}|${form.formType}|${form.formName ?? ''}`];
  if (exact) return exact;
  // 2026-10-14 修「首领形态头像串成普通形态」：非 default 形态查空不得回退
  // familyName|default（那必然是另一形态的图——彩虹独角兽→白金独角兽实锤）；
  // 回 null 让上层链走下一级（高清空→标准→立绘），default 形态保留家族回退。
  if (form.formType !== 'default') return null;
  return map[`${familyName}|default|`] ?? null;
}

/**
 * 精灵小头像本地 URL（对齐 Flutter PetAvatarSlot 三级）：
 * 1. 高清头像（headicon_256_*，head_big 目录）
 * 2. 标准头像（headicon_*，head 目录）
 * 3. 未命中返回 null（调用方回退立绘/首字）
 *
 * 实测：petHeadBigAssetMap 522 条 / petHeadAssetMap 517 条，文件全量打包。
 */
export function petHeadUrl(familyName: string, form: PetFormEntry): string | null {
  const big = headAssetNameOf(familyName, form, PET_HEAD_BIG_ASSET_MAP);
  if (big) return assetUrl(`/assets/images/icons/pets/head_big/${big}.webp`);
  const normal = headAssetNameOf(familyName, form, PET_HEAD_ASSET_MAP);
  if (normal) return assetUrl(`/assets/images/icons/pets/head/${normal}.webp`);
  return null;
}

/**
 * 特性图标本地 URL（对齐 Flutter TraitIcon 优先级 1：iconId 完整 assets 路径）。
 *
 * pets.json 的 trait.icon_id 为 `assets/images/icons/traits/trait_x.webp`，
 * 去掉 `assets/` 前缀即 public 相对路径（`/assets/images/icons/traits/trait_x.webp`）。
 * 返回 null 表示无图标（调用方显示首字兜底）。
 */
export function traitIconUrl(iconId: string | null): string | null {
  if (iconId && iconId.startsWith('assets/')) return assetUrl(`/${iconId}`);
  return null;
}

/**
 * 名字 → 家族（目录缓存上的懒索引；目录未加载返回 null，未命中 null）。
 *
 * 注：特性在 UI 里的图标形态分两类（2026-10-15 用户澄清，禁止混用）：
 * ①「展示图标」= trait.icon_id 的 265 张 webp（图鉴/详情页大图，走 traitIconUrl）；
 * ②「小徽章图标」= 与效果图标同类的紧凑标志（暂无资产；后续走效果图标管理端
 *   机制按特性名做 key 上传，见 core/statusIcons.ts 覆盖层）。
 */
let familyByNameCache: Map<string, PetFamily> | null = null;
export function familyByName(petName: string): PetFamily | null {
  if (!catalogCache) return null;
  familyByNameCache ??= new Map(catalogCache.map((f) => [f.name, f]));
  return familyByNameCache.get(petName) ?? null;
}

/**
 * 名字 → 头像文件名索引（**形态级兜底**，2026-09-10 新增）。
 *
 * 背景：`{名字}|default|` 条目并非对所有精灵都存在——主形态为 variant 的家族
 * （板板壳 / 咔咔壳 / 水泡壳 / 棋棋 / 风滚暮虫 等，pets.json 无 default 形态）
 * 只有 `{名字}|variant|{形态名}` 条目，仅按 `|default|` 直查会落空 → 显示首字占位；
 * 而 Flutter 参考端 PetAvatarSlot 经 PetAvatarKey（带 formType/formName）可命中。
 * 实测（2026-09-10）：26 个精灵名落空，其中 23 个资源其实存在，属解析可达性缺陷。
 *
 * 取图优先度（数值小者优先；同级按形态名升序，保证确定性）：
 * default(0) → variant「本来的样子」(1，游戏内基础形态固定形态名) → variant(2) → leader(3) → 其它(4)。
 *
 * 仅在 `|default|` 条目缺失时才启用，因此不改变任何既有解析结果（纯增量兜底）。
 */
function buildHeadNameIndex(map: Record<string, string>): Map<string, string> {
  const best = new Map<string, { score: number; formName: string; file: string }>();
  for (const [key, file] of Object.entries(map)) {
    const [petName, formType, formName = ''] = key.split('|');
    if (!petName) continue;
    const normName = normalizeNameForLookup(petName);
    const score =
      formType === 'default' ? 0
        : formType === 'variant' ? (formName === '本来的样子' ? 1 : 2)
          : formType === 'leader' ? 3
            : 4;
    const cur = best.get(normName);
    if (!cur || score < cur.score || (score === cur.score && formName < cur.formName)) {
      best.set(normName, { score, formName, file });
    }
  }
  return new Map([...best].map(([name, v]) => [name, v.file]));
}

/** 形态级兜底索引（懒构建一次；映射表为构建期生成的静态常量，无失效问题） */
let headNameIndexCache: Map<string, string> | null = null;
let headBigNameIndexCache: Map<string, string> | null = null;

/**
 * 按精灵名解析小头像（团队槽位 / 快照 / 搜索等只有 petName 的场景）。
 *
 * 解析链：
 * 1. `{petName}|default|`（高清 head_big 优先 → 标准 head 兜底）——既有行为不变
 * 2. 形态级兜底（2026-09-10）：名字无 default 条目时，取该名字下的形态条目
 *    （高清优先 → 标准兜底，优先度见 buildHeadNameIndex）
 * 3. 仍未命中返回 null（调用方回退立绘 / 首字占位，**不回退 Bwiki icon_url**）
 *
 * 持有 family + form 时一律用 petHeadUrl(familyName, form)（精确形态，对齐 Flutter）。
 */
export function petHeadUrlByPetName(petName: string): string | null {
  const name = normalizeNameForLookup(petName);
  const big = PET_HEAD_BIG_ASSET_MAP[`${name}|default|`];
  if (big) return assetUrl(`/assets/images/icons/pets/head_big/${big}.webp`);
  const normal = PET_HEAD_ASSET_MAP[`${name}|default|`];
  if (normal) return assetUrl(`/assets/images/icons/pets/head/${normal}.webp`);
  // 形态级兜底：名字无 default 条目（主形态为 variant / leader 的家族）
  headBigNameIndexCache ??= buildHeadNameIndex(PET_HEAD_BIG_ASSET_MAP);
  const bigForm = headBigNameIndexCache.get(name);
  if (bigForm) return assetUrl(`/assets/images/icons/pets/head_big/${bigForm}.webp`);
  headNameIndexCache ??= buildHeadNameIndex(PET_HEAD_ASSET_MAP);
  const normalForm = headNameIndexCache.get(name);
  if (normalForm) return assetUrl(`/assets/images/icons/pets/head/${normalForm}.webp`);
  return null;
}

/**
 * F-50②（2026-10-08 用户验收：卡瓦重四形态全显草地默认头像、黑化加尔显加尔本尊）：
 * **形态级**小头像解析——按「精灵名 + 形态名」直查头像资产映射
 * （key 结构 `${petName}|${formType}|${formName}`，两表同构）。
 * 未命中（形态名空/无该形态条目）返回 null，调用方回落 `petHeadUrlByPetName`。
 */
let headFormIndexBigCache: Map<string, string> | null = null;
let headFormIndexNormalCache: Map<string, string> | null = null;

/**
 * 名字归一（头像/立绘映射查表键，2026-10-14 新增）。
 *
 * 实际效果：剥离零宽字符（U+200B/U+200C/U+200D/U+FEFF）与不换行空格（U+00A0），
 * 并把所有空白折叠为空串——与协议侧 `nameKey` 的空白处理同语义。
 *
 * 根因（用户 2026-10-14 报告「霹雳迪迪头像在综合评价/悬浮面板总是没有，阵容配对正常」）：
 * 游戏协议名单实测混入 U+200B（「\u200b\u200b霹雳迪迪」），与映射表键
 * 「霹雳迪迪|default|」精确字符串不等 ⇒ 按名字查表的链路全部落空，落到首字占位
 * （首字恰是零宽字符，渲染成空白圆）；而阵容配对走 familyId+formId 精确解析不受影响。
 * 本函数在**查表边界**做归一，任何来源（协议/OCR/手工修正）的脏名字都挡得住；
 * Android 侧 `PetHeadImage.resolveHeadAssetPath` 为同语义镜像。
 */
export function normalizeNameForLookup(name: string | null | undefined): string {
  return (name ?? '').replace(/[\u200B-\u200D\uFEFF\u00A0\s]/g, '');
}

function buildHeadFormIndex(map: Record<string, string>): Map<string, string> {
  const idx = new Map<string, string>();
  for (const key of Object.keys(map)) {
    const [petName, , formName = ''] = key.split('|');
    if (!formName) continue;
    // 键侧同样归一：映射表由生成脚本从 pets.json 派生，历史上曾混入零宽脏名
    idx.set(`${normalizeNameForLookup(petName)}|${normalizeNameForLookup(formName)}`, map[key]);
  }
  return idx;
}
export function petHeadUrlByPetNameForm(petName: string, formName: string): string | null {
  const name = normalizeNameForLookup(petName);
  const fn = normalizeNameForLookup(formName);
  if (!fn) return null;
  headFormIndexBigCache ??= buildHeadFormIndex(PET_HEAD_BIG_ASSET_MAP);
  const big = headFormIndexBigCache.get(`${name}|${fn}`);
  if (big) return assetUrl(`/assets/images/icons/pets/head_big/${big}.webp`);
  headFormIndexNormalCache ??= buildHeadFormIndex(PET_HEAD_ASSET_MAP);
  const normal = headFormIndexNormalCache.get(`${name}|${fn}`);
  if (normal) return assetUrl(`/assets/images/icons/pets/head/${normal}.webp`);
  return null;
}

/**
 * 按展示名解析头像（ADR-303 D1）：接受服务端 `display_label` 全标签「名（形态）」。
 *
 * 拆分规则 = **结尾**的全角括号（图鉴/映射已核实无名字自带括号，安全）；
 * 取图顺序：形态级头像（`petHeadUrlByPetNameForm`）→ 物种名整链（default 头像 →
 * 形态名索引 → 立绘缩略图，即 `petAvatarUrlByPetName`）。**禁止**改
 * `normalizeNameForLookup` 剥括号——会把「化蝶（奇丽花的样子）」错映射到
 * default 形态的头像（tests/pet-name-normalize.test.ts 锁定现行为）。
 */
export function petAvatarUrlByDisplayName(displayName: string): string | null {
  const trimmed = displayName.trim();
  const idx = trimmed.lastIndexOf('（');
  if (idx > 0 && trimmed.endsWith('）')) {
    const base = trimmed.slice(0, idx);
    const form = trimmed.slice(idx + 1, -1);
    const byForm = petHeadUrlByPetNameForm(base, form);
    if (byForm) return byForm;
    return petAvatarUrlByPetName(base);
  }
  return petAvatarUrlByPetName(trimmed);
}

/**
 * 按精灵名解析 default 形态立绘缩略图（头像缺失时的第二级兜底）。
 *
 * 背景：26 个家族（如板板壳/蓬叶虫/棋棋等所有形态均为 variant 的精灵）在
 * petHeadAssetMap / petHeadBigAssetMap 中无任何头像条目，但立绘 100% 覆盖。
 * 对齐 Flutter PetAvatarSlot 的「高清头像 → 标准头像 → 立绘 → 爪子」回退链，
 * 此级用于避免落到 Bwiki icon_url（数据错配源，2026-09-10 停用）。
 */
export function spriteThumbUrlByPetName(petName: string): string | null {
  const asset = PET_SPRITE_ASSET_MAP[`${normalizeNameForLookup(petName)}|default|`];
  return asset ? spriteThumbLocalUrl(asset) : null;
}

/**
 * 小头像解析链（按形态）：高清/标准头像 → 立绘缩略图 → null（调用方首字占位）。
 *
 * 这是 Web 端**唯一的头像展示入口**（对齐 Flutter PetAvatarSlot 三级回退，
 * 第 3 级「立绘」在 Web 用 thumb 缩略图实现）；禁止再回退到 Bwiki icon_url。
 */
export function petAvatarUrl(familyName: string, form: PetFormEntry): string | null {
  const head = petHeadUrl(familyName, form);
  if (head) return head;
  const sprite = spriteAssetNameOf(familyName, form);
  return sprite ? spriteThumbLocalUrl(sprite) : null;
}

/**
 * 槽位 formId → 实际形态（formId 缺省/未命中退回 family.mainForm）。
 *
 * 槽位数据（TeamSlotPet / 阵容码 / 广场快照）带 familyId + formId 时的统一形态
 * 解析入口（L2-011）：战斗助手速度线 / 快照导入 / 头像解析共用同一口径，
 * 禁止各消费方回退到 mainForm 而忽略用户选中的形态（速度线串形态根因，2026-09-21）。
 */
export function familyFormById(
  family: PetFamily,
  formId: number | null | undefined,
): PetFormEntry {
  const form = formId != null ? family.forms.find((f) => f.formId === formId) : undefined;
  return form ?? family.mainForm;
}

/**
 * 游戏侧 `base_conf_id` → (家族, 形态) 精确索引（2026-11-07 精灵盒子映射用，ADR-303）。
 *
 * 盒子条目（ADR-295 `PetBoxPet`）携带 `base_conf_id`（协议 f15 物种锚），与 pets.json
 * `game_base_conf_id` 同一 id 空间——比「按名字匹配」稳：盒子 126 只 f3 名字为空的
 * 条目正是靠 f15 补名（`name_source === 'dex'`）。调用方对列表场景应一次性建索引
 * （`useMemo`）复用；重复 conf（未观察到）后写覆盖。
 */
export function buildGameConfIdIndex(
  families: PetFamily[],
): Map<number, { family: PetFamily; form: PetFormEntry }> {
  const index = new Map<number, { family: PetFamily; form: PetFormEntry }>();
  for (const family of families) {
    for (const form of family.forms) {
      if (form.gameBaseConfId == null) continue;
      index.set(form.gameBaseConfId, { family, form });
    }
  }
  return index;
}

/**
 * 小头像解析链（按家族 + 形态 id 精确解析，2026-09-18 新增）。
 *
 * 背景（头像串形态 P0）：队伍槽位等场景此前用 `petAvatarUrlByPetName(pet.name)`
 * ——只凭名字查 `{名字}|default|`，落空再走 buildHeadNameIndex 的形态兜底，
 * 而该兜底按中文形态名字典序 tie-break，与用户实际选中的形态无关，
 * 于是出现「选中 A 形态、槽位却显示 B 形态头像」。
 * 而 TeamSlotPet / 阵容码数据本身都带 familyId + formId，可精确解析，
 * 解析结果与选精灵网格（PetSpriteImage + mainForm）同源。
 *
 * formId 缺省（旧存档）或查不到时退回 family.mainForm，保证有图可显。
 * 调用方应优先用本函数；仅当确实拿不到 family 时才退回 petAvatarUrlByPetName。
 */
export function petAvatarUrlByFormId(
  family: PetFamily | undefined | null,
  formId: number | null | undefined,
): string | null {
  if (!family) return null;
  return petAvatarUrl(family.name, familyFormById(family, formId));
}

/**
 * 小头像解析链（按精灵名，default 形态）：高清/标准头像 → 立绘缩略图 → null。
 * 仅用于确实拿不到 family / formId 的场景（如只有名字的分享快照文本）。
 * 持有 familyId + formId 的渲染侧一律改用 petAvatarUrlByFormId，避免串形态。
 */
export function petAvatarUrlByPetName(petName: string): string | null {
  return petHeadUrlByPetName(petName) ?? spriteThumbUrlByPetName(petName);
}

/**
 * 槽位头像解析（队伍槽位 / 阵容码成员等自带 familyId + formId 的数据）。
 *
 * 形态级优先：`petAvatarUrlByFormId(familyById.get(familyId), formId)`；
 * 家族目录未就绪或查不到该 familyId 时退回名字级 `petAvatarUrlByPetName(name)`
 * （即该函数 doc 中「确实拿不到 family」的豁免场景）。
 * 统一入口，避免各页各写一遍「有 family 走形态级、否则名字级」的分支（L2-011）。
 */
export function petAvatarUrlBySlot(
  familyById: Map<number, PetFamily>,
  pet: { familyId: number; formId?: number | null; name: string },
): string | null {
  const family = familyById.get(pet.familyId);
  return family ? petAvatarUrlByFormId(family, pet.formId) : petAvatarUrlByPetName(pet.name);
}

/** 种族值（六维） */
export interface BaseStats {
  hp: number;
  attack: number;
  magicAttack: number;
  defense: number;
  magicDefense: number;
  speed: number;
}

/** 分支进化首领形态信息（进化方向弹窗卡片展示；对齐 Flutter DevolutionStage 的 name/traitName/types） */
export interface LeaderFormEntry {
  name: string;
  traitName: string | null;
  types: string[];
  /** 首领形态种族值（图鉴 base_stats；引擎首领化面板重算用，ADR-484）。 */
  baseStats: BaseStats;
  /**
   * 本首领形态的来源形态 id（即 `evolves_from_id`，与 `PetFormEntry.formId` 同一 packet id 空间）。
   * 用于判定「从某形态出发的首领分支」（对齐 Flutter `lf.evolvesFromUid == form.formUid`
   * 与 Rust 派生 SQL 的 `l.evolves_from_uid = pet_forms.form_uid`）。
   */
  evolvesFromId: number | null;
}

/**
 * 进化链节点（2026-09-13 新增，对齐导出契约 `evolution_chain` 数组 /
 * 权威表 pet_evolution_chain）。
 *
 * 数据来自「该形态自身详情页」的完整进化链（多分支全量），按 branch + sortOrder 排序；
 * 每节点的 evolveLevel / evolveCondition 表示「从上一形态进化到本节点」的入向条件
 * （首领化节点无等级 + 条件为「通过…首领化」文本）。
 */
export interface PetEvolutionNode {
  /** 分支序号（同页多分支时 >1，如 boss 化分支） */
  branch: number;
  /** 分支内顺序（0 起，递增即进化方向） */
  sortOrder: number;
  /** 罗马数字阶标（I/II/III） */
  roman: string;
  /** 该节点形态名（含首阶段名） */
  nodeName: string;
  /** 该节点副标题（如「初阶 · 翼 / 水」） */
  nodeSub: string;
  /** 是否本页自身形态（= 该形态在链中的位置，入向条件取此行） */
  isCurrent: boolean;
  /** 是否首领化节点 */
  isLord: boolean;
  /** 是否分支末端 */
  isLast: boolean;
  /** Bwiki 页面链接 */
  bwikiLink: string;
  /** 该节点小头像 URL（Bwiki 原图；Web 小头像仍走本地立绘，此字段备用） */
  avatarUrl: string;
  /** 入向进化等级（已含 "Lv." 前缀，如 "Lv.20"；首领化 / 无等级为空串） */
  evolveLevel: string;
  /** 入向进化条件描述（空串 = 无附加条件，如纯等级进化） */
  evolveCondition: string;
  /** 连接器类型：normal / lord */
  connType: string;
}

/** 精灵形态（应用层模型，字段已 camelCase 化） */
/**
 * 体重（引擎 kg 口径）：官方体重区间**中值**（克 → kg）。
 * 体重挡位技能（以重制重/吨位压制/砂糖弹球）数据源；区间缺失 → null（降级基础威力）。
 * 近似口径（L1-019）：官方只有 min/max 区间无单值，取中值；收敛路径 = 官方单值体重确认后替换。
 */
/**
 * 正向进化目标形态（腾挪/保卫/好象坏象 特性用；引擎 `EvolutionForm`）。
 *
 * 派生口径（对齐 Dart `BattlePetSpec.evolutionForm` 设计注释）：家族形态链中
 * 当前形态的**下一阶非首领形态**（按 evolutionStage 排序）；已是最终形态 → null。
 */
export interface EvolutionFormSpec {
  name: string;
  trait_name: string | null;
  type1: string;
  type2: string | null;
  hp: number;
  attack: number;
  magic_attack: number;
  defense: number;
  magic_defense: number;
  speed: number;
}

export function buildEvolutionForm(
  familyForms: PetFormEntry[] | undefined,
  currentForm: PetFormEntry,
): EvolutionFormSpec | null {
  if (!familyForms || familyForms.length === 0) return null;
  const stages = familyForms
    .filter((f) => !f.formType.includes('leader'))
    .sort((a, b) => (a.evolutionStage ?? 99) - (b.evolutionStage ?? 99));
  const pos = stages.findIndex((f) => f.formId === currentForm.formId);
  if (pos < 0 || pos + 1 >= stages.length) return null; // 已是链末（无正向进化目标）
  const next = stages[pos + 1];
  return {
    name: next.formName ? `${next.petName}${next.formName}` : next.petName,
    trait_name: next.trait?.name ?? null,
    type1: next.primaryType,
    type2: next.secondaryType ?? null,
    hp: next.baseStats.hp,
    attack: next.baseStats.attack,
    magic_attack: next.baseStats.magicAttack,
    defense: next.baseStats.defense,
    magic_defense: next.baseStats.magicDefense,
    speed: next.baseStats.speed,
  };
}

export function formWeightKg(f: {
  weightMin?: number | null;
  weightMax?: number | null;
}): number | null {
  if (f.weightMin == null && f.weightMax == null) return null;
  const min = f.weightMin ?? f.weightMax ?? 0;
  const max = f.weightMax ?? f.weightMin ?? 0;
  return (min + max) / 2 / 1000;
}

export interface PetFormEntry {
  formId: number;
  /**
   * 图鉴编号（2026-08-25 补：form 层由导出脚本输出 pokedex_no）。
   * 旧数据缺失时兜底取 family.id（两者恒等，批次 2 验证 0 处不一致）。
   */
  pokedexNo: number;
  /** 形态唯一标识（SHA-256 前 16 位，阵容码编解码稳定键；对齐 Flutter PetForm.formUid） */
  formUid: string | null;
  /**
   * 形态侧特性关联键（16 位 trait_uid，来自 pet_forms.trait_uid）。
   * ⚠️ 与 traits.trait_uid 是两套 uid 空间（113 个形态在 traits 中无对应行，属数据债），
   * 不可用于关联 trait_effects.json；特性效果关联请用 trait.traitUid（canonical）。
   */
  traitUid: string | null;
  /** 游戏基础配置 ID（baseConfId，阵容码编解码用；同形态跨数据包稳定） */
  gameBaseConfId: number | null;
  petName: string;
  formName: string;
  formType: string;
  primaryType: string;
  secondaryType: string | null;
  baseStats: BaseStats;
  /** 立绘 URL（客户端相对路径，需 CDN 前缀；Web 暂用 iconUrl 兜底） */
  spriteUrl: string | null;
  /** 异色立绘 URL（对齐 Flutter PetForm.shinySpriteUrl） */
  shinySpriteUrl: string | null;
  /** 头像 URL（Bwiki 完整地址，Web 可直接加载） */
  iconUrl: string | null;
  /** Bwiki 页面链接（对齐 Flutter PetFormManualOverrides.bwikiLink） */
  bwikiLink: string | null;
  description: string | null;
  hasShiny: boolean;
  obtainable: boolean | null;
  /** 是否主默认形态（对齐 Flutter PetForm.isPrimaryForm；多形态精灵主形态选择依据） */
  isPrimaryForm: boolean;
  /** 进化阶段（1=基础，2=二阶，3=三阶） */
  evolutionStage: number | null;
  /** 进化来源形态 id（null = 基础形态） */
  evolvesFromId: number | null;
  /**
   * 进化链节点列表（pet_evolution_chain 表，2026-09-13 起为唯一权威源）。
   * 原顶层 evolveLevel / evolveCondition 已随导出契约移除，入向条件改从本数组
   * 的 isCurrent 节点读取（见 inboundEvolution）。
   */
  evolutionChain: PetEvolutionNode[];
  /** 身高范围（厘米） */
  heightMin: number | null;
  heightMax: number | null;
  /** 体重范围（克） */
  weightMin: number | null;
  weightMax: number | null;
  /** 星光值 */
  starValue: number | null;
  /** 洛克贝 */
  reviewPrice: number | null;
  /** 特性（可能缺失） */
  trait: PetTraitBrief | null;
  /** 技能学习链接（技能图鉴"学习该技能的精灵"反查用） */
  skills: PetSkillLink[];
  /** 是否有分支进化（家族内 leader 形态 ≥2，如迪莫→圣光/圣水/圣草/圣火；退化链数据缺失时由 form_type 推导） */
  hasBranchEvolution: boolean;
  /** 分支进化首领形态列表（进化方向弹窗方向列表；由家族内 form_type='leader' 形态推导） */
  leaderForms: LeaderFormEntry[];
  /**
   * 本形态的统领（首领）特性名（对齐 Flutter `isBranchEvolution ? null : leaderForm?.trait?.name`
   * 与 Rust FFI 派生 SQL：`CASE WHEN COUNT(*) = 1 THEN MAX(l.trait_name) END ... WHERE
   * l.evolves_from_uid = 本形态 form_uid AND l.form_type LIKE '%leader'`）。
   *
   * 语义：仅当「从本形态出发的首领分支」恰为 1 条时取其 `trait_name`；分支数为 0 或多条
   * （如迪莫 4 分支）时为 null。由 loadPetCatalog 家族级预计算回写（L1-016 单一真相源派生，
   * 禁止本端硬编码首领特性名）。
   */
  leaderTraitName: string | null;
}

/** 特性简要信息（icon_id 为客户端 assets 路径，Web 端暂用名称首字兜底） */
export interface PetTraitBrief {
  id: number;
  name: string;
  description: string;
  iconId: string | null;
  /**
   * canonical trait_uid（traits.trait_uid 口径，ADR-262/301）：同名不同效果特性
   * 的权威判别键（如「游戏的本质」一阶 1~6 / 二阶 1~20）。对局快照经
   * teamToWasm 透传引擎 spec.trait_uid；旧数据包缺失时为 null（引擎按形态名兜底）。
   */
  traitUid: string | null;
  /**
   * 结构化效果条目（2026-08-25 新增，对齐 Flutter TraitEffect）。
   * 数据源：/data/trait_effects.json，按 canonical trait_uid（数据包 trait.trait_uid）关联。
   * 2026-09-12 修正：原先按 form.trait_uid 关联，但 pet_forms.trait_uid 与
   * traits.trait_uid 是两套 uid 空间，容器形态（契约的形状/稀兽花宝）永远查不到效果。
   * 旧数据缺失 trait_uid 或文件时为空数组，UI 据此隐藏效果条目。
   */
  effects: TraitEffectEntry[];
  /**
   * 是否为容器特性（按配置选择生效效果，对齐 Android isEffectContainer）。
   * 取值来自数据包 trait.is_effect_container（引擎侧单一真相源，L1-019），
   * 2026-09-12 起废弃按特性名硬编码白名单。
   */
  isEffectContainer: boolean;
}

/** 特性结构化效果条目（对齐 Flutter TraitEffect：effectLabel + effectText + effectTypes） */
export interface TraitEffectEntry {
  /** 所属特性 canonical trait_uid（与 PetTraitBrief.traitUid 关联） */
  traitUid: string;
  /** 效果序号（同特性内唯一） */
  index: number;
  /** 效果标签（如「电」「克制」；UI 加粗前缀展示） */
  label: string;
  /** 效果正文 */
  text: string;
  /** 效果类型标记（如 ["buff"]） */
  types: string[];
}

/** 形态技能学习链接（learn_method 取值：level_up 基础 / skill_stone 技能石 / bloodline 血脉 / legend） */
export interface PetSkillLink {
  skillId: number;
  learnMethod: string;
}

/** 精灵家族（图鉴列表展示单元） */
export interface PetFamily {
  id: number;
  name: string;
  familyId: string;
  mainForm: PetFormEntry;
  /** 全形态列表（default / variant / leader 等，用于特征判定与详情页形态切换） */
  forms: PetFormEntry[];
  formCount: number;
  /** 种族值总和（用于排序） */
  statTotal: number;
  /**
   * 普通形态（非首领）最大进化阶段（loadPetCatalog 预计算填充；首领形态=战斗内
   * 临时进化最终形态，不计入常驻最高阶，用户确认 2026-09-03）。
   */
  normalMaxStage?: number;
  /**
   * 是否同 family_id 进化链的普通进化顶点（即「最高阶」= 常驻最终进化，排除首领）。
   * 链上物种共享 family_id（如 小草虫→草衣虫→花衣蝶 = family_41，阶段 1/2/3）。
   */
  isChainFinal?: boolean;
  /** 是否有普通形态的进化来源（跨家族进化链父形态，normalHasParent=true 表示不是原生精灵） */
  normalHasParent?: boolean;
}

// ── 内存缓存（数据只加载一次，与 seedDataSource 的内存缓存一致） ──
let catalogCache: PetFamily[] | null = null;

/** 原始 JSON 结构（宽松类型，仅本模块内部使用） */
interface RawPet {
  id: number;
  name: string;
  family_id: string;
  forms?: RawForm[];
}

/** 原始进化链节点结构（pets.json `evolution_chain` 数组元素，snake_case） */
interface RawEvolutionNode {
  branch?: number;
  sort_order?: number;
  roman?: string;
  node_name?: string;
  node_sub?: string;
  is_current?: boolean;
  is_lord?: boolean;
  is_last?: boolean;
  bwiki_link?: string;
  avatar_url?: string;
  evolve_level?: string;
  evolve_condition?: string;
  conn_type?: string;
}

/** 原始 form 结构（pets.json 的 snake_case 形态条目） */
interface RawForm {
  id: number;
  /** 图鉴编号（2026-08-25 起导出；旧数据缺失，由 family.id 兜底） */
  pokedex_no?: number;
  /** 形态唯一标识（SHA-256 前 16 位，阵容码编解码稳定键） */
  form_uid?: string;
  /** 特性关联键（2026-08-25 起消费；与 trait_effects.json 关联） */
  trait_uid?: string | null;
  game_base_conf_id?: number | null;
  pet_name: string;
  form_name: string;
  form_type: string;
  primary_type: string;
  secondary_type: string | null;
  base_stats?: {
    hp: number;
    attack: number;
    magic_attack: number;
    defense: number;
    magic_defense: number;
    speed: number;
  };
  sprite_url?: string | null;
  /** 异色立绘路径 */
  shiny_sprite_url?: string | null;
  icon_url?: string | null;
  /** Bwiki 页面链接（来自 manual_overrides） */
  bwiki_link?: string | null;
  description?: string | null;
  has_shiny?: boolean;
  obtainable?: boolean | null;
  /** 是否主默认形态（对齐 Flutter PetForm.isPrimaryForm） */
  is_primary_form?: boolean;
  evolution_stage?: number | null;
  evolves_from_id?: number | null;
  /** 进化链节点数组（pet_evolution_chain 导出；旧数据包缺失 → 空数组） */
  evolution_chain?: RawEvolutionNode[];
  height_min?: number | null;
  height_max?: number | null;
  weight_min?: number | null;
  weight_max?: number | null;
  star_value?: number | null;
  review_price?: number | null;
  trait?: {
    id: number;
    name: string;
    description?: string;
    icon_id?: string | null;
    /** 是否多效果容器特性（ADR-035：引擎侧单一真相源，替代按名硬编码白名单） */
    is_effect_container?: boolean;
    /**
     * canonical trait_uid（traits.trait_uid 口径，2026-09-12 导出起带出）。
     * 用于关联 trait_effects.json；与 form 顶层 trait_uid（形态侧）不是同一体系。
     */
    trait_uid?: string | null;
  } | null;
  skills?: Array<{
    skill_id: number;
    learn_method: string;
  }>;
}

/** 原始 form → 应用层 PetFormEntry */
function mapForm(
  f: RawForm,
  traitEffectsByUid: Map<string, TraitEffectEntry[]>,
): PetFormEntry {
  const stats = f.base_stats;
  return {
    formId: f.id,
    // pokedex_no 旧数据缺失时为 0，loadPetCatalog 按 family.id 兜底覆盖
    pokedexNo: f.pokedex_no ?? 0,
    formUid: f.form_uid ?? null,
    traitUid: f.trait_uid ?? null,
    gameBaseConfId: f.game_base_conf_id ?? null,
    petName: f.pet_name,
    formName: f.form_name ?? '',
    formType: f.form_type ?? 'default',
    primaryType: f.primary_type ?? 'normal',
    secondaryType: f.secondary_type ?? null,
    baseStats: {
      hp: stats?.hp ?? 0,
      attack: stats?.attack ?? 0,
      magicAttack: stats?.magic_attack ?? 0,
      defense: stats?.defense ?? 0,
      magicDefense: stats?.magic_defense ?? 0,
      speed: stats?.speed ?? 0,
    },
    spriteUrl: f.sprite_url ?? null,
    shinySpriteUrl: f.shiny_sprite_url ?? null,
    iconUrl: f.icon_url ?? null,
    bwikiLink: f.bwiki_link ?? null,
    description: f.description ?? null,
    hasShiny: f.has_shiny ?? false,
    obtainable: f.obtainable ?? null,
    isPrimaryForm: f.is_primary_form === true,
    evolutionStage: f.evolution_stage ?? null,
    evolvesFromId: f.evolves_from_id ?? null,
    // 进化链（2026-09-13）：原顶层 evolve_level/evolve_condition 已移除，
    // 改由 pet_evolution_chain 导出的 evolution_chain 数组承接（唯一权威源）
    evolutionChain: (f.evolution_chain ?? []).map((n) => ({
      branch: n.branch ?? 0,
      sortOrder: n.sort_order ?? 0,
      roman: n.roman ?? '',
      nodeName: n.node_name ?? '',
      nodeSub: n.node_sub ?? '',
      isCurrent: n.is_current === true,
      isLord: n.is_lord === true,
      isLast: n.is_last === true,
      bwikiLink: n.bwiki_link ?? '',
      avatarUrl: n.avatar_url ?? '',
      evolveLevel: n.evolve_level ?? '',
      evolveCondition: n.evolve_condition ?? '',
      connType: n.conn_type ?? '',
    })),
    heightMin: f.height_min ?? null,
    heightMax: f.height_max ?? null,
    weightMin: f.weight_min ?? null,
    weightMax: f.weight_max ?? null,
    starValue: f.star_value ?? null,
    reviewPrice: f.review_price ?? null,
    trait: f.trait
      ? {
          id: f.trait.id,
          name: f.trait.name,
          description: f.trait.description ?? '',
          iconId: f.trait.icon_id ?? null,
          // canonical trait_uid（ADR-262）：透传给对局快照（teamToWasm→spec.trait_uid）
          traitUid: f.trait.trait_uid ?? null,
          // 效果条目按 canonical trait_uid（traits 表口径）关联，与 trait_effects.json 同源；
          // 旧数据包缺失该字段时为空数组（L1-019 兜底，不静默使用形态侧 uid）
          effects: f.trait.trait_uid
            ? (traitEffectsByUid.get(f.trait.trait_uid) ?? [])
            : [],
          // 容器特性：读引擎侧下发的 is_effect_container（对齐 Android PetPositionAnalyzer
          // isEffectContainer），缺失时兜底 false，禁止再按特性名硬编码
          isEffectContainer: f.trait.is_effect_container ?? false,
        }
      : null,
    // 2026-12-03（DBT-DATA-086）：学习面技能 id 单向收敛（旧 7999xxx → 协议 id），并按
    // 「规范 id + 学习方式」去重——同一技能在旧/新两套 id 下各一条时（如振翅/过山车），
    // picker 不再出现两个同名项；不同学习方式（level_up / skill_stone / bloodline）各自保留。
    skills: (() => {
      const seen = new Set<string>();
      const out: PetSkillLink[] = [];
      for (const s of f.skills ?? []) {
        const skillId = canonicalSkillGameId(s.skill_id);
        if (skillId <= 0) continue;
        const key = `${skillId}|${s.learn_method}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ skillId, learnMethod: s.learn_method });
      }
      return out;
    })(),
    // 分支进化 / 首领特性名：由家族级推导后覆盖（loadPetCatalog），此处给默认值
    hasBranchEvolution: false,
    leaderForms: [],
    leaderTraitName: null,
  };
}

/**
 * 取形态的入向进化节点（「从上一形态进化到本形态」的条件来源）。
 *
 * 语义：进化链数组中 isCurrent=1 的那一行即本形态在链中的位置，其
 * evolveLevel / evolveCondition 即入向条件（对齐 Flutter _formatEvolutionCondition
 * 与 Android formatEvolutionCondition 的取值口径）。
 * 多分支页同一形态可能出现在多条分支（isCurrent 多行），优先取条件非空者
 * （基形态条件为空属正常，避免误取到空行）。
 * 无进化链数据（旧数据包）时返回 null，调用方按「无条件」处理。
 */
export function inboundEvolution(form: PetFormEntry): PetEvolutionNode | null {
  const currents = form.evolutionChain.filter((n) => n.isCurrent);
  if (currents.length === 0) return null;
  return currents.find((n) => n.evolveLevel || n.evolveCondition) ?? currents[0];
}

/** 加载图鉴目录（家族列表），内存缓存，幂等 */
export async function loadPetCatalog(): Promise<PetFamily[]> {
  if (catalogCache) return catalogCache;
  const { pets } = await seedDataSource.loadPets();
  const raw = pets as unknown as RawPet[];

  // 2026-08-25：加载特性结构化效果条目并按键建索引（可选文件，缺失时 Map 为空 → trait.effects 空数组）
  const traitEffects = await seedDataSource.loadTraitEffects();
  const traitEffectsByUid = new Map<string, TraitEffectEntry[]>();
  if (traitEffects) {
    for (const e of traitEffects.trait_effects) {
      const list = traitEffectsByUid.get(e.trait_uid) ?? [];
      list.push({
        traitUid: e.trait_uid,
        index: e.index,
        label: e.label,
        text: e.text,
        types: e.types ?? [],
      });
      traitEffectsByUid.set(e.trait_uid, list);
    }
  }

  catalogCache = raw.map((p) => {
    const forms = (p.forms ?? []).map((f) => mapForm(f, traitEffectsByUid));
    // pokedex_no 旧数据兜底：family.id 即图鉴编号（批次 2 验证 0 处不一致）
    for (const f of forms) {
      if (!f.pokedexNo) f.pokedexNo = p.id;
    }
    // 分支进化（退化链数据缺失，由 form_type='leader' 形态推导，对齐 Flutter hasBranchEvolution）：
    // 家族内 leader 形态列表（含形态名 + 特性名 + 属性，对齐 Flutter DevolutionStage）；
    // ≥2 个首领形态 → 进化之力需选择方向（如迪莫→圣光/圣水/圣草/圣火）
    const leaderForms = forms
      .filter((f) => f.formType === 'leader')
      .map((f) => ({
        // 方向名：formName 优先，空则回退 petName（leader 形态的 form_name 常为空，如"圣光迪莫"）
        name: f.formName || f.petName,
        traitName: f.trait?.name ?? null,
        types: [f.primaryType, f.secondaryType].filter((t): t is string => Boolean(t)),
        baseStats: f.baseStats,
        // 来源形态 id（同 packet id 空间，供「从本形态出发的首领分支」判定）
        evolvesFromId: f.evolvesFromId,
      }));
    const hasBranchEvolution = leaderForms.length >= 2;
    for (const f of forms) {
      f.hasBranchEvolution = hasBranchEvolution;
      f.leaderForms = leaderForms;
      // 首领特性名派生（对齐 Flutter isBranchEvolution ? null : leaderForm?.trait?.name，
      // 及 Rust FFI 派生 SQL：本形态来源分支 COUNT(*) = 1 时取 trait_name，否则 NULL）。
      // 分支数 ≠ 1（含 0 与多分支如迪莫 4 分支）⇒ null，禁止本端硬编码首领特性名。
      const matchingLeaderForms = leaderForms.filter((lf) => lf.evolvesFromId === f.formId);
      f.leaderTraitName = matchingLeaderForms.length === 1
        ? (matchingLeaderForms[0].traitName ?? null)
        : null;
    }
    // 主形态：isPrimaryForm 精确标记优先 → formType=default 兜底 → 第一个
    const mainForm = forms.find((f) => f.isPrimaryForm)
      ?? forms.find((f) => f.formType === 'default')
      ?? forms[0];
    const stats = mainForm.baseStats;
    return {
      id: p.id,
      name: p.name,
      familyId: p.family_id,
      mainForm,
      forms,
      formCount: forms.length,
      statTotal: stats.hp + stats.attack + stats.magicAttack + stats.defense + stats.magicDefense + stats.speed,
    };
  });

  // 常驻「最高阶」链式预计算（用户确认 2026-09-03）：
  // 首领形态 = 战斗内临时进化形态，不计入常驻最高阶；普通进化链跨家族共享
  // family_id（如 小草虫→草衣虫→花衣蝶 = family_41，阶段 1/2/3），链顶点即「最高阶」。
  const normalStageOf = (fam: PetFamily): number =>
    Math.max(1, ...fam.forms.filter((x) => !isLeaderForm(x)).map((x) => x.evolutionStage ?? 1));
  const chainNormalMaxByFid = new Map<string, number>();
  for (const fam of catalogCache) {
    const ns = normalStageOf(fam);
    if (!fam.familyId) continue;
    chainNormalMaxByFid.set(fam.familyId, Math.max(chainNormalMaxByFid.get(fam.familyId) ?? ns, ns));
  }
  for (const fam of catalogCache) {
    const ns = normalStageOf(fam);
    fam.normalMaxStage = ns;
    fam.isChainFinal = !fam.familyId || ns === (chainNormalMaxByFid.get(fam.familyId) ?? ns);
    fam.normalHasParent = fam.forms.some((x) => !isLeaderForm(x) && x.evolvesFromId != null);
  }

  return catalogCache;
}

/** 清理缓存（数据版本变更后强制重载） */
export function clearPetCatalogCache(): void {
  catalogCache = null;
}

/**
 * 进化链键（链级去重 / 剔除判定的**单一真相源**，2026-09-21 新增）。
 *
 * 为什么需要它：本目录的 `PetFamily` = **图鉴条目**（单个物种），链上各物种各自成条，
 * 仅靠 `familyId` 字符串串链（小草虫 st1 → 草衣虫 st2 → 花衣蝶 st3 = `family_41`）。
 * 凡「同一进化链只保留一条 / 同链不得重复」的判定，都必须先归到本键再比较——若按
 * `family.id`（条目 id）比较，链上低阶物种会被当成独立个体，出现「最高阶与低阶混排 /
 * 同链两只同上阵」（用户报告 2026-09-21；同类根因 2026-09-14 已在技能图鉴「仅显示最高阶」、
 * 术语关联各修一次，见 CORR-DEX-004）。
 *
 * 口径对齐：Flutter `Pet.familyId` / Android `PetForm.familyId`（二者本就是链级键，
 * 故两端无需本函数）；本函数只补上 Web「条目 id → 链键」这一步。
 *
 * `familyId` 缺失（异常数据）时退化为条目自身（`entry:#id`），避免全部无链条目折叠成一组。
 */
export function chainKeyOf(family: PetFamily): string {
  return family.familyId ? `chain:${family.familyId}` : `entry:${family.id}`;
}

/**
 * 进化链收敛池：每条链只留**常驻最高阶**物种、排除首领形态（2026-10-06 Web/Windows 同步）。
 *
 * 用户口径 2026-09-30：实战基本只携带最高阶——低阶物种入池会让少数链霸占威胁位；
 * 首领形态为战斗内临时进化不可携带，排除。Android 已先行落地（TeamEditViewModel.poolByChain，
 * commit 77acb1f0），本函数为同口径的 Web 实现：按 `chainKeyOf` 分组，组内取 `normalMaxStage`
 * 最高者（并列取目录序在前者，与 Android「严格大于才替换」一致）。
 *
 * 消费方：热门威胁池（offenderCatalog.threatPool）与反制候选池（TeamEditPage.v2Candidates）。
 */
export function chainFinalFamilies(families: PetFamily[]): PetFamily[] {
  const best = new Map<string, PetFamily>();
  for (const f of families) {
    if (isLeaderForm(f.mainForm)) continue;
    const key = chainKeyOf(f);
    const current = best.get(key);
    if (current == null || (f.normalMaxStage ?? 1) > (current.normalMaxStage ?? 1)) {
      best.set(key, f);
    }
  }
  return [...best.values()];
}

/**
 * 学习某技能的一个「形态」（形态级学习单元；2026-09-13 起）。
 *
 * 携带 family 以便 UI 跳转时拼 `/pets/${family.id}?form=${form.formId}`（深链定位到本形态）。
 */
export interface SkillLearner {
  /** 所属家族 */
  family: PetFamily;
  /** 命中该技能的形态（瓦片上展示 form.formName 形态名） */
  form: PetFormEntry;
}

/** 学习某技能的精灵分组（按形态聚合；分组口径对齐 Flutter petsBySkillProvider 的 base/stone/bloodline） */
export interface SkillLearners {
  all: SkillLearner[];
  /** level_up + legend（基础技能） */
  base: SkillLearner[];
  /** skill_stone（技能石技能） */
  stone: SkillLearner[];
  /** bloodline（血脉技能） */
  bloodline: SkillLearner[];
}

/**
 * 学习某技能的精灵（按技能 id 反查，**形态级**去重）。
 *
 * 2026-09-13 修复：原实现以 `family.id` 去重（家族级），当同家族内仅部分形态学习该技能
 * （如卡瓦重 family 46：沙地/草地/火山含拟寄生 7130340、雪山不含）时，学习面会把整个家族
 * 误标为「已学习」；且瓦片不展示形态名，无法与速度线等形态级工具对上号。
 * 现改为按形态聚合（对齐 Android `SkillDetailScreen.buildLearnerTabs` 的 `distinctBy { it.formUid }`）。
 */
export function findSkillLearners(catalog: PetFamily[], skillId: number): SkillLearners {
  // 2026-12-25：学习面链接已在 loadPetCatalog 按协议 id 归一（canonicalSkillGameId），
  // 调用方可能传旧 id（旧书签/旧路由）或重复行 id —— 两侧统一按协议 id 比较，
  // 否则撞鬼/冷凝等被 B2 归一的技能按旧 id 反查恒为空（"无精灵可学习"）。
  const canonicalId = canonicalSkillGameId(skillId) || skillId;
  const base = new Map<number, SkillLearner>();
  const stone = new Map<number, SkillLearner>();
  const bloodline = new Map<number, SkillLearner>();
  const put = (bucket: Map<number, SkillLearner>, entry: SkillLearner) => {
    if (!bucket.has(entry.form.formId)) bucket.set(entry.form.formId, entry);
  };
  for (const family of catalog) {
    for (const form of family.forms) {
      for (const link of form.skills) {
        if ((canonicalSkillGameId(link.skillId) || link.skillId) !== canonicalId) continue;
        const entry: SkillLearner = { family, form };
        if (link.learnMethod === 'skill_stone') put(stone, entry);
        else if (link.learnMethod === 'bloodline') put(bloodline, entry);
        else put(base, entry); // level_up + legend
      }
    }
  }
  /** 「全部」= 基础 → 技能石 → 血脉 的顺序去重并集（同形态跨分组只出现一次） */
  const all = new Map<number, SkillLearner>();
  for (const bucket of [base, stone, bloodline]) {
    for (const [k, v] of bucket) if (!all.has(k)) all.set(k, v);
  }
  return {
    all: [...all.values()],
    base: [...base.values()],
    stone: [...stone.values()],
    bloodline: [...bloodline.values()],
  };
}

/**
 * 仅保留最高阶形态（对齐 Flutter `Pet.isHighestStage` + `_SkillLearnersSection._filterByStage`）。
 *
 * 判定分两级（**家族/链级 + 形态级**），与 `matchFeature('highestStage')` 同口径：
 * 1. 家族级：本物种是所属进化链（`family_id`）的常驻顶点 `family.isChainFinal`
 *    （等价 Flutter `pet.evolutionStage == 家族 maxStage`，见 loadPetCatalog 预计算），
 *    或本物种存在首领形态（首领由最高阶进化而来 → 一并计入，等价 Flutter `pet.hasLeaderForm`）。
 * 2. 形态级：排除首领形态本身（首领形态 = 对战内临时进化，不单独作为「学习该技能的精灵」展示；
 *    其技能池已由同物种常驻形态/链顶点承载）。
 *
 * 2026-09-14 修复（用户报告 Bug：默认开启「仅显示最高阶」仍出现低阶形态）：
 * 原实现按 `family.id`（图鉴条目 id，**链上每物种各自独立**）分组，取「学习者子集内」最大 stage，
 * 导致共享同一 `family_id` 的进化链（如 family_41 = 小草虫 st1 / 草衣虫 st2 / 花衣蝶 st3）
 * 被拆成 3 组、各组都留下自己的「组内最高阶」→ 小草虫/草衣虫也过筛。
 * 现改为按链（`familyId` 预计算的 isChainFinal）判定，实测与 Flutter 基准在全部 579 个技能上一致。
 */
export function filterHighestStageLearners(learners: SkillLearner[]): SkillLearner[] {
  return learners.filter(
    ({ family, form }) =>
      // 家族级：链顶点，或含首领形态（对齐 Flutter isHighestStage 的「stage 最大 或 hasLeaderForm」）
      (family.isChainFinal === true || family.forms.some(isLeaderForm))
      // 形态级：排除首领形态本身
      && !isLeaderForm(form),
  );
}

// ── 特征筛选（对齐 Flutter PetFeatureFilter 六值；PetListPage / SpeedRankingPage 共用） ──

/** 特征筛选键 */
export type FeatureKey = 'any' | 'noEvolution' | 'highestStage' | 'multiForm' | 'branchEvolution' | 'leaderForm';

/** 特征筛选选项（含展示文案） */
export const FEATURE_OPTIONS: Array<{ value: FeatureKey; label: string }> = [
  { value: 'any', label: '不限' },
  { value: 'noEvolution', label: '不可进化' },
  { value: 'highestStage', label: '最高阶' },
  { value: 'multiForm', label: '多形态' },
  { value: 'branchEvolution', label: '分支进化' },
  { value: 'leaderForm', label: '首领化' },
];

/** 是否为首领形态（form_type 以 leader 结尾：leader / variant_leader）。
 * 首领形态 = 对战内临时进化的最终形态（用户确认 2026-09-03），
 * 不计入「多形态」的普通形态数，也不单独作为可携带普通形态展示。 */
export function isLeaderForm(form: PetFormEntry): boolean {
  return form.formType === 'leader' || form.formType === 'variant_leader';
}

/** 特征判定（2026-09-03 用户确认语义；loadPetCatalog 预计算链式字段） */
export function matchFeature(family: PetFamily, key: FeatureKey): boolean {
  const forms = family.forms ?? [];
  switch (key) {
    case 'any':
      return true;
    case 'noEvolution':
      // 不可进化 = 同 family_id 进化链的常驻顶点 且 无普通进化来源。
      // 首领形态（对战内临时进化）不影响判定（迪莫仅可战斗内首领化 → 仍属不可进化）。
      return family.isChainFinal === true && family.normalHasParent !== true;
    case 'highestStage':
      // 最高阶 = 同 family_id 普通进化链的顶点（常驻最终进化，排除首领形态）。
      return family.isChainFinal === true;
    case 'multiForm':
      // 多形态 = 非首领形态（default+variant）数量 > 1（对齐 Android hasMultipleForms /
      // Flutter hasMultipleForms：首领形态存于 leaderForms 不计入普通形态数）。
      return forms.filter((f) => !isLeaderForm(f)).length > 1;
    case 'branchEvolution': {
      // 判定方式一：进化链数据中存在一个父形态拥有多个不同子形态
      const childCounts = new Map<number, number>();
      for (const f of forms) {
        if (f.evolvesFromId != null) childCounts.set(f.evolvesFromId, (childCounts.get(f.evolvesFromId) ?? 0) + 1);
      }
      if ([...childCounts.values()].some((c) => c > 1)) return true;
      // 判定方式二（兜底）：家族内有 2+ 个首领形态（与 hasBranchEvolution 语义对齐）
      const leaderCount = forms.filter(isLeaderForm).length;
      return leaderCount >= 2;
    }
    case 'leaderForm':
      // 匹配 leader 和 variant_leader（导出脚本保留了 form_type 末尾的 leader 后缀）
      return forms.some(isLeaderForm);
  }
}
