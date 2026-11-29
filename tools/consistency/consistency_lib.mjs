/**
 * 页面一致规格 · 共享断言库（纯函数，web/android 两引擎共用）
 *
 * 提供：
 * - bounds 解析（uiautomator XML bounds="[x1,y1][x2,y2]"）
 * - locator 选择器匹配（text= / tag= / desc=）
 * - 位置/包含关系判定（contains / above / below / left_of / right_of / same_row）
 *
 * ✅ 符合 L2-011（公共逻辑提取至工具库，禁止跨引擎复制粘贴）
 */

/** 解析 uiautomator bounds 字符串 → {x, y, width, height}；无法解析返回 null */
export function parseBounds(raw) {
  const m = String(raw ?? '').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
  if (!m) return null;
  return {
    x: Number(m[1]),
    y: Number(m[2]),
    width: Number(m[3]) - Number(m[1]),
    height: Number(m[4]) - Number(m[2]),
  };
}

/**
 * 解析 uiautomator dump XML → 节点列表
 * 每节点含 { resourceId, text, contentDesc, className, box }
 */
export function parseUiDump(xml) {
  const nodes = [];
  const re = /<node\b([^>]*?)(?:\/>|>)/g;
  let m;
  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const get = (name) => {
      const mm = attrs.match(new RegExp(`${name}="([^"]*)"`));
      return mm ? mm[1] : '';
    };
    const box = parseBounds(get('bounds'));
    if (!box) continue;
    nodes.push({
      resourceId: get('resource-id'),
      text: get('text'),
      contentDesc: get('content-desc'),
      className: get('class'),
      box,
    });
  }
  return nodes;
}

/**
 * locator 选择器匹配（支持前缀）：
 * - text=xxx  → text 包含 xxx（缺省前缀同此）
 * - tag=xxx   → resource-id 包含 xxx（Compose testTag 映射为 resource-id）
 * - desc=xxx  → content-desc 包含 xxx
 * - class=xxx → className 包含 xxx
 * 返回匹配的节点数组（保持 XML 顺序）
 */
export function matchNodes(nodes, sel) {
  let mode = 'text';
  let needle = sel;
  const m = sel.match(/^(text|tag|desc|class)=(.*)$/s);
  if (m) {
    mode = m[1];
    needle = m[2];
  }
  return nodes.filter((n) => {
    switch (mode) {
      case 'tag': return n.resourceId.includes(needle);
      case 'desc': return n.contentDesc.includes(needle);
      case 'class': return n.className.includes(needle);
      default: return n.text.includes(needle);
    }
  });
}

/** 关系判定：A 与 B 的 box 是否满足指定关系（a/b 语义见规格 relationships 段） */
export function checkRelation(type, A, B) {
  const overlapX = Math.min(A.x + A.width, B.x + B.width) - Math.max(A.x, B.x);
  const overlapY = Math.min(A.y + A.height, B.y + B.height) - Math.max(A.y, B.y);
  switch (type) {
    case 'contains':
      return (
        A.x <= B.x + 1 && A.x + A.width >= B.x + B.width - 1 &&
        A.y <= B.y + 1 && A.y + A.height >= B.y + B.height - 1
      );
    case 'above':
      // a 在 b 之上（a 底 <= b 顶）
      return A.y + A.height <= B.y + 1;
    case 'below':
      // a 在 b 之下（a 顶 >= b 底）
      return A.y >= B.y + B.height - 1;
    case 'left_of':
      // a 在 b 之左（a 右 <= b 左）
      return A.x + A.width <= B.x + 1;
    case 'right_of':
      // a 在 b 之右（a 左 >= b 右）
      return A.x >= B.x + B.width - 1;
    case 'same_row':
      return overlapY > Math.min(A.height, B.height) * 0.5;
    default:
      return null; // 未知/未实现类型
  }
}

/** 汇总统计 */
export function summarize(results) {
  const failed = results.filter((r) => !r.pass && !r.skipped);
  const passed = results.filter((r) => r.pass);
  const skipped = results.filter((r) => r.skipped);
  return {
    total: results.length,
    passed: passed.length,
    failed: failed.length,
    skipped: skipped.length,
    pass_rate: results.length ? ((passed.length / results.length) * 100).toFixed(1) + '%' : 'n/a',
  };
}

/** 打印失败/跳过清单（供两个引擎复用） */
export function printSummary(summary, failed, skipped) {
  console.log(`[spec-check] ✅ ${summary.passed} 通过 / ❌ ${summary.failed} 失败 / ⏭ ${summary.skipped} 跳过`);
  if (failed.length) {
    console.log('\n── 失败清单 ──');
    for (const f of failed) console.log(`  ❌ [${f.category}] ${f.id} — ${f.message}`);
  }
  if (skipped.length) {
    console.log('\n── 跳过清单（条件/未实现，不计失败） ──');
    for (const s of skipped) console.log(`  ⏭ [${s.category}] ${s.id} — ${s.message}`);
  }
}
