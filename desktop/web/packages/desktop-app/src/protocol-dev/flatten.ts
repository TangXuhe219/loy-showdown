/**
 * JSON → `path = value` 行（ADR-323 语义区展示）。
 *
 * 为什么不直接甩 `<pre>{JSON}</pre>`：协议帧的语义结果常是深层对象/数组，整块 JSON
 * 在 900px 窗里既难扫也难对照；扁平化后一行一个叶子，保留路径与类型，超限显式截断。
 */
export interface FlatRow {
  path: string;
  value: string;
  type: 'string' | 'number' | 'boolean' | 'null' | 'array' | 'object' | 'other';
}

function leafType(value: unknown): FlatRow['type'] {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  switch (typeof value) {
    case 'string':
      return 'string';
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'object':
      return 'object';
    default:
      return 'other';
  }
}

function leafText(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.length} 项]`;
  if (typeof value === 'object') return `{${Object.keys(value as object).length} 键}`;
  return String(value);
}

/** 扁平化 JSON；最多 `maxRows` 行、`maxDepth` 层（超出分别置 `truncated`）。 */
export function flattenJson(
  value: unknown,
  maxRows = 200,
  maxDepth = 4,
): { rows: FlatRow[]; truncated: boolean } {
  const rows: FlatRow[] = [];
  let truncated = false;

  const push = (path: string, v: unknown): void => {
    if (rows.length >= maxRows) {
      truncated = true;
      return;
    }
    rows.push({ path: path || '(根)', value: leafText(v), type: leafType(v) });
  };

  const walk = (v: unknown, path: string, depth: number): void => {
    if (rows.length >= maxRows) {
      truncated = true;
      return;
    }
    if (v === null || typeof v !== 'object') {
      push(path, v);
      return;
    }
    if (Array.isArray(v)) {
      if (v.length === 0) {
        push(path, v);
        return;
      }
      if (depth >= maxDepth) {
        push(path, v);
        truncated = true;
        return;
      }
      v.forEach((item, i) => walk(item, `${path}[${i}]`, depth + 1));
      return;
    }
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.length === 0) {
      push(path, v);
      return;
    }
    if (depth >= maxDepth) {
      push(path, v);
      truncated = true;
      return;
    }
    for (const [k, val] of entries) {
      walk(val, path ? `${path}.${k}` : k, depth + 1);
    }
  };

  walk(value, '', 0);
  return { rows, truncated };
}
