/**
 * 轻量 Markdown 编辑器（P1-3 富文本升级；S4/S5 2026-09-08 对齐 Flutter 编辑器能力）。
 *
 * 实际实现效果：
 * - textarea 编辑 Markdown 子集（标题/加粗/斜体/代码/删除线/列表/引用/链接/图片）
 * - 「编辑 / 预览」切换：预览复用 deltaToHtml(mdToDelta(text)) 与详情页同源渲染
 * - 语法工具栏：H/B/I/代码 + S5 补齐 删除线/列表/引用/链接（链接带显示文字+地址小面板，
 *   对齐 Flutter _showLinkDialog），选区包裹/行首前缀插入
 * - S4 资源插入面板：「资源」按钮展开 6 类 Tab（精灵/技能/属性/血脉/魔法/特性，
 *   对齐 Flutter ResourcePickerSheet），搜索选择后插 `【类型:payload】`；
 *   textarea 选中文本作为外显文字（`【精灵:迪莫:汪汪】`，对齐 Flutter v1.6 语义）
 * - S4 词库防抖检测：正文变化 300ms 防抖后按词库最长匹配出候选（屏蔽 `【...】` 已引用
 *   标记内部，对齐 Flutter rich_text_detector），候选条点击 → 该处替换为引用标记
 *   （Flutter 以点状下划线标记候选，Web textarea 无法行内标记，降级为候选条等价能力）
 * - 字符数由调用方展示（本组件不持有业务状态）
 *
 * 词库数据：petCatalog / skillCatalog / seedDataSource(共鸣魔法) 异步一次性加载，
 * 加载失败时词库降级（属性/血脉仍可用），面板对应 Tab 显示空态。
 *
 * 分层：components 层，无业务逻辑；资源词库为编辑器能力数据（目录层只读消费）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { TFunction } from 'i18next';
import { allElementTypes, colors, typeColorMap, typography, TypeIcon, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import { filterItems } from '../core/search/searchCore';
import { seedDataSource } from '../data/seedDataSource';
import { mdToDelta } from '../utils/mdToDelta';
import { deltaToHtml } from '../utils/deltaToHtml';
import { hydrateRichContent } from '../utils/articleGameEmbed';

interface Props {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  minHeight?: number;
  /** 工具栏 i18n 标签（由调用方传入，避免组件依赖 i18n） */
  labels?: { edit: string; preview: string };
}

// ── S4：资源词库与引用标记（对齐 Flutter rich_text_detector / resource_picker_sheet） ──

/** 资源 Tab（顺序对齐 Flutter GameEmbedKind；labelKey 消费 md_tab_* 键——引用标记语法 `【类型:…】` 本身为功能性格式不做 i18n） */
const EMBED_KIND_TABS = [
  { kind: 'pet', labelKey: 'md_tab_pet' },
  { kind: 'skill', labelKey: 'md_tab_skill' },
  { kind: 'type', labelKey: 'md_tab_type' },
  { kind: 'bloodline', labelKey: 'md_tab_bloodline' },
  { kind: 'magic', labelKey: 'md_tab_magic' },
  { kind: 'trait', labelKey: 'md_tab_trait' },
] as const;
type PickKind = (typeof EMBED_KIND_TABS)[number]['kind'];

/** 词库词条：name 为匹配词，marker 为点击后插入的引用标记（kindKey 用于候选条展示，渲染时 t() 取标签） */
interface LexiconEntry {
  name: string;
  kindKey: string;
  marker: string;
}

/** 候选命中（start/end 为 value 内偏移；屏蔽标记用等长空格替换，偏移与原文一致） */
interface CandidateHit {
  entry: LexiconEntry;
  start: number;
  end: number;
}

/** 精灵引用标记 payload：`名|形态名|形态类型`（形态类型 default/空 省略，对齐 Flutter 转换器） */
function petMarker(name: string, formName: string | null, formType: string | null): string {
  const parts = [name];
  if (formName) parts.push(formName);
  if (formType && formType !== 'default') parts.push(formType);
  return `【精灵:${parts.join('|')}】`;
}

/** 构建词库（同名词先加入者优先，顺序即优先级 pet > skill > trait > magic > type > 血脉，对齐 Flutter） */
function buildLexicon(pets: PetFamily[], skills: SkillEntry[], magics: string[]): LexiconEntry[] {
  const map = new Map<string, LexiconEntry>();
  const add = (name: string, kindKey: string, marker: string) => {
    if (!name || map.has(name)) return;
    map.set(name, { name, kindKey, marker });
  };
  for (const family of pets) {
    add(family.name, 'md_tab_pet', `【精灵:${family.name}】`);
    for (const form of family.forms) {
      const petName = form.petName || family.name;
      add(petName, 'md_tab_pet', petMarker(petName, form.formName, form.formType));
      if (form.formName && form.formName !== petName) {
        add(form.formName, 'md_tab_pet', petMarker(petName, form.formName, form.formType));
      }
      if (form.trait?.name) add(form.trait.name, 'md_tab_trait', `【特性:${form.trait.name}】`);
    }
  }
  for (const skill of skills) add(skill.name, 'md_tab_skill', `【技能:${skill.name}】`);
  for (const magic of magics) add(magic, 'md_tab_magic', `【魔法:${magic}】`);
  // 属性匹配词用「X系」全称（避免"火焰拳"被单字误伤，对齐 Flutter），标记 payload 用英文枚举名
  for (const el of allElementTypes) add(`${typeColorMap[el].label}系`, 'md_tab_type', `【属性:${el}】`);
  add('首领', 'md_tab_bloodline', '【血脉:leader】');
  return [...map.values()];
}

/** 最长匹配检测候选引用（屏蔽 `【...】` 已引用标记内部；同名取首个命中、最多 8 条） */
function detectCandidates(text: string, lexicon: Map<string, LexiconEntry>, maxLen: number): CandidateHit[] {
  if (!text || lexicon.size === 0) return [];
  const masked = text.replace(/【[^:]+?:.+?】/g, (m) => ' '.repeat(m.length));
  const hits: CandidateHit[] = [];
  const seen = new Set<string>();
  let i = 0;
  while (i < masked.length) {
    let matched: LexiconEntry | null = null;
    const window = Math.min(maxLen, masked.length - i);
    for (let len = window; len >= 1; len--) {
      const entry = lexicon.get(masked.slice(i, i + len));
      if (entry) {
        matched = entry;
        break;
      }
    }
    if (matched) {
      if (!seen.has(matched.name) && hits.length < 8) {
        seen.add(matched.name);
        hits.push({ entry: matched, start: i, end: i + matched.name.length });
      }
      i += matched.name.length;
    } else {
      i++;
    }
  }
  return hits;
}

/** 形态展示名（对齐 Flutter _formDisplayName：首领/变体/普通） */
function formDisplayLabel(family: PetFamily, form: PetFormEntry, t: TFunction): string {
  const base = form.petName || family.name;
  const isLeader = form.formType === 'leader' || form.formType === 'variant_leader';
  if (isLeader) return form.formName ? t('md_form_leader_named', { name: base, form: form.formName }) : t('md_form_leader', { name: base });
  return form.formName ? t('md_form_named', { name: base, form: form.formName }) : base;
}

export default function MarkdownEditor({ value, onChange, placeholder, minHeight = 320, labels }: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);

  // ── S4 状态：资源面板 + 词库防抖候选 ──
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickKind, setPickKind] = useState<PickKind>('pet');
  const [searchKw, setSearchKw] = useState('');
  const [expandedPet, setExpandedPet] = useState<string | null>(null);
  const [linkDraft, setLinkDraft] = useState<{ text: string; url: string } | null>(null);
  const [pets, setPets] = useState<PetFamily[] | null>(null);
  const [skills, setSkills] = useState<SkillEntry[] | null>(null);
  const [magics, setMagics] = useState<string[] | null>(null);
  const [lexicon, setLexicon] = useState<LexiconEntry[] | null>(null);
  const [candidates, setCandidates] = useState<CandidateHit[]>([]);
  const debounceRef = useRef<number | null>(null);

  const previewHtml = mode === 'preview' ? deltaToHtml(mdToDelta(value)) : '';

  // 预览态水合游戏资源引用（2026-11-20：对齐详情页——占位节点升级「图标 + 名称」）。
  // interactive=false：只呈现素材形态、不挂点击跳转（编辑中误触引用会跳离页面丢编辑态）。
  useEffect(() => {
    if (mode !== 'preview') return;
    const root = previewRef.current;
    if (!root || !previewHtml) return;
    const hydrate = () => hydrateRichContent(root, navigate, false);
    hydrate();
    const observer = new MutationObserver(() => hydrate());
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [mode, previewHtml, navigate]);

  // 词库数据一次性加载（目录层有内存缓存，失败降级为空词库——属性/血脉仍可用）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let petList: PetFamily[] = [];
      let skillList: SkillEntry[] = [];
      let magicNames: string[] = [];
      try {
        [petList, skillList] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
      } catch {
        // 目录缺失时词库仅含属性/血脉
      }
      try {
        const res = await seedDataSource.loadResonanceMagics();
        magicNames = (res.resonance_magics ?? []).map((m) => m.name);
      } catch {
        // 共鸣魔法缺失时跳过该类
      }
      if (cancelled) return;
      setPets(petList);
      setSkills(skillList);
      setMagics(magicNames);
      setLexicon(buildLexicon(petList, skillList, magicNames));
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const lexiconIndex = useMemo(() => {
    const map = new Map<string, LexiconEntry>();
    let maxLen = 0;
    for (const entry of lexicon ?? []) {
      map.set(entry.name, entry);
      if (entry.name.length > maxLen) maxLen = entry.name.length;
    }
    return { map, maxLen };
  }, [lexicon]);

  // 正文变化 300ms 防抖刷新候选（对齐 Flutter _onTextChanged）
  useEffect(() => {
    if (lexicon == null) return;
    if (debounceRef.current != null) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      setCandidates(detectCandidates(value, lexiconIndex.map, lexiconIndex.maxLen));
    }, 300);
    return () => {
      if (debounceRef.current != null) window.clearTimeout(debounceRef.current);
    };
  }, [value, lexicon, lexiconIndex]);

  /** 在选区包裹语法（无选区则插入示例文本）。 */
  const wrap = (before: string, after: string, sample: string) => {
    const ta = taRef.current;
    if (!ta) return;
    const { selectionStart: s, selectionEnd: e } = ta;
    const selected = ta.value.slice(s, e) || sample;
    const next = ta.value.slice(0, s) + before + selected + after + ta.value.slice(e);
    onChange(next);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(s + before.length, s + before.length + selected.length);
    });
  };

  /** 在光标所在行首插入前缀（标题/列表/引用；已有前缀则幂等跳过）。 */
  const insertLinePrefix = (prefix: string) => {
    const ta = taRef.current;
    if (!ta) return;
    const s = ta.selectionStart;
    const lineStart = ta.value.lastIndexOf('\n', s - 1) + 1;
    if (ta.value.startsWith(prefix, lineStart)) {
      ta.focus();
      return;
    }
    const next = ta.value.slice(0, lineStart) + prefix + ta.value.slice(lineStart);
    onChange(next);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(s + prefix.length, s + prefix.length);
    });
  };

  /** 插入资源引用标记：选中文本作为外显文字（`【类型:payload:选中文本】`，对齐 Flutter v1.6）。 */
  const insertEmbed = (marker: string) => {
    const ta = taRef.current;
    const s = ta?.selectionStart ?? value.length;
    const e = ta?.selectionEnd ?? value.length;
    const selected = ta && s !== e ? ta.value.slice(s, e) : '';
    const full = selected ? `${marker.slice(0, -1)}:${selected}】` : marker;
    onChange(value.slice(0, s) + full + value.slice(e));
    requestAnimationFrame(() => {
      ta?.focus();
      ta?.setSelectionRange(s + full.length, s + full.length);
    });
  };

  /** 候选条点击：该处命中文本替换为引用标记（防陈旧区间：内容已变则跳过，等防抖刷新）。 */
  const confirmCandidate = (hit: CandidateHit) => {
    if (value.slice(hit.start, hit.end) !== hit.entry.name) return;
    onChange(value.slice(0, hit.start) + hit.entry.marker + value.slice(hit.end));
  };

  /** 链接确认：`[文字](url)` 替换选区/插入光标处（地址必填，对齐 Flutter _showLinkDialog）。 */
  const confirmLink = () => {
    const ta = taRef.current;
    if (!ta || !linkDraft) return;
    const url = linkDraft.url.trim();
    if (!url) return;
    const { selectionStart: s, selectionEnd: e } = ta;
    const text = linkDraft.text.trim() || ta.value.slice(s, e) || t('md_link_default_text');
    const insert = `[${text}](${url})`;
    onChange(ta.value.slice(0, s) + insert + ta.value.slice(e));
    setLinkDraft(null);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(s + insert.length, s + insert.length);
    });
  };

  const selectKind = (kind: PickKind) => {
    setPickKind(kind);
    setSearchKw('');
    setExpandedPet(null);
  };

  // ── 面板各类 Tab 内容 ──
  // 嵌入选择器搜索统一走搜索核心（ADR-121），本地 kw 预处理已删除（字段原文本直传）

  const expandedFamily = expandedPet ? (pets ?? []).find((f) => f.name === expandedPet) ?? null : null;

  const renderPickerBody = () => {
    if (pickKind === 'pet') {
      if (expandedFamily) {
        return (
          <div>
            <button type="button" onClick={() => setExpandedPet(null)} style={{ ...listItemBtn, color: colors.primary, fontSize: 12 }}>
              {t('md_back_to_pets')}
            </button>
            {expandedFamily.forms.map((form) => (
              <button
                type="button"
                key={`${form.formId}`}
                data-testid="md_embed_form_item"
                onClick={() => insertEmbed(petMarker(form.petName || expandedFamily.name, form.formName, form.formType))}
                style={listItemBtn}
              >
                {formDisplayLabel(expandedFamily, form, t)}
              </button>
            ))}
          </div>
        );
      }
      // 统一搜索核心（ADR-121）：字段=家族名，口径与全应用一致（空查询返回原列表）
      const petList = filterItems(pets ?? [], searchKw, (f) => [f.name]);
      return (
        <div>
          <input
            data-testid="md_embed_search"
            type="text"
            value={searchKw}
            onChange={(e) => setSearchKw(e.target.value)}
            placeholder={t('md_search_pets')}
            style={searchInputStyle}
          />
          {pets == null ? (
            <div style={emptyHint}>{t('loading')}</div>
          ) : (
            petList.map((family) => (
              <button
                type="button"
                key={family.name}
                data-testid="md_embed_item"
                onClick={() => {
                  if (family.forms.length > 1) {
                    setExpandedPet(family.name);
                  } else {
                    insertEmbed(`【精灵:${family.name}】`);
                  }
                }}
                style={{ ...listItemBtn, display: 'flex', justifyContent: 'space-between' }}
              >
                <span>{family.name}</span>
                {family.forms.length > 1 && <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('md_form_count', { count: family.forms.length })}</span>}
              </button>
            ))
          )}
        </div>
      );
    }
    if (pickKind === 'skill') {
      // 统一搜索核心（ADR-121）：字段=技能名，口径与全应用一致（空查询返回原列表）
      const skillList = filterItems(skills ?? [], searchKw, (s) => [s.name]);
      return (
        <div>
          <input
            data-testid="md_embed_search"
            type="text"
            value={searchKw}
            onChange={(e) => setSearchKw(e.target.value)}
            placeholder={t('md_search_skills')}
            style={searchInputStyle}
          />
          {skills == null ? (
            <div style={emptyHint}>{t('loading')}</div>
          ) : (
            skillList.map((skill) => (
              <button type="button" key={skill.name} data-testid="md_embed_item" onClick={() => insertEmbed(`【技能:${skill.name}】`)} style={listItemBtn}>
                {skill.name}
              </button>
            ))
          )}
        </div>
      );
    }
    if (pickKind === 'type') {
      return (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, paddingTop: 8 }}>
          {allElementTypes.map((el) => (
            <button
              type="button"
              key={el}
              data-testid="md_embed_item"
              onClick={() => insertEmbed(`【属性:${el}】`)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                padding: '8px 0',
                borderRadius: borderRadius.md,
                border: 'none',
                background: typeColorMap[el].color,
                color: typeColorMap[el].textColor,
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {/* 属性图标 + 中文名（ui.md §3.3：禁止纯文字属性展示） */}
              <TypeIcon type={el} size={16} />
              {typeColorMap[el].label}
            </button>
          ))}
        </div>
      );
    }
    if (pickKind === 'bloodline') {
      return (
        <div>
          <button type="button" data-testid="md_embed_item" onClick={() => insertEmbed('【血脉:leader】')} style={listItemBtn}>
            {t('md_bloodline_leader')}
          </button>
          {allElementTypes.map((el) => (
            <button
              type="button"
              key={el}
              data-testid="md_embed_item"
              onClick={() => insertEmbed(`【血脉:type|${el}】`)}
              style={{ ...listItemBtn, display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              {/* 属性图标 + 中文名（ui.md §3.3：禁止纯文字属性展示） */}
              <TypeIcon type={el} size={16} />
              {t('md_bloodline_type', { label: typeColorMap[el].label })}
            </button>
          ))}
        </div>
      );
    }
    if (pickKind === 'magic') {
      return magics == null ? (
        <div style={emptyHint}>{t('loading')}</div>
      ) : magics.length === 0 ? (
        <div style={emptyHint}>{t('md_no_magic_data')}</div>
      ) : (
        magics.map((name) => (
          <button type="button" key={name} data-testid="md_embed_item" onClick={() => insertEmbed(`【魔法:${name}】`)} style={listItemBtn}>
            {name}
          </button>
        ))
      );
    }
    // trait：从精灵形态特性收集去重（对齐 Flutter _TraitPicker）
    const traitNames = [...new Set((pets ?? []).flatMap((f) => f.forms.map((x) => x.trait?.name).filter((n): n is string => !!n)))].sort();
    return pets == null ? (
      <div style={emptyHint}>{t('loading')}</div>
    ) : traitNames.length === 0 ? (
      <div style={emptyHint}>{t('md_no_trait_data')}</div>
    ) : (
      traitNames.map((name) => (
        <button type="button" key={name} data-testid="md_embed_item" onClick={() => insertEmbed(`【特性:${name}】`)} style={listItemBtn}>
          {name}
        </button>
      ))
    );
  };

  const toolbarBtn: React.CSSProperties = {
    padding: '4px 10px',
    borderRadius: borderRadius.r6,
    border: `1px solid ${colors.border}`,
    background: colors.surface,
    color: colors.textSecondary,
    fontSize: 12,
    cursor: 'pointer',
  };
  const searchInputStyle: React.CSSProperties = {
    width: '100%',
    padding: '6px 10px',
    borderRadius: borderRadius.md,
    border: `1px solid ${colors.border}`,
    background: colors.surface,
    color: colors.text,
    fontSize: 13,
    outline: 'none',
    boxSizing: 'border-box',
    marginBottom: 4,
  };
  const listItemBtn: React.CSSProperties = {
    display: 'block',
    width: '100%',
    textAlign: 'left',
    padding: '6px 8px',
    borderRadius: borderRadius.r6,
    border: 'none',
    background: 'none',
    color: colors.text,
    fontSize: 13,
    cursor: 'pointer',
  };
  const emptyHint: React.CSSProperties = { padding: '14px 8px', textAlign: 'center', fontSize: 12, color: colors.textTertiary };

  return (
    <div>
      {/* 工具栏切换淡入（对齐参考端 AnimatedOpacity 语感，180ms） */}
      <style>{`@keyframes mdFadeIn{from{opacity:0}to{opacity:1}}`}</style>
      {/* 工具栏：模式切换 + 语法插入 + S4 资源面板入口 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 4 }}>
          <button data-testid="md_mode_edit" onClick={() => setMode('edit')} style={{ ...toolbarBtn, background: mode === 'edit' ? colors.primarySoft : colors.surface, color: mode === 'edit' ? colors.primary : colors.textSecondary, fontWeight: mode === 'edit' ? 600 : 400 }}>
            {labels?.edit ?? t('md_edit')}
          </button>
          <button data-testid="md_mode_preview" onClick={() => setMode('preview')} style={{ ...toolbarBtn, background: mode === 'preview' ? colors.primarySoft : colors.surface, color: mode === 'preview' ? colors.primary : colors.textSecondary, fontWeight: mode === 'preview' ? 600 : 400 }}>
            {labels?.preview ?? t('md_preview')}
          </button>
        </div>
        {mode === 'edit' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', animation: 'mdFadeIn 180ms ease' }}>
            <span style={{ width: 1, height: 18, background: colors.border }} />
            <button type="button" title={t('md_tip_heading')} onClick={() => insertLinePrefix('# ')} style={toolbarBtn}>
              H
            </button>
            <button type="button" title={t('md_tip_bold')} onClick={() => wrap('**', '**', t('md_sample_bold'))} style={toolbarBtn}>
              B
            </button>
            <button type="button" title={t('md_tip_italic')} onClick={() => wrap('*', '*', t('md_sample_italic'))} style={toolbarBtn}>
              I
            </button>
            <button type="button" title={t('md_tip_code')} onClick={() => wrap('`', '`', t('md_sample_code'))} style={toolbarBtn}>
              &lt;/&gt;
            </button>
            {/* S5 补齐：删除线 / 列表 / 引用 / 链接（对齐 Flutter 工具栏能力集） */}
            <button type="button" title={t('md_tip_strike')} onClick={() => wrap('~~', '~~', t('md_sample_strike'))} style={toolbarBtn}>
              S
            </button>
            <button type="button" title={t('md_tip_list')} onClick={() => insertLinePrefix('- ')} style={toolbarBtn}>
              ≡
            </button>
            <button type="button" title={t('md_tip_quote')} onClick={() => insertLinePrefix('> ')} style={toolbarBtn}>
              ❝
            </button>
            <button type="button" title={t('md_tip_link')} data-testid="md_toolbar_link" onClick={() => setLinkDraft({ text: '', url: 'https://' })} style={toolbarBtn}>
              {t('md_link')}
            </button>
            <span style={{ width: 1, height: 18, background: colors.border }} />
            <button
              type="button"
              title={t('md_tip_resource')}
              data-testid="md_toolbar_embed"
              onClick={() => setPickerOpen(!pickerOpen)}
              style={{ ...toolbarBtn, background: pickerOpen ? colors.primarySoft : colors.surface, color: pickerOpen ? colors.primary : colors.textSecondary, fontWeight: pickerOpen ? 600 : 400 }}
            >
              {t('md_resource')}
            </button>
          </div>
        )}
      </div>

      {/* S5 插入链接小面板（显示文字 + 地址；选中文本默认作为显示文字） */}
      {mode === 'edit' && linkDraft && (
        <div
          style={{
            padding: 10,
            marginBottom: 6,
            borderRadius: borderRadius.r10,
            border: `1px solid ${colors.border}`,
            background: colors.surfaceSecondary ?? colors.surface,
          }}
        >
          <div style={{ ...typography.caption, fontWeight: 600, color: colors.text, marginBottom: 6 }}>{t('md_insert_link_title')}</div>
          <input
            data-testid="md_link_text"
            type="text"
            value={linkDraft.text}
            onChange={(e) => setLinkDraft({ ...linkDraft, text: e.target.value })}
            placeholder={t('md_link_text_placeholder')}
            style={searchInputStyle}
          />
          <input
            data-testid="md_link_url"
            type="text"
            value={linkDraft.url}
            onChange={(e) => setLinkDraft({ ...linkDraft, url: e.target.value })}
            placeholder={t('md_link_url_placeholder')}
            style={searchInputStyle}
          />
          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
            <button type="button" onClick={() => setLinkDraft(null)} style={toolbarBtn}>
              {t('cancel')}
            </button>
            <button
              type="button"
              data-testid="md_link_insert"
              onClick={confirmLink}
              disabled={!linkDraft.url.trim()}
              style={{ ...toolbarBtn, background: colors.primary, borderColor: colors.primary, color: colors.onPrimary, opacity: linkDraft.url.trim() ? 1 : 0.5, cursor: linkDraft.url.trim() ? 'pointer' : 'not-allowed' }}
            >
              {t('md_insert')}
            </button>
          </div>
        </div>
      )}

      {/* S4 资源插入面板：6 类 Tab + 搜索选择（对齐 Flutter ResourcePickerSheet） */}
      {mode === 'edit' && pickerOpen && (
        <div
          data-testid="md_embed_panel"
          style={{
            marginBottom: 6,
            padding: 8,
            borderRadius: borderRadius.r10,
            border: `1px solid ${colors.border}`,
            background: colors.surfaceSecondary ?? colors.surface,
          }}
        >
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 6 }}>
            {EMBED_KIND_TABS.map((tab) => (
              <button
                type="button"
                key={tab.kind}
                data-testid={`md_embed_tab_${tab.kind}`}
                onClick={() => selectKind(tab.kind)}
                style={{
                  ...toolbarBtn,
                  padding: '3px 12px',
                  borderRadius: borderRadius.round,
                  background: pickKind === tab.kind ? colors.primarySoft : colors.surface,
                  color: pickKind === tab.kind ? colors.primary : colors.textSecondary,
                  fontWeight: pickKind === tab.kind ? 600 : 400,
                  borderColor: pickKind === tab.kind ? colors.primary : colors.border,
                }}
              >
                {t(tab.labelKey)}
              </button>
            ))}
          </div>
          <div style={{ maxHeight: 240, overflowY: 'auto' }}>{renderPickerBody()}</div>
        </div>
      )}

      {mode === 'edit' ? (
        <textarea
          ref={taRef}
          data-testid="md_editor_textarea"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          rows={16}
          style={{
            width: '100%',
            minHeight,
            padding: '10px 14px',
            borderRadius: borderRadius.lg,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            fontSize: 14,
            fontFamily: typography.fontFamily,
            color: colors.text,
            outline: 'none',
            boxSizing: 'border-box',
            resize: 'vertical',
            lineHeight: 1.7,
          }}
        />
      ) : (
        <div
          ref={previewRef}
          data-testid="md_editor_preview"
          className="article-content"
          style={{
            minHeight,
            padding: '10px 14px',
            borderRadius: borderRadius.lg,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            fontSize: 15,
            lineHeight: 1.9,
            color: colors.text,
            wordBreak: 'break-word',
            overflowX: 'auto',
          }}
          // 预览为受控渲染（deltaToHtml 已做 XSS 转义 + URL 白名单）
          // eslint-disable-next-line react/no-danger
          dangerouslySetInnerHTML={{ __html: previewHtml || `<p style="color:var(--loy-text-3)">${t('md_preview_empty')}</p>` }}
        />
      )}

      {/* S4 候选条：300ms 防抖检测到的可引用资源，点击替换为引用标记（Flutter 行内下划线的 Web 等价降级） */}
      {mode === 'edit' && candidates.length > 0 && (
        <div
          data-testid="md_candidate_bar"
          style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 6, fontSize: 12, color: colors.textTertiary }}
        >
          <span>{t('md_candidates_prefix')}</span>
          {candidates.map((hit) => (
            <button
              type="button"
              key={`${hit.entry.name}@${hit.start}`}
              data-testid="md_candidate_item"
              title={t('md_candidate_set_ref', { kind: t(hit.entry.kindKey) })}
              onClick={() => confirmCandidate(hit)}
              style={{
                padding: '2px 10px',
                borderRadius: borderRadius.round,
                border: `1px dashed ${colors.primary}`,
                background: colors.primarySoft,
                color: colors.primary,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              {hit.entry.name}
              <span style={{ marginLeft: 4, opacity: 0.7 }}>{t(hit.entry.kindKey)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
