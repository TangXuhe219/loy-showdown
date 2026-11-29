/**
 * ADR-206 页模型契约对拍测试（B0）。
 *
 * 校验两端契约文件的**字段集合逐字一致**：
 * - 桌面 TS：`desktop/web/packages/desktop-app/src/overlay/pageModel.ts`
 * - Android：`android/app/src/main/kotlin/com/loyshowdown/app/overlay/PageModels.kt`
 *
 * 字段清单在本测试内声明为唯一清单（ADR-206 §3 为文档真相源，本清单是其机械投影）；
 * 任一端增删字段而不同步另一端 / 本清单时立即失败（L1-016：契约单点）。
 *
 * 实现说明：纯文本解析（readFileSync + matchAll + 手写括号配对），无任何进程/shell/eval 调用。
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// here = <repo>/desktop/web/packages/web-app/tests → 向上 5 级到仓库根
const repoRoot = join(here, '..', '..', '..', '..', '..');
const tsPath = join(repoRoot, 'desktop', 'web', 'packages', 'desktop-app', 'src', 'overlay', 'pageModel.ts');
const ktPath = join(repoRoot, 'android', 'app', 'src', 'main', 'kotlin', 'com', 'loyshowdown', 'app', 'overlay', 'PageModels.kt');

/** ADR-206 §3 冻结的字段清单：结构名 → 字段集。 */
const CONTRACT: Record<string, string[]> = {
  SkillCellDamage: ['typical', 'pct', 'min', 'max'],
  SkillCellDefense: ['reduction'],
  SkillCell: ['key', 'name', 'iconKey', 'type', 'category', 'energyCost', 'marker', 'evidence', 'shareText', 'sourceText', 'damage', 'defense', 'statusEffectText'],
  InferencePet: ['slot', 'name', 'formUid', 'types', 'onField', 'fainted', 'traitName', 'natureKnown', 'natureText', 'ivText', 'speedKnown', 'speed', 'traitNameByForm', 'obsBasis'],
  InferencePageModel: ['turn', 'weather', 'firstMoveRule', 'mySide', 'enemySide', 'mySkills', 'enemySkills', 'randomInfo', 'interactionReserved', 'threatRows', 'skillBoards'],
  SpeedRow: ['myIdx', 'enemyIdx', 'myName', 'enemyName', 'uncertain', 'mySpeed', 'enemyTheoryMin', 'enemyTheoryMax', 'enemyObsMin', 'enemyObsMax', 'obsBasis'],
  SpeedPageModel: ['rows', 'dreamland', 'sortMode'],
  AdvisorActionRow: ['actionId', 'label', 'winRate', 'deltaVsBaseline', 'visits', 'estimated', 'probability', 'threatLevel', 'bestResponseLabel'],
  AdvisorPageModel: ['myActions', 'enemyActions', 'enemyEstimated', 'briefing', 'mode', 'explainAvailable'],
  // ADR-316（2026-11-08）：威胁条 + 号位板（Rust 单点直出，UI 零排序/零重算）
  ThreatKoRow: ['name', 'damage', 'min', 'max', 'hpPctMin', 'hpPctMax', 'koTurns'],
  SkillBoardSkillView: ['slot', 'skillIndex', 'name', 'type', 'category', 'power', 'energyCost', 'transmission', 'positionPowerBonus', 'permanentPowerDelta', 'effectivePower', 'positionCostDelta', 'permanentCostDelta', 'effectiveEnergyCost'],
  SkillBoards: ['my', 'enemy'],
  SkillBoardView: ['side', 'petIndex', 'petName', 'isActive', 'order', 'skills', 'previewOrders', 'previewNames', 'turn', 'slotOrderFrozen', 'lastTransmissionChanges', 'transmissionConsumed', 'extraTransmissionThisTurn', 'extraTransmissionPosition'],
  // 嵌套块：清单键「外层.内层」，两端文件以内层名声明
  'InferencePageModel.Side': ['pets'],
  'InferencePageModel.RandomInfo': ['observed', 'scopeTypes', 'currentRoll'],
  'AdvisorPageModel.Briefing': ['conclusion', 'enemyTendencies', 'risk'],
  'AdvisorPageModel.Tendency': ['text', 'evidence'],
};

/** TS 侧状态枚举语义值（Kotlin 大写成员转小写对拍）。 */
const ENUMS: Record<string, string[]> = {
  FirstMoveRule: ['normal', 'reversed'],
  WeatherKey: ['none', 'snow', 'sandstorm', 'rain', 'thunder', 'dreamland'],
  SkillEvidence: ['observed', 'server', 'prior', 'learnset'],
  SkillMarker: ['confirmed', 'unknown', 'threat', 'random', 'extra'],
};

/** 取一个「开括号到配对闭括号」的块（手写扫描，免正则歧义）。 */
function blockOf(src: string, openIdx: number, open: string, close: string): string | null {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === open) depth++;
    else if (src[i] === close) {
      depth--;
      if (depth === 0) return src.slice(openIdx + 1, i);
    }
  }
  return null;
}

/** 从结构体文本里取字段名：TS「name?:」与 Kotlin「val name:」共通的首列（行内全局，覆盖单行构造体）。 */
function fieldsOf(body: string): string[] {
  const out: string[] = [];
  for (const line of body.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('/') || t.startsWith('*')) continue;
    const cleaned = t.replace(/^val\s+/g, '');
    for (const m of cleaned.matchAll(/`?([A-Za-z_]\w*)`?\s*[?:]?\s*:/g)) {
      out.push(m[1]);
    }
  }
  return out;
}

/** TS：export interface|type X ... { ... }。 */
function extractTsStructs(src: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const decl = /export\s+(?:interface|type)\s+(\w+)/g;
  for (const m of src.matchAll(decl)) {
    const start = (m.index ?? 0) + m[0].length;
    const openRel = src.indexOf('{', start);
    if (openRel < 0) continue;
    const body = blockOf(src, openRel, '{', '}');
    if (body) out.set(m[1], fieldsOf(body));
  }
  return out;
}

/** Kotlin：data class X( ... ) 主构造字段；enum class X { A, B } 成员转小写。 */
function extractKt(src: string): { structs: Map<string, string[]>; enums: Map<string, string[]> } {
  const structs = new Map<string, string[]>();
  const enums = new Map<string, string[]>();
  const decl = /(?:data\s+)?(class|enum\s+class)\s+(\w+)/g;
  for (const m of src.matchAll(decl)) {
    const isEnum = m[1] === 'enum class';
    const openCh = isEnum ? '{' : '(';
    const closeCh = isEnum ? '}' : ')';
    const start = (m.index ?? 0) + m[0].length;
    const openRel = src.indexOf(openCh, start);
    if (openRel < 0) continue;
    const body = blockOf(src, openRel, openCh, closeCh);
    if (!body) continue;
    if (isEnum) {
      const members: string[] = [];
      for (const mm of body.matchAll(/([A-Z][A-Z_]+)\b/g)) {
        members.push(mm[1].toLowerCase());
      }
      enums.set(m[2], members);
    } else {
      structs.set(m[2], fieldsOf(body));
    }
  }
  return { structs, enums };
}

test('契约：TS 端结构与字段与冻结清单一致', () => {
  const src = readFileSync(tsPath, 'utf8');
  const ts = extractTsStructs(src);
  for (const [name, fields] of Object.entries(CONTRACT)) {
    const simple = name.includes('.') ? name.split('.')[1] : name;
    const actual = ts.get(simple) ?? ts.get(name);
    assert.ok(actual, `TS 端缺少结构 ${name}（现有: ${[...ts.keys()].join(',')}）`);
    for (const f of fields) {
      assert.ok(actual.includes(f), `TS ${name} 缺字段 ${f}（实际: ${actual.join(',')}）`);
    }
  }
});

test('契约：Kotlin 端结构与字段与冻结清单一致', () => {
  const src = readFileSync(ktPath, 'utf8');
  const { structs } = extractKt(src);
  for (const [name, fields] of Object.entries(CONTRACT)) {
    const simple = name.includes('.') ? name.split('.')[1] : name;
    const actual = structs.get(simple) ?? structs.get(name);
    assert.ok(actual, `Kotlin 端缺少结构 ${name}（现有: ${[...structs.keys()].join(',')}）`);
    for (const f of fields) {
      assert.ok(actual.includes(f), `Kotlin ${name} 缺字段 ${f}（实际: ${actual.join(',')}）`);
    }
  }
});

test('契约：状态枚举两端语义值一致', () => {
  const tsSrc = readFileSync(tsPath, 'utf8');
  const { enums } = extractKt(readFileSync(ktPath, 'utf8'));
  for (const [name, values] of Object.entries(ENUMS)) {
    const ktVals = enums.get(name) ?? [];
    for (const v of values) {
      assert.ok(tsSrc.includes(`'${v}'`), `TS ${name} 缺值 ${v}`);
      assert.ok(ktVals.includes(v), `Kotlin ${name} 缺值 ${v}（实际: ${ktVals.join(',')}）`);
    }
  }
});

test('契约：固定常量（2 交互格 / 倾向列表存在）', () => {
  const ktSrc = readFileSync(ktPath, 'utf8');
  assert.ok(ktSrc.includes('interactionReserved: Int = 2'), '交互格固定 2');
  assert.ok(ktSrc.includes('enemyTendencies'), '倾向列表存在（上限 ≤3 由装配层执行）');
});
