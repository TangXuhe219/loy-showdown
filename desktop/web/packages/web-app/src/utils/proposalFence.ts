/**
 * 剥离正文中的 ```proposal 围栏块（ADR-076 P3a，2026-10-06 抽共享）。
 *
 * 提案卡由消息的 proposal/proposals 字段渲染，正文里的原始 JSON 围栏不重复展示；
 * 服务端落库的 content 仍含围栏——**历史回看（AI 助手主页等）同经本函数**（此前只有
 * 悬浮球剥离，主页回看配队会话显示裸围栏，审计 C-P3-6）。
 */
export function stripProposalBlocks(text: string): string {
  return text.replace(/```proposal[\s\S]*?```/g, '').replace(/```proposal[\s\S]*$/g, '').trim();
}
