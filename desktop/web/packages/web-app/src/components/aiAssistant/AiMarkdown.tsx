/**
 * AI 助手 · Markdown 渲染容器（E-30）
 *
 * 口径（改造规范 §6.1）：
 * - **禁止 `dangerouslySetInnerHTML`**：一律由 react-markdown 生成 hast 树，再经 `rehype-sanitize`
 *   白名单过滤（默认 `defaultSchema`），不使用 `rehype-raw` ⇒ Markdown 内嵌的原始 HTML 不解析。
 * - 插件顺序 = **先消毒、后高亮**：`rehype-highlight` 只把代码文本重排为带 `hljs-*` 类的 `span`，
 *   产物是可信的展示结构（不含用户 HTML）。置于消毒之后，可避免「为放行 hljs 类名而放宽白名单」。
 * - 高亮只处理 `pre > code` 且**不猜测语言**（`detect` 默认 `false`）；模型给出的未注册语言名由插件
 *   内部降级（仅记 message，不抛错），故任意语言标注都不会中断渲染。
 * - 排版复用全站唯一的 `.article-content`（`styles/article-content.css`）；气泡内底色与高亮配色
 *   见该文件的 `.ai-markdown` 区块（消费 `--loy-*` 令牌，不硬编码色值）。
 * - 流式半截 Markdown（未闭合代码围栏 / 列表）由 remark 容错解析，不闪烁、不崩版。
 *
 * ✅ 符合 L1-005（只渲染，不取数）、L1-007/008（样式取令牌）
 */
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import rehypeSanitize from 'rehype-sanitize';

export default function AiMarkdown({ content }: { content: string }) {
  return (
    <div className="article-content ai-markdown">
      <ReactMarkdown rehypePlugins={[rehypeSanitize, rehypeHighlight]}>{content}</ReactMarkdown>
    </div>
  );
}
