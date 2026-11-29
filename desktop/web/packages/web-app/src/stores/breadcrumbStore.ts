/**
 * 面包屑末级文案覆盖（2026-10-28）。
 *
 * 背景：详情页的面包屑末级应是「实体名」（精灵名 / 文章标题 / 用户名），
 * 但实体名只有一个真相源——页面自己加载的那份数据。路由表只能给出「精灵详情」这类通用文案。
 *
 * 做法：页面调用 `useBreadcrumbTitle(name)` 注册；`AppBreadcrumb` 读取时
 * **按 pathname 匹配**使用，避免 A 页注册的名字泄漏到 B 页（页面卸载 effect 顺序不可靠）。
 *
 * ✅ L1-016（末级文案单点，不在壳层猜实体名）
 */
import { create } from 'zustand';

interface BreadcrumbState {
  /** 注册时的 pathname（只有与当前路径一致才生效） */
  pathname: string | null;
  label: string | null;
  setLabel: (pathname: string, label: string | null) => void;
}

export const useBreadcrumbStore = create<BreadcrumbState>((set) => ({
  pathname: null,
  label: null,
  setLabel: (pathname, label) => set({ pathname, label }),
}));
