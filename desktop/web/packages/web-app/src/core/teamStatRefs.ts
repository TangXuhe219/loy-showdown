/**
 * 队伍槽位 → 统计形态身份（ADR-247 / CORR-DATA-005）。
 *
 * 统计键必须是**形态级**：`form_uid`（优先）或权威库 `pet_forms.id`（`form_id`）。
 * 名字只是展示，不得作为统计键；昵称/旧名不得回退成键。
 *
 * 映射规则（纯逻辑，无 IO）：
 * - 槽位有 `formId` → 图鉴同 family 内精确命中该形态；
 * - 槽位无 `formId`（主形态）→ family 的 `mainForm`；
 * - 找不到 family/形态 → 只带 `form_id`（若槽位有）与展示名，由服务端唯一名兜底或落 `?`。
 *
 * ✅ 符合 L1-003（纯逻辑）、L2-004（可单测）
 */
import type { PetFamily, PetFormEntry } from '../data/petCatalog';
import type { Team, TeamSlotPet } from '../data/teamStore';
import { ELEMENT_TO_GAME_UNIT_TYPE } from './lineupTables.generated';

/** 上传 spec 的单槽身份（`form_uid` 优先；`form_id` 为权威库形态 id）。 */
export interface StatPetRef {
  name: string;
  form_uid?: string;
  form_id?: number;
}

/**
 * ADR-302 D1：stats spec 顶层随机位（随机槽不进 `pets`，对齐 CORR-LINEUP-020 契约形态）。
 * `unit_type` = 游戏属性码（0x1316 `pet_type.param` 同空间；null = 纯随机/未知）；
 * `name`/`form_uid` = 协议源抽中精灵（本地对战不抽精灵，无此二字段）。
 */
export interface StatRandomSlot {
  slot_index: number;
  unit_type: number | null;
  name?: string;
  form_uid?: string;
}

function formForSlot(pet: TeamSlotPet, family: PetFamily | undefined): PetFormEntry | undefined {
  if (!family) return undefined;
  if (pet.formId != null) {
    return family.forms.find((f) => f.formId === pet.formId) ?? family.mainForm;
  }
  return family.mainForm;
}

/** 队伍（Team.slots）→ 统计形态身份列表（跳过空槽；保持槽位顺序）。 */
export function teamToStatRefs(team: Team | null | undefined, catalog: PetFamily[]): StatPetRef[] {
  if (!team) return [];
  const byFamily = new Map<number, PetFamily>();
  for (const family of catalog) byFamily.set(family.id, family);
  const refs: StatPetRef[] = [];
  for (const slot of team.slots) {
    const pet = slot.pet;
    if (!pet) continue;
    const family = byFamily.get(pet.familyId);
    const form = formForSlot(pet, family);
    const ref: StatPetRef = {
      name: form?.petName ?? pet.name,
    };
    if (form?.formUid) ref.form_uid = form.formUid;
    if (form?.formId != null) ref.form_id = form.formId;
    else if (pet.formId != null) ref.form_id = pet.formId;
    refs.push(ref);
  }
  return refs;
}

/**
 * 队伍随机槽 → ADR-302 D1 stats spec 顶层 `random_slots`（纯逻辑，无 IO）。
 *
 * 本地对战引擎不抽精灵（LocalAiBattlePage/SelfCombatPage 进引擎前过滤随机槽），
 * 故只有 `slot_index` + `unit_type`（= `randomType` 元素名反查游戏属性码；
 * null = 纯随机，如实不猜）；`name`/`form_uid` 仅协议源对局（桌面助手）才有。
 *
 * ✅ 符合 L1-003（纯逻辑）、L2-004（可单测）、ADR-302 D8
 */
export function teamToStatRandomSlots(team: Team | null | undefined): StatRandomSlot[] {
  if (!team) return [];
  const out: StatRandomSlot[] = [];
  team.slots.forEach((slot, i) => {
    if (slot.slotType !== 'random') return;
    const element = slot.randomType ?? null;
    const unit = element ? (ELEMENT_TO_GAME_UNIT_TYPE[element] ?? null) : null;
    out.push({ slot_index: i, unit_type: unit });
  });
  return out;
}
