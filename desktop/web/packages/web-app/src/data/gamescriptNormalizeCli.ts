/**
 * ADR-604 D5：名字归一层的**批量命令行入口**（供 Python 管线子进程调用）。
 *
 * # 为什么存在
 * 群聊语料里的精灵 / 技能俗称要归一到正式名。归一层本体是 TS 纯函数
 * （`gamescriptNormalize.ts::normalizePetName` / `gamescriptSkillMatch.ts::resolveSkillHint`），
 * POC 铁律「按拼音不按字形」「多命中拒猜」都在里面。Python 侧若另写一套拼音 / 相似度
 * 逻辑，两处口径必然分叉（ADR-129 批之前「别名校验两处分叉」的同型事故，L1-016）。
 * 故不写 Python 版：由本入口把 TS 单实现暴露成「stdin JSON 行 → stdout JSON 行」。
 *
 * # 用法（裸 Node + 既有测试解析钩子，零构建）
 *   node --import ./tests/ts-resolve-hook.mjs src/data/gamescriptNormalizeCli.ts
 * 输入每行：`{ "id": "x", "kind": "pet" | "skill", "text": "俗称", "teamNames"?: string[] }`
 * 输出每行：`{ "id", "input", "resolved", "tier", "candidates" }`（与逐条调用完全一致）
 * 非输入行（空白 / 坏 JSON）跳过并在 stderr 留痕，不中断批处理。
 *
 * # 口径
 * - **只标注不改写**：产出的是「原词 → 正式名 + 命中层」；原文保留在调用方。
 * - 未命中 = `resolved: null, tier: "unresolved"`，带候选交人工——**不猜**（L1-019）。
 * - 上下文（图鉴全量名 / 技能目录 / 别名表）在本进程内加载一次；别名表可选从文件注入
 *   （`LOY_PET_ALIAS_FILE`：JSON `{ "alias": "正式名" }`），未注入时为空表——群聊俗称候选
 *   回流别名体系是 ADR-604 D6 的事，本入口只消费。
 *
 * ✅ 符合 L1-016（归一层单实现）、L1-019（未命中显式 unresolved）、L2-004（核心纯函数可单测）
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  normalizePetName,
  type NameResolution,
  type NormalizeCtx,
} from './gamescriptNormalize';
import {
  buildSkillNameIndex,
  resolveSkillHint,
  type SkillRefEntry,
} from './gamescriptSkillMatch';

/** 一行输入请求。 */
export interface NormalizeRequest {
  /** 调用方标识，原样回传（用于结果对齐）。 */
  id: string;
  /** `pet` = 精灵名归一；`skill` = 动作短语 → 技能。 */
  kind: 'pet' | 'skill';
  /** 原词（俗称 / 动作短语）。 */
  text: string;
  /** 可选：上下文锚定名（队内锚定层用；群聊场景可传该群近期提到的正式名）。 */
  teamNames?: readonly string[];
}

/** 一行输出。 */
export interface NormalizeResponse {
  id: string;
  input: string;
  /** 正式名；null = 未命中（走待指认，不猜）。 */
  resolved: string | null;
  tier: string;
  candidates?: string[];
  /** 仅 skill：命中的协议 id（精灵名归一无此字段）。 */
  ref?: number;
}

/** 归一上下文：图鉴全量名 + 技能索引 + 别名表（进程内加载一次）。 */
export interface CliContext {
  catalogNames: string[];
  skillIndex: ReturnType<typeof buildSkillNameIndex>;
  aliasMap: Map<string, string>;
}

/** 把一份请求归一成一份结果（纯函数；上下文由调用方提供）。 */
export function resolveOne(req: NormalizeRequest, ctx: CliContext): NormalizeResponse {
  if (req.kind === 'skill') {
    const hit = resolveSkillHint(req.text, ctx.skillIndex);
    return hit
      ? { id: req.id, input: req.text, resolved: hit.name, tier: 'exact', ref: hit.ref }
      : { id: req.id, input: req.text, resolved: null, tier: 'unresolved' };
  }
  const nctx: NormalizeCtx = {
    catalogNames: ctx.catalogNames,
    teamNames: req.teamNames,
    aliasMap: ctx.aliasMap,
  };
  const r: NameResolution = normalizePetName(req.text, nctx);
  const out: NormalizeResponse = { id: req.id, input: r.input, resolved: r.resolved, tier: r.tier };
  if (r.candidates && r.candidates.length > 0) out.candidates = r.candidates;
  return out;
}

/** 解析一行输入；空白行返回 null（跳过），坏 JSON 抛错（调用方决定留痕方式）。 */
export function parseRequestLine(line: string): NormalizeRequest | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const v = JSON.parse(trimmed) as unknown;
  if (typeof v !== 'object' || v === null) throw new Error('request must be an object');
  const o = v as Record<string, unknown>;
  if (typeof o.id !== 'string') throw new Error('request.id must be a string');
  if (o.kind !== 'pet' && o.kind !== 'skill') throw new Error('request.kind must be pet|skill');
  if (typeof o.text !== 'string') throw new Error('request.text must be a string');
  const teamNames = Array.isArray(o.teamNames)
    ? o.teamNames.filter((x): x is string => typeof x === 'string')
    : undefined;
  return { id: o.id, kind: o.kind, text: o.text, teamNames };
}

/** `pets.json` → 图鉴全量名（正式名 + 形态名；与运行时 loadPetCatalog / 归一测试同口径）。 */
export function catalogNamesFromPets(petsJson: unknown): string[] {
  const d = petsJson as { pets: Array<{ forms: Array<{ pet_name?: string; form_name?: string }> }> };
  const out = new Set<string>();
  for (const p of d.pets ?? []) {
    for (const f of p.forms ?? []) {
      const nm = f.pet_name ?? '';
      if (nm) out.add(nm);
      if (nm && f.form_name) out.add(`${nm}·${f.form_name}`);
    }
  }
  return [...out];
}

/**
 * `skills.json` → 技能索引条目。
 *
 * 刻意只填 `{ref, name}`、**不并入通用技能「聚能」**：本文件要走公开仓，而公开仓的
 * `gamescriptSkillMatch.ts` 尚无 `GAMESCRIPT_COMMON_SKILLS` 与 category/description/counterType
 * 字段（私有版 ADR-475/476 批次的增量，未回灌）。只依赖公开版已有的导出，PR 才能独立落地。
 * 「聚能」是通用技能、群聊配招讨论几乎不单独提，损失可忽略；待回灌后补一行 import 即恢复。
 */
export function skillEntriesFromSkills(skillsJson: unknown): SkillRefEntry[] {
  const d = skillsJson as {
    skills: Array<{ id?: number; game_skill_id?: number; name?: string }>;
  };
  const entries: SkillRefEntry[] = [];
  for (const s of d.skills ?? []) {
    const ref = s.game_skill_id ?? s.id;
    if (!Number.isFinite(ref) || !s.name) continue;
    entries.push({ ref: ref as number, name: s.name });
  }
  return entries;
}

/** 读别名表文件：`{ "俗称": "正式名" }`。文件缺失 / 坏 JSON = 空表（别名只是增益，不中断主流程）。 */
export function loadAliasMap(filePath: string | undefined): Map<string, string> {
  if (!filePath) return new Map();
  try {
    const v = JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
    const m = new Map<string, string>();
    for (const [k, val] of Object.entries(v)) {
      if (typeof val === 'string' && k && val) m.set(k, val);
    }
    return m;
  } catch {
    return new Map();
  }
}

/** 本文件所在目录（源码树内）。 */
const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * 定位仓根：从本文件所在目录逐级向上，找到第一层含 `assets/seed_data/pets.json` 的祖先。
 * 只做「向上查找固定标志文件」，不接受外部路径输入；找不到返回 null（调用方显式报错）。
 */
export function findRepoRoot(start: string = HERE): string | null {
  let cur = start;
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(join(cur, 'assets', 'seed_data', 'pets.json'))) return cur;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

/** 加载上下文：图鉴 + 技能目录（`assets/seed_data/`）+ 可选别名表（`LOY_PET_ALIAS_FILE`）。 */
export function loadContext(repoRoot?: string): CliContext {
  const root = repoRoot ?? findRepoRoot();
  if (!root) throw new Error('cannot locate repo root (assets/seed_data/pets.json)');
  const seedDir = join(root, 'assets', 'seed_data');
  const pets = JSON.parse(readFileSync(join(seedDir, 'pets.json'), 'utf-8'));
  const skills = JSON.parse(readFileSync(join(seedDir, 'skills.json'), 'utf-8'));
  return {
    catalogNames: catalogNamesFromPets(pets),
    skillIndex: buildSkillNameIndex(skillEntriesFromSkills(skills)),
    aliasMap: loadAliasMap(resolveAliasFilePath()),
  };
}

/** 别名表文件路径：仅接受绝对路径（环境变量 `LOY_PET_ALIAS_FILE`），相对路径拒绝（防工作目录漂移误读）。 */
function resolveAliasFilePath(): string | undefined {
  const p = process.env.LOY_PET_ALIAS_FILE;
  if (!p) return undefined;
  if (!isAbsolute(p)) {
    process.stderr.write('[normalize-cli] LOY_PET_ALIAS_FILE must be an absolute path; ignored\n');
    return undefined;
  }
  return existsSync(p) ? p : undefined;
}

/** 主循环：stdin 逐行 → stdout 逐行。返回处理行数（供测试 / 日志）。 */
export async function runCli(
  stdin: NodeJS.ReadableStream,
  stdout: NodeJS.WritableStream,
  ctx: CliContext,
): Promise<number> {
  const input = stdin as AsyncIterable<Buffer | string>;
  let n = 0;
  let pending = '';
  for await (const chunk of input) {
    // 行可能跨 chunk 断开：按换行切分，最后一段留到下一 chunk 拼接。
    const parts = (pending + chunk.toString()).split('\n');
    pending = parts.pop() ?? '';
    for (const raw of parts) {
      let req: NormalizeRequest | null;
      try {
        req = parseRequestLine(raw);
      } catch (e) {
        process.stderr.write(`[normalize-cli] skip bad line: ${(e as Error).message}\n`);
        continue;
      }
      if (!req) continue;
      stdout.write(`${JSON.stringify(resolveOne(req, ctx))}\n`);
      n += 1;
    }
  }
  // 流结束时残留的末行（无结尾换行）也要处理。
  if (pending.trim()) {
    try {
      const req = parseRequestLine(pending);
      if (req) {
        stdout.write(`${JSON.stringify(resolveOne(req, ctx))}\n`);
        n += 1;
      }
    } catch (e) {
      process.stderr.write(`[normalize-cli] skip bad line: ${(e as Error).message}\n`);
    }
  }
  return n;
}

// 直接执行（非被 import）时跑主循环。判断方式：入口模块 URL 等于本文件 URL。
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.stdin, process.stdout, loadContext())
    .then((n) => {
      process.stderr.write(`[normalize-cli] done rows=${n}\n`);
    })
    .catch((e) => {
      process.stderr.write(`[normalize-cli] fatal: ${(e as Error).message}\n`);
      process.exitCode = 1;
    });
}
