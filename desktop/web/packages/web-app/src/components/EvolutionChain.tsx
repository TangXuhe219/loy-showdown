/**
 * 进化链组件（对齐 Flutter pet_detail_page.dart:1873-2803，形态级树形展示）
 *
 * 结构（与 Flutter _EvolutionChainCard 一族同构）：
 * - 森林构建：从同 family_id 家族列表展平全部形态（含 leader），以
 *   evolvesFromId → formId 为父子关系；leader 形态 evolvesFromId 为空时按
 *   业务规则虚拟挂载（① 同图鉴号+同形态名的非 leader 优先；② 兜底同图鉴号
 *   最高阶非 leader），不修改原数据。
 * - 卡片：单线路径（根→当前→末端第一条子链）水平排列 + 连接器（点击展开/
 *   收起进化条件，当前形态相邻连接线自动展开）+ 进化条件常驻列表 + 「查看详情」。
 * - 弹窗：完整森林树形展示（分支垂直排列），横向+纵向滚动。
 * - deep-link：节点点击跳转该形态详情页（?form={formId} 定位形态，replace
 *   语义对齐 Flutter pushReplacement + initialFormUid）。
 *
 * ✅ 符合 L1-003（纯展示，树构建在 useMemo）、L1-007/008（tokens 取值）
 */
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { inboundEvolution, isLeaderForm, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { PetSpriteImage } from './PetSpriteImage';

/** 形态级进化树节点（对齐 Flutter _FormNode） */
interface EvoNode {
  form: PetFormEntry;
  family: PetFamily;
  parent: EvoNode | null;
  children: EvoNode[];
}

/** 展平条目（形态 + 所属家族，对齐 _FormEntry） */
interface FormEntryWithFamily {
  form: PetFormEntry;
  family: PetFamily;
}

/** 稳定比较（数字升序，兜底排序用） */
const byIdAsc = (a: PetFormEntry, b: PetFormEntry) => a.formId - b.formId;

/**
 * 为 evolvesFromId=null 的 leader 形态计算虚拟父形态 id（对齐
 * _resolveLeaderVirtualFromId，不改原数据）：
 * 1. 优先匹配：同图鉴号 + 同形态名的非 leader 形态
 * 2. 兜底匹配：同图鉴号的最高阶非 leader 形态（stage 降序，id 升序）
 */
function resolveLeaderVirtualFromId(entries: FormEntryWithFamily[]): Map<number, number> {
  const result = new Map<number, number>();
  const candidates = entries.filter((e) => !isLeaderForm(e.form));
  for (const entry of entries) {
    if (!isLeaderForm(entry.form) || entry.form.evolvesFromId != null) continue;
    let match: PetFormEntry | null = null;
    const formName = entry.form.formName;
    if (formName) {
      for (const c of candidates) {
        if (c.form.pokedexNo === entry.form.pokedexNo && c.form.formName === formName) {
          match = c.form;
          break;
        }
      }
    }
    if (!match) {
      const sameDex = candidates.filter((c) => c.form.pokedexNo === entry.form.pokedexNo);
      sameDex.sort((a, b) => {
        const stageCmp = (b.form.evolutionStage ?? 1) - (a.form.evolutionStage ?? 1);
        if (stageCmp !== 0) return stageCmp;
        return a.form.formId - b.form.formId;
      });
      match = sameDex[0]?.form ?? null;
    }
    if (match) result.set(entry.form.formId, match.formId);
  }
  return result;
}

/**
 * 构建形态级进化森林（对齐 _EvolutionForestBuilder.build）。
 * 根排序：主默认形态优先 → default 形态优先 → formId 稳定；
 * 子排序：进化阶段 → 图鉴号 → leader 后置 → 主默认形态优先 → formId；
 * 兜底：无根（数据异常）时取 stage 最小的形态作根。
 */
function buildEvolutionForest(families: PetFamily[]): EvoNode[] {
  const entries: FormEntryWithFamily[] = [];
  for (const family of families) {
    for (const form of family.forms) entries.push({ form, family });
  }
  if (entries.length === 0) return [];

  const virtualFromId = resolveLeaderVirtualFromId(entries);
  const childrenMap = new Map<number, FormEntryWithFamily[]>();
  const roots: FormEntryWithFamily[] = [];
  for (const entry of entries) {
    const fromId = entry.form.evolvesFromId ?? virtualFromId.get(entry.form.formId);
    if (fromId == null) roots.push(entry);
    else {
      const list = childrenMap.get(fromId);
      if (list) list.push(entry);
      else childrenMap.set(fromId, [entry]);
    }
  }

  roots.sort((a, b) => {
    const aPrimary = a.form.isPrimaryForm ? 0 : 1;
    const bPrimary = b.form.isPrimaryForm ? 0 : 1;
    if (aPrimary !== bPrimary) return aPrimary - bPrimary;
    const aDefault = a.form.formType === 'default' ? 0 : 1;
    const bDefault = b.form.formType === 'default' ? 0 : 1;
    if (aDefault !== bDefault) return aDefault - bDefault;
    return byIdAsc(a.form, b.form);
  });

  if (roots.length === 0) {
    const sorted = [...entries].sort(
      (a, b) => (a.form.evolutionStage ?? 1) - (b.form.evolutionStage ?? 1),
    );
    roots.push(sorted[0]);
  }

  const buildNode = (entry: FormEntryWithFamily, parent: EvoNode | null): EvoNode => {
    const childEntries = [...(childrenMap.get(entry.form.formId) ?? [])];
    childEntries.sort((a, b) => {
      const stageCmp = (a.form.evolutionStage ?? 1) - (b.form.evolutionStage ?? 1);
      if (stageCmp !== 0) return stageCmp;
      const dexCmp = a.form.pokedexNo - b.form.pokedexNo;
      if (dexCmp !== 0) return dexCmp;
      const aType = isLeaderForm(a.form) ? 1 : 0;
      const bType = isLeaderForm(b.form) ? 1 : 0;
      if (aType !== bType) return aType - bType;
      // 同阶多分支（如阿瓦鲨的柠檬鲨/虎纹鲨两个样子）：默认形态优先，让单线卡取
      // 「主分支」（对齐 roots 排序口径），而不是按 formId 任取一条
      const aDefault = a.form.formType === 'default' ? 0 : 1;
      const bDefault = b.form.formType === 'default' ? 0 : 1;
      if (aDefault !== bDefault) return aDefault - bDefault;
      const aPrimary = a.form.isPrimaryForm ? 0 : 1;
      const bPrimary = b.form.isPrimaryForm ? 0 : 1;
      if (aPrimary !== bPrimary) return aPrimary - bPrimary;
      return a.form.formId - b.form.formId;
    });
    const node: EvoNode = { form: entry.form, family: entry.family, parent, children: [] };
    node.children = childEntries.map((c) => buildNode(c, node));
    return node;
  };

  return roots.map((root) => buildNode(root, null));
}

/** 深度优先查找节点（对齐 findNode） */
function findNode(forest: EvoNode[], formId: number): EvoNode | null {
  const walk = (node: EvoNode): EvoNode | null => {
    if (node.form.formId === formId) return node;
    for (const child of node.children) {
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  for (const root of forest) {
    const found = walk(root);
    if (found) return found;
  }
  return null;
}

/**
 * 构建从根到末端的单线路径（对齐 buildSingleLine）：
 * 向上追溯到根，再从当前形态向下始终选第一条子节点直到叶子（不含分支）。
 */
function buildSingleLine(forest: EvoNode[], currentFormId: number): EvoNode[] {
  const current = findNode(forest, currentFormId);
  if (!current) return [];
  const path: EvoNode[] = [];
  let node: EvoNode | null = current;
  while (node) {
    path.unshift(node);
    node = node.parent;
  }
  let tail = current;
  while (tail.children.length > 0) {
    tail = tail.children[0];
    path.push(tail);
  }
  return path;
}

/**
 * 兜底单线：当前形态在族内无任何进化关系（单线路径仅自身 1 个节点）时，取同图鉴号的
 * **全部形态**并列展示（即「多形态」集合，如海枝枝 4 纶布 / 雪绒鸟四季），口径对齐
 * Android `familyForms` 全铺；避免渲染成残缺单节点卡。同图鉴号仅自身时退回单节点。
 */
function buildSiblingLine(families: PetFamily[], currentFormId: number): EvoNode[] {
  const all: FormEntryWithFamily[] = [];
  for (const family of families) {
    for (const form of family.forms) all.push({ form, family });
  }
  const current = all.find((e) => e.form.formId === currentFormId);
  if (!current) return [];
  return all
    .filter((e) => e.form.pokedexNo === current.form.pokedexNo)
    .sort((a, b) => byIdAsc(a.form, b.form))
    .map((e) => ({ form: e.form, family: e.family, parent: null, children: [] }));
}

/**
 * 格式化进化条件文本（对齐 Flutter _formatEvolutionCondition：等级+描述合并，\n 分隔）。
 *
 * 数据源（2026-09-13 变更）：入向条件取自形态自身的 evolution_chain 数组中
 * isCurrent 节点（pet_evolution_chain 表为唯一权威源），原顶层
 * evolveLevel/evolveCondition 已随导出契约移除。
 * evolveLevel 数据层已含 "Lv." 前缀（如 "Lv.20"），须原样使用、不可再补前缀；
 * 空串按无值处理（对齐 Flutter isNotEmpty）。
 */
function formatEvolutionCondition(form: PetFormEntry): string | null {
  const node = inboundEvolution(form);
  if (!node) return null;
  const level = node.evolveLevel.trim() || null;
  const condition = node.evolveCondition.trim() || null;
  if (level && condition) return `${level}\n${condition}`;
  return level ?? condition;
}

/** 进化条件常驻列表条目（对齐 _EvolutionConditionEntry） */
interface ConditionEntry {
  petName: string;
  formName: string;
  condition: string;
}

/**
 * 单个形态节点（立绘 + 名字；当前形态主色边框；点击 deep-link 到该形态详情）
 *
 * 显示名口径（2026-11-19 修正，用户实机反馈「进化形态的会是形态的名字」）：
 * - 主名 = 形态的物种名 `pet_name`（首领形态的 petName 即首领名，如「圣光迪莫」）；
 * - `form_name` 非空时作为**次级小字**补充（如「阿瓦鲨」+「柠檬鲨的样子」），
 *   不再用 `form_name || family.name` 当主名——旧口径会让进化链节点只显示
 *   「柠檬鲨的样子」「虎纹鲨的样子」，物种名「阿瓦鲨」不上屏。
 */
function EvolutionFormTile({ node, isCurrent }: { node: EvoNode; isCurrent: boolean }) {
  const navigate = useNavigate();
  const isLeader = isLeaderForm(node.form);
  const displayName = node.form.petName;
  const subName = !isLeader && node.form.formName ? node.form.formName : null;

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="evolution_node"
      onClick={() =>
        // deep-link：?form= 定位形态（replace 对齐 pushReplacement + initialFormUid）
        navigate(`/pets/${node.family.id}?form=${node.form.formId}`, { replace: true })
      }
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          navigate(`/pets/${node.family.id}?form=${node.form.formId}`, { replace: true });
        }
      }}
      style={{
        width: 76,
        padding: '4px 4px',
        borderRadius: borderRadius.md,
        border: isCurrent ? `2px solid ${colors.primary}` : '2px solid transparent',
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        flexShrink: 0,
        boxSizing: 'border-box',
      }}
    >
      <div style={{ width: 56, height: 56, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <PetSpriteImage familyName={node.family.name} form={node.form} preferThumb />
      </div>
      <span
        style={{
          marginTop: 4,
          fontSize: isLeader ? 10 : 12,
          fontWeight: isCurrent ? 700 : 400,
          color: isCurrent ? colors.primary : colors.textSecondary,
          maxWidth: 68,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          textAlign: 'center',
        }}
      >
        {displayName}
      </span>
      {subName && (
        <span
          style={{
            fontSize: 9,
            lineHeight: 1.2,
            color: colors.textTertiary,
            maxWidth: 68,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            textAlign: 'center',
          }}
        >
          {subName}
        </span>
      )}
    </div>
  );
}

/** 水平进化连接器（横线 + 可展开条件标签；当前形态相邻连接线自动展开） */
function EvolutionConnector({
  connectorKey,
  condition,
  isExpanded,
  isAutoExpand,
  onToggle,
}: {
  connectorKey: string;
  condition: string | null;
  isExpanded: boolean;
  isAutoExpand: boolean;
  onToggle: (key: string) => void;
}) {
  const showCondition = (isExpanded || isAutoExpand) && condition != null;
  return (
    <div
      data-testid="evolution_connector"
      onClick={() => onToggle(connectorKey)}
      style={{
        display: 'flex',
        alignItems: 'center',
        cursor: 'pointer',
        flexShrink: 0,
        alignSelf: 'center',
      }}
    >
      <span style={{ height: 2, width: 12, background: colors.border, display: 'inline-block' }} />
      {showCondition ? (
        <>
          <span
            style={{
              padding: '2px 6px',
              borderRadius: borderRadius.sm,
              background: colors.surfaceSecondary,
              fontSize: 10,
              color: colors.textSecondary,
              textAlign: 'center',
              whiteSpace: 'pre-line',
              lineHeight: 1.3,
              margin: '0 2px',
            }}
          >
            {condition}
          </span>
          <span style={{ height: 2, width: 12, background: colors.border, display: 'inline-block' }} />
        </>
      ) : (
        <span style={{ height: 2, width: 12, background: colors.border, display: 'inline-block' }} />
      )}
    </div>
  );
}

/** 连接器展开键（{父formId}_{子formId}） */
const connectorKeyOf = (parentFormId: number, childFormId: number) => `${parentFormId}_${childFormId}`;

/** 水平单线进化链（卡片用，不含分支；对齐 _EvolutionChainHorizontal） */
function EvolutionChainHorizontal({
  path,
  currentFormId,
  expandedKey,
  onToggleConnector,
}: {
  path: EvoNode[];
  currentFormId: number;
  expandedKey: string | null;
  onToggleConnector: (key: string) => void;
}) {
  if (path.length === 0) return null;
  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', minWidth: 'max-content' }}>
        {path.map((node, i) => (
          <div key={node.form.formId} style={{ display: 'flex', alignItems: 'center' }}>
            <EvolutionFormTile node={node} isCurrent={node.form.formId === currentFormId} />
            {i < path.length - 1 && (
              <EvolutionConnector
                connectorKey={connectorKeyOf(node.form.formId, path[i + 1].form.formId)}
                condition={formatEvolutionCondition(path[i + 1].form)}
                isExpanded={expandedKey === connectorKeyOf(node.form.formId, path[i + 1].form.formId)}
                isAutoExpand={node.form.formId === currentFormId || path[i + 1].form.formId === currentFormId}
                onToggle={onToggleConnector}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** 递归树渲染（弹窗用，含分支；对齐 _EvolutionTreeHorizontal）：
 * 叶子=节点；单子=节点+连接器+递归；多子=子树垂直排列（各带连接器） */
function EvolutionTree({
  node,
  currentFormId,
  expandedKey,
  onToggleConnector,
}: {
  node: EvoNode;
  currentFormId: number;
  expandedKey: string | null;
  onToggleConnector: (key: string) => void;
}) {
  const children = node.children;
  if (children.length === 0) {
    return <EvolutionFormTile node={node} isCurrent={node.form.formId === currentFormId} />;
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center' }}>
      <EvolutionFormTile node={node} isCurrent={node.form.formId === currentFormId} />
      {children.length === 1 ? (
        <>
          <EvolutionConnector
            connectorKey={connectorKeyOf(node.form.formId, children[0].form.formId)}
            condition={formatEvolutionCondition(children[0].form)}
            isExpanded={expandedKey === connectorKeyOf(node.form.formId, children[0].form.formId)}
            isAutoExpand={children[0].form.formId === currentFormId || node.form.formId === currentFormId}
            onToggle={onToggleConnector}
          />
          <EvolutionTree
            node={children[0]}
            currentFormId={currentFormId}
            expandedKey={expandedKey}
            onToggleConnector={onToggleConnector}
          />
        </>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, alignItems: 'flex-start' }}>
          {children.map((child) => (
            <div key={child.form.formId} style={{ display: 'flex', alignItems: 'center' }}>
              <EvolutionConnector
                connectorKey={connectorKeyOf(node.form.formId, child.form.formId)}
                condition={formatEvolutionCondition(child.form)}
                isExpanded={expandedKey === connectorKeyOf(node.form.formId, child.form.formId)}
                isAutoExpand={child.form.formId === currentFormId || node.form.formId === currentFormId}
                onToggle={onToggleConnector}
              />
              <EvolutionTree
                node={child}
                currentFormId={currentFormId}
                expandedKey={expandedKey}
                onToggleConnector={onToggleConnector}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 进化条件常驻列表（对齐 _EvolutionConditionList：每行「形态名：条件」，多行 \n 换行） */
function EvolutionConditionList({ entries }: { entries: ConditionEntry[] }) {
  return (
    <div
      style={{
        padding: '6px 8px',
        borderRadius: borderRadius.md,
        background: colors.surfaceSecondary,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {entries.map((entry, i) => {
        const displayName = entry.formName ? `${entry.petName}（${entry.formName}）` : entry.petName;
        return (
          <div key={`${entry.petName}:${i}`}>
            <div style={{ display: 'flex', alignItems: 'flex-start', padding: '3px 0' }}>
              <span style={{ width: 80, flexShrink: 0, paddingRight: 8, fontSize: 12, fontWeight: 500, color: colors.text, boxSizing: 'border-box' }}>
                {displayName}
              </span>
              <span style={{ flex: 1, fontSize: 12, color: colors.textSecondary, lineHeight: 1.3, whiteSpace: 'pre-line' }}>
                {entry.condition}
              </span>
            </div>
            {i < entries.length - 1 && <div style={{ height: 1, background: colors.border, opacity: 0.5, margin: '2px 0' }} />}
          </div>
        );
      })}
    </div>
  );
}

/**
 * 完整进化树详情弹窗（对齐 _EvolutionDetailDialog）：
 * 标题 + 关闭按钮 + 纵向多棵树（横向/纵向双向滚动），弹窗内独立维护连接线展开态。
 */
export function EvolutionDetailModal({
  familyList,
  currentFormId,
  onClose,
}: {
  familyList: PetFamily[];
  currentFormId: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const forest = useMemo(() => buildEvolutionForest(familyList), [familyList]);
  const toggle = (key: string) => setExpandedKey((cur) => (cur === key ? null : key));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('evolution_full_title')}
      data-testid="evolution_detail_modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 300,
        background: 'rgba(0,0,0,0.54)', /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: spacing.xl,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          maxHeight: 600,
          maxWidth: 860,
          width: '100%',
          padding: spacing.lg,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: spacing.md }}>
          <span style={{ ...typography.h3, color: colors.text, flex: 1 }}>{t('evolution_full_title')}</span>
          <button
            type="button"
            aria-label={t('pet_detail_close')}
            onClick={onClose}
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', display: 'flex', color: colors.textSecondary, padding: 4 }}
          >
            <X size={20} />
          </button>
        </div>
        <div style={{ overflowY: 'auto' }}>
          <div style={{ overflowX: 'auto' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md, alignItems: 'flex-start', minWidth: 'max-content' }}>
              {forest.map((root) => (
                <EvolutionTree
                  key={root.form.formId}
                  node={root}
                  currentFormId={currentFormId}
                  expandedKey={expandedKey}
                  onToggleConnector={toggle}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 进化链卡片（详情页资料 Tab 内嵌；对齐 _EvolutionChainCard）：
 * 族内形态总数 ≤1 时隐藏（多形态/带分支/含首领族一律展示）；
 * 路径上有进化条件时常驻列表展示；「查看详情」打开完整树弹窗。
 */
export default function EvolutionChain({
  family,
  catalog,
  currentFormId,
}: {
  family: PetFamily;
  /** 图鉴全量（同 family_id 家族查询） */
  catalog: PetFamily[];
  currentFormId: number;
}) {
  const { t } = useTranslation();
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const toggle = (key: string) => setExpandedKey((cur) => (cur === key ? null : key));

  const familyList = useMemo(
    () => (family.familyId ? catalog.filter((f) => f.familyId === family.familyId) : [family]),
    [family, catalog],
  );

  const { path, conditionEntries } = useMemo(() => {
    const forest = buildEvolutionForest(familyList);
    const line = forest.length > 0 ? buildSingleLine(forest, currentFormId) : [];
    // 单线仅 1 个节点 = 该形态在族内无进化关系 ⇒ 退回「同图鉴号多形态」并列展示
    const displayLine = line.length > 1 ? line : buildSiblingLine(familyList, currentFormId);
    const entries: ConditionEntry[] = [];
    for (let i = 1; i < displayLine.length; i++) {
      const form = displayLine[i].form;
      const condition = formatEvolutionCondition(form);
      if (condition) {
        entries.push({ petName: form.petName, formName: form.formName, condition });
      }
    }
    return { path: displayLine, conditionEntries: entries };
  }, [familyList, currentFormId]);

  // 可见性判据（2026-09-13 放宽 → 2026-09-14 再放宽为「单节点也显示」，用户确认）：
  // 2026-09-13：原判据用 familyList.length（同 family_id 的**物种**数），把「单物种多形态」族
  // （迪莫 5 形态 / 鸭吉吉 12 / 幽影树 2 / 恶魔狼 2）误判为独立精灵而隐藏；这些族在
  // bwiki/nrc 上带首领化进化条件（如圣光迪莫「通过至尊光戒首领化」），evolution_chain
  // 数据完整，应展示 ⇒ 改用族内**形态**总数判定。
  // 2026-09-14：用户追加确认「真·单形态独立精灵（公平鸽 / 噼啪鸟 / 果实立方人 #466 等 15 个）
  // 也显示单节点」⇒ 移除 familyFormCount <= 1 守卫，改为按**渲染路径**兜底判定。
  // ⚠️ by design：此判据刻意比参考端宽（Flutter `family.length <= 1` 隐藏、Android 冻结版
  // `familyForms.size > 1` 隐藏）；本次三端同步放宽（Web / Android / Windows 复用 Web），
  // Flutter 参考端已冻结不再改动，差异记入交付说明。
  // 保留 path.length === 0 兜底：catalog 尚未含该族（数据未加载）或当前形态不在族内时，
  // 不渲染「有头无节点」的空壳卡片。
  if (path.length === 0) return null;

  return (
    <div
      style={{
        background: colors.surface,
        borderRadius: borderRadius.xl,
        border: `1px solid ${colors.border}`,
        padding: 16,
        marginBottom: spacing.lg,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
        <span style={{ ...typography.body, fontWeight: 600, letterSpacing: -0.22, color: colors.text, flex: 1 }}>
          {t('pet_detail_evolution_chain')}
        </span>
        <button
          type="button"
          data-testid="evolution_view_detail"
          onClick={() => setDetailOpen(true)}
          style={{
            border: 'none',
            background: 'transparent',
            color: colors.primary,
            fontSize: 13,
            fontWeight: 500,
            cursor: 'pointer',
            padding: 0,
          }}
        >
          {t('evolution_view_detail')}
        </button>
      </div>

      <EvolutionChainHorizontal
        path={path}
        currentFormId={currentFormId}
        expandedKey={expandedKey}
        onToggleConnector={toggle}
      />

      {/* 进化条件常驻列表（仅路径中存在条件时渲染，数据驱动） */}
      {conditionEntries.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <EvolutionConditionList entries={conditionEntries} />
        </div>
      )}

      {detailOpen && (
        <EvolutionDetailModal
          familyList={familyList}
          currentFormId={currentFormId}
          onClose={() => setDetailOpen(false)}
        />
      )}
    </div>
  );
}
