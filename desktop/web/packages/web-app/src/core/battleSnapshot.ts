/**
 * 对局阵容快照构造（ADR-124，2026-10-15）。
 *
 * 图鉴「实战数据」分区（`pages/PetDetailPage.tsx` 的 `petsOfTeamSnapshot`）按
 * `{pets:[…]}` 形状逐只消费 `name / nature_name / trait_name / bloodline_type /
 * bloodline_element / skills[].name`。本模块是**写入侧**的契约构造器，供：
 * - Web 端各对局页（`SelfCombatPage` 等）落库快照；
 * - 桌面悬浮助手结算装配（`desktop-app/lib/assistantBattleSnapshot.ts`）。
 *
 * 纪律（L1-019）：未知字段**整键省略**（读侧对缺失显示为空，不伪造默认值）；
 * 空名单 → `undefined`（该侧无可用快照，读侧不显示）。
 *
 * ✅ 符合 L1-003（纯构造，无 UI/IO）、L2-004（可独立单测）、L1-019（不猜不兜底）
 */
import type { PetFormEntry } from '../data/petCatalog';

/**
 * 形态 → 最小宠物项（name + 形态名 + 特性名 + 已观测技能；其余字段无来源不写）。
 *
 * `name` 保持**物种名**（图鉴实战数据按 `petName` 匹配、同族多形态共享该键）；
 * `form_name` 单独写形态名，供历史战报卡按形态解析小头像（2026-10-19 用户口径：
 * 协议给的是形态级精灵，头像不能回退成主形态或空占位）。
 */
export function minimalPetFromForm(form: PetFormEntry, skillNames: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = { name: form.petName };
  if (form.formName) out.form_name = form.formName;
  const traitName = form.trait?.name;
  if (traitName) out.trait_name = traitName;
  const skills = skillNames.filter((n) => Boolean(n));
  if (skills.length > 0) out.skills = skills.map((name) => ({ name }));
  return out;
}

/**
 * 快照 JSON（`{pets:[…], random_slots?}`；空列表 → undefined = 该侧无可用快照，读侧不显示）。
 *
 * ADR-293：`randomSlots` = **展示专用**的随机位名单（`{slot_index,name,form_name,is_random}`）。
 * **不并入 `pets`**：`pets` 同时是 `/analytics/upload` 的 `my_team_spec_json`（统计口径），
 * 把随机位抽到的精灵塞进去会改变 `uploaded` 阵容/使用率口径；展示侧按槽叠加即可。
 */
export function buildSideSnapshotJson(
  pets: Array<Record<string, unknown>>,
  randomSlots?: Array<Record<string, unknown>>,
  /** ADR-405 D4：顶层补充键（如 `resonance_magic`）；读侧忽略未知键（只增不改）。 */
  extra?: Record<string, unknown>,
): string | undefined {
  if (pets.length === 0 && (!randomSlots || randomSlots.length === 0)) return undefined;
  return JSON.stringify({
    pets,
    ...(randomSlots && randomSlots.length > 0 ? { random_slots: randomSlots } : {}),
    ...(extra ?? {}),
  });
}

/** 快照宠物名提取（统计上传的 myPetNames 口径；服务端只读 `pets[].name`）。 */
export function petNamesOf(pets: Array<Record<string, unknown>>): string[] {
  return pets
    .map((p) => (typeof p.name === 'string' ? p.name : ''))
    .filter((n) => n.length > 0);
}
