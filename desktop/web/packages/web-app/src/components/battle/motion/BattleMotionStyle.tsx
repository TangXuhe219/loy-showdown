/**
 * 战斗动效 keyframes 注入（ADR-336）。
 *
 * 挂载即向 document 注入一次共享 keyframes（id 幂等）；BattleStage 场地与
 * 互搏页卡片（PetBattleCard）都可能用到——没有 BattleStage 的页面必须自行挂载。
 * 内容与时长/位移全部来自 battleMotionCss.ts（令牌消费单点）。
 */
import { useEffect } from 'react';
import { BATTLE_MOTION_CSS } from './battleMotionCss';

export function BattleMotionStyle(): null {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (document.getElementById('loy-battle-motion-keyframes')) return;
    const el = document.createElement('style');
    el.id = 'loy-battle-motion-keyframes';
    el.textContent = BATTLE_MOTION_CSS;
    document.head.appendChild(el);
  }, []);
  return null;
}
