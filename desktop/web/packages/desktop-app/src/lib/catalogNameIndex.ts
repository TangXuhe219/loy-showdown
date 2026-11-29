/**
 * 图鉴名字索引（桌面助手域公共叶子模块，2026-10-19 从 assistantLineupFlow 抽出）。
 *
 * 抽出原因：首发分析（assistantStarterAnalysis）与队名匹配、协议名单修正等消费方共用
 * 「繁→简 + 去空白」键；若继续放在 assistantLineupFlow 内，新模块静态导入会形成
 * assistantLineupFlow ↔ 新模块循环。本模块只依赖 wasm 下发的归一化 + 图鉴类型。
 *
 * ✅ 符合 L1-016（收敛不变量）、L2-011（禁止复制粘贴）
 */
import type { PetFamily, PetFormEntry } from '@web/data/petCatalog';
import { normalizeTradToSimp } from './assistantBattleMirror';

/**
 * 精灵名 → 图鉴索引键（繁→简归一化 + 去空白）。
 *
 * 美术字体渲染出的繁体字形会被 OCR 原样输出（真机实证：结算界面「無敵戰神DQ」），
 * 而图鉴持有的是简体名，严格相等会静默失配（精灵反查落空 → 引擎建队缺员 / 分析缺项）。
 * 归一化实现取自 Rust 单一真相源经 WASM 下发（L1-018）；WASM 未就绪时原样返回
 * （退化为严格匹配，与改动前同语义，不引入新失败面）。
 *
 * **索引键与查询入参必须同时经本函数处理**，否则两侧口径不一致反而引入失配。
 */
export function catalogNameKey(name: string): string {
  return normalizeTradToSimp(name).trim();
}

/** 精灵名 → (家族, 形态) 索引：主形态用家族名，异形态用「名（形态名）」
 * （与 head_big 匹配的 bestCandidateName 展示格式一致）。 */
export function buildCatalogNameIndex(
  catalog: PetFamily[],
): Map<string, { family: PetFamily; form: PetFormEntry }> {
  const byName = new Map<string, { family: PetFamily; form: PetFormEntry }>();
  for (const f of catalog) {
    for (const form of f.forms) {
      const fname = form.formName?.trim() ?? '';
      const petName = form.petName?.trim() ?? '';
      const isMain = form.formId === f.mainForm.formId;
      // 2026-11-04（本局实机定因）：**形态自有名优先**。
      // 迪莫 / 梦想三三 / 黑猫巫师 / 白金独角兽 等 28 个家族的多形态在
      // `pet_forms.form_name` 上全为空串，旧键对每个非主形态都塌成家族名
      //（`f.name`）⇒ 同一键被后写覆盖，反查恒返回**迭代到的最后一个形态**。
      // 实机后果：协议「迪莫」被播种成「圣火迪莫」（属性/种族值/技能面全错）、
      //「梦想三三」→「奇梦咪」、「黑猫巫师」→「黑猫密探」、「恶魔狼」→「恶魔狼王」，
      // 进而伤害预估名不匹配（暂无伤害预估）、信念反解整片矛盾（本局 3 条矛盾/3 条拒收）。
      // 形态自有名（pet_name ≠ 家族名）本身就是游戏内唯一名 ⇒ 直接作键；
      // 仅「同名的多形态」才走「家族名（形态名）」二段式展示口径。
      const key =
        !isMain && petName && petName !== f.name
          ? petName
          : isMain || !fname
            ? f.name
            : `${f.name}（${fname}）`;
      byName.set(catalogNameKey(key), { family: f, form });
    }
  }
  return byName;
}
