/**
 * 文章正文中游戏资源引用（game embed）的渲染层水合。
 *
 * 背景：deltaToHtml 已将 insert={game:{...}} 序列化为
 * <span class="article-game-embed" data-*="...">占位文本</span>（纯文本，不可交互）。
 * 本模块在 <article> 注入后从 DOM 的 data-* 反解析原始字段（gameEmbedFromElement），
 * 并把占位节点升级为可交互的行内链接（图标 + 名称），整体作为 WidgetSpan 与普通文本混排，
 * 对齐 Flutter GameEmbedWidget（精灵/技能/属性/血脉/魔法/特性）。
 *
 * 渲染视觉（对齐 Flutter，图标 URL 来自与图鉴/技能同源的解析器，L1-008；无类别徽标/卡片背景）：
 * - pet：精灵小头像 petAvatarUrlByPetName + 精灵名，点击 /pets/{familyId}
 * - skill：技能图标 skillIconUrl + 技能名，点击 /skills/{skillId}
 * - type：属性图标 typeIconUrl + 中文属性名（无详情页，信息卡）
 * - bloodline/magic/trait：Web 数据层无独立图标源 → 仅名称文本（对齐 Flutter icon 缺失时降级）
 *
 * 设计要点：
 * - 名称**始终渲染**（即使图标/目录/导航失败也保证「渲染生效」），图标缺失时仅名称（对齐 Flutter）；
 *   点击跳转的 id 解析为**惰性异步**（目录已缓存、幂等，失败静默）。
 * - 纯 DOM 操作，注入替换 .article-game-embed 节点，不与 React 虚拟 DOM 冲突
 *   （dangerouslySetInnerHTML 内容由 React 托管，本模块只改其叶子节点）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，跳转/解析经目录层收口）、L2-016（复用 catalog 解析器）
 */
import { gameEmbedFromElement, gameEmbedDisplayText, type GameEmbedData } from './gameEmbed';
import { loadPetCatalog, petAvatarUrlByPetName } from '../data/petCatalog';
import { loadSkillCatalog, skillIconUrl } from '../data/skillCatalog';
import { typeIconUrl } from '../data/typeChartCatalog';
import { hydrateLinkPreviews } from './linkPreviewHydrate';

/** 点击跳转函数签名（对齐 useNavigate）。 */
export type EmbedNavigate = (path: string) => void;

/** 从 DOM 反解析并水合所有 game embed 占位节点为卡片。
 *
 * 幂等：只针对仍为 .article-game-embed 占位状态、且已连接的节点升级，重复调用不会重复替换。
 *
 * interactive（2026-11-20）：false 时只渲染「图标 + 名称」不挂点击跳转——供编辑器
 * 预览态使用（编辑中点击引用会跳离页面丢失编辑态，故预览仅呈现素材形态）。
 */
export function hydrateGameEmbeds(container: HTMLElement, navigate: EmbedNavigate, interactive = true): void {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>('.article-game-embed'));
  for (const node of nodes) {
    if (!node.isConnected) continue;
    const data = gameEmbedFromElement(node);
    const card = buildCard(data, navigate, interactive);
    node.replaceWith(card);
  }
}

/** 富文本统一水合入口（2026-11-21）：game embed 占位 + B 站链接标题，共用调用方的一个
 * MutationObserver 循环（L1-016——三处消费点只接这一个函数，新增水合类型在此追加）。 */
export function hydrateRichContent(container: HTMLElement, navigate: EmbedNavigate, interactive = true): void {
  hydrateGameEmbeds(container, navigate, interactive);
  hydrateLinkPreviews(container);
}

/** 构建单条资源引用的行内链接：图标 + 名称（对齐 Flutter GameEmbedWidget）。
 *
 * 2026-09-04：原实现渲染「图标 + 名称 + 类型徽标」胶囊卡片，与 Flutter 参考端
 * 行内「图标 + 名称」（品牌色下划线）不符；现改为行内「图标 + 名称」，去掉类别徽标
 * 与卡片背景/边框——名称始终展示（图标缺失时仅名称，对齐 Flutter 降级表现）。
 * 精灵/技能整体可点击跳详情（interactive=false 时不挂点击，供预览态）；其余为行内信息。
 */
function buildCard(data: GameEmbedData, navigate: EmbedNavigate, interactive: boolean): HTMLElement {
  const card = document.createElement('span');
  card.className = 'article-game-embed-card';
  card.setAttribute('data-kind', data.kind);
  const label = gameEmbedDisplayText(data);

  // 图标（不同 kind 用对应源解析器；缺失时跳过图标、仅名称，对齐 Flutter icon==null 降级）
  const url = iconUrlOf(data);
  if (url) {
    const icon = document.createElement('span');
    icon.className = 'article-game-embed-icon';
    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    img.loading = 'lazy';
    img.title = label;
    icon.appendChild(img);
    card.appendChild(icon);
  }

  // 名称（品牌色下划线链接样式，始终渲染）
  const name = document.createElement('span');
  name.className = 'article-game-embed-name';
  name.textContent = label;
  card.appendChild(name);

  // 精灵/技能整体可点击跳详情（interactive=false 跳过，预览态防误触跳离编辑器）
  if (interactive && (data.kind === 'pet' || data.kind === 'skill')) {
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    const go = () => navigateToKind(data, navigate);
    card.addEventListener('click', go);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        go();
      }
    });
  }
  return card;
}

/** 图标 URL 解析（bloodline/magic/trait 无独立图标源 → null，降级为仅名称，对齐 Flutter）。 */
function iconUrlOf(data: GameEmbedData): string | null {
  switch (data.kind) {
    case 'pet':
      return petAvatarUrlByPetName(data.name);
    case 'skill':
      return skillIconUrl(data.name);
    case 'type':
      return data.element ? typeIconUrl(data.element) : null;
    default:
      return null;
  }
}

/** 按 kind 解析详情路由并跳转（目录异步拉取且缓存，命中失败静默）。 */
async function navigateToKind(data: GameEmbedData, navigate: EmbedNavigate): Promise<void> {
  try {
    if (data.kind === 'pet') {
      const hit = await resolvePetId(data);
      // deep-link（2026-09-13 修复）：携带 ?form= 定位到卡片所示形态，
      // 避免 PetDetailPage 回落 formIndex=0（首个形态）导致「卡片展示形态 ≠ 落地形态」。
      if (hit != null) navigate(`/pets/${hit.familyId}?form=${hit.formId}`);
    } else if (data.kind === 'skill') {
      const id = await resolveSkillId(data);
      if (id != null) navigate(`/skills/${id}`);
    }
  } catch {
    // 目录加载失败 → 静默（卡片仍可展示，不阻塞阅读）
  }
}

/**
 * 从精灵目录解析卡片所属「家族 id + 形态 id」（优先 formUid 精确匹配 → name/formName 兜底）。
 * 返回形态级定位信息，供 deep-link 携带 `?form=`（2026-09-13）。
 */
async function resolvePetId(data: GameEmbedData): Promise<{ familyId: number; formId: number } | null> {
  const families = await loadPetCatalog();
  const uid = data.formUid || null;
  if (uid) {
    const byUid = families.find((fm) => fm.forms.some((f) => f.formUid === uid));
    const form = byUid?.forms.find((f) => f.formUid === uid);
    if (byUid && form) return { familyId: byUid.id, formId: form.formId };
  }
  const byName = families.find((fm) =>
    fm.forms.some((f) => f.petName === data.name && (data.formName === '' || f.formName === data.formName)),
  );
  if (!byName) return null;
  // 兜底：未给出 formUid 时，用命名匹配到的形态（无匹配名则取主形态）
  const form =
    byName.forms.find(
      (f) => f.petName === data.name && (data.formName === '' || f.formName === data.formName),
    ) ?? byName.mainForm;
  return { familyId: byName.id, formId: form.formId };
}

/** 从技能目录解析技能 id（优先 skillUid 精确匹配 → 名称兜底）。 */
async function resolveSkillId(data: GameEmbedData): Promise<number | null> {
  const skills = await loadSkillCatalog();
  const uid = data.formUid || null;
  if (uid) {
    const byUid = skills.find((s) => s.skillUid === uid);
    if (byUid) return byUid.id;
  }
  const byName = skills.find((s) => s.name === data.name);
  return byName ? byName.id : null;
}
