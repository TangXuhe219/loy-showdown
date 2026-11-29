/**
 * 共鸣魔法表（`resonance_magics.json`）异步加载。
 *
 * 用途（2026-11-24 首页批）：首页出战阵容行的第 7 格要显队伍共鸣魔法图标，
 * 需要「队伍 magicId（道具 item_id）→ 魔法实体（name / icon_local_path）」的解析。
 *
 * 口径：
 * - 加载失败 / 未就绪 → 返回空数组（调用方按「未选择」渲染占位，不阻塞首屏，映射 L1-019 不静默兜底成假数据）；
 * - 底层 `seedDataSource.loadJson` 已做 Promise 级缓存 + 在途去重，本 hook 不重复缓存，
 *   多次挂载只多一次 setState（L1-009：不在渲染入口建请求）。
 *
 * ✅ 符合 L1-003（纯数据获取）、L1-009、L2-004（可脱离平台）
 */
import { useEffect, useState } from 'react';
import { seedDataSource, type ResonanceMagicData } from '../data/seedDataSource';

export function useResonanceMagics(): ResonanceMagicData[] {
  const [magics, setMagics] = useState<ResonanceMagicData[]>([]);
  useEffect(() => {
    let alive = true;
    seedDataSource
      .loadResonanceMagics()
      .then((res) => {
        if (alive) setMagics((res.resonance_magics ?? []) as ResonanceMagicData[]);
      })
      .catch(() => {
        // 尽力而为：失败保持空表（第 7 格渲染「不携带」占位）
      });
    return () => {
      alive = false;
    };
  }, []);
  return magics;
}
