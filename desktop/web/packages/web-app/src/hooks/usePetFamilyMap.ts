/**
 * 家族字典（familyId → 家族）——队伍槽位头像**形态级**精确解析用。
 *
 * 背景（2026-09-18 修「头像串形态」P0）：槽位数据（TeamSlotPet / 阵容码）自带
 * familyId + formId，而 `pet.name` 存的是家族主形态名（切换形态时 `handleFormChange`
 * 只改 formId、不改 name），故用 `petAvatarUrlByPetName(pet.name)` 会恒解析出主形态头像，
 * 出现「选中 A 形态、槽位显示 B 形态头像」。
 * 持有 familyId + formId 的渲染侧一律改用 `petAvatarUrlByFormId(familyById.get(familyId), formId)`。
 *
 * 目录未就绪 / 查不到家族时返回空 Map，调用方应退回名字级 `petAvatarUrlByPetName`
 * （即该函数 doc 中「确实拿不到 family」的豁免场景）。
 */
import { useEffect, useState } from 'react';
import { loadPetCatalog, type PetFamily } from '../data/petCatalog';

export function usePetFamilyMap(): Map<number, PetFamily> {
  const [familyById, setFamilyById] = useState<Map<number, PetFamily>>(new Map());
  useEffect(() => {
    let alive = true;
    loadPetCatalog()
      .then((catalog) => {
        if (alive) setFamilyById(new Map(catalog.map((f) => [f.id, f])));
      })
      .catch(() => {
        // 尽力而为：目录加载失败时调用方头像退回名字级解析
      });
    return () => {
      alive = false;
    };
  }, []);
  return familyById;
}
