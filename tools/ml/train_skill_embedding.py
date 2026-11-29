"""技能 Embedding 预训练脚本（Stage A 无监督表征学习）。

实际实现效果：
- 从自对弈 CSV 的 `chosen_skill` 列，按 (game_index, side_idx) 顺序
  构建每局每方的「技能使用序列」，用 Word2Vec(skip-gram) 训练技能 embedding。
- 同时支持「图模式」：从 SQLite 的 精灵↔技能 二部图做随机游走，
  不依赖重跑自对弈即可先产出一版技能 embedding（作为基线）。
- 优先用 gensim Word2Vec；未安装 gensim 时自动降级为
  numpy PPMI + SVD（纯数值，无需额外依赖）。

设计文档依据（AI落地完整方案_规范_v1.md §3.2 阶段 A）：
- 阶段 A 不依赖引擎正确性，只需对局日志 / 共现关系。
- 技能 embedding 用于后续替换 [StateEncoder] 中每技能 8 维粗糙编码，
  让 MLP 估值网络获得更稠密的技能语义表征。

用法：
    # 战斗日志模式（需先重跑自对弈生成带 chosen_skill 列的 CSV）
    python tools/ml/train_skill_embedding.py \
        --csv ../self_play_output/self_play_YYYYMMDD_HHMM.csv \
        --output ../assets/models/skill_embedding.json

    # 图模式（无需重跑，直接用现有 SQLite）
    python tools/ml/train_skill_embedding.py \
        --mode graph --db ../../.dev_data/loy_showdown.sqlite

    # 自定义维度 / 窗口
    python tools/ml/train_skill_embedding.py --mode graph --dim 16 --window 5

前置条件：
- 战斗日志模式：CSV 必须由改造后的 [TurnRecorder] 导出（含 chosen_skill 列）。
  旧版 CSV（无 chosen_skill）会报清晰错误，提示先重跑自对弈。
- gensim 可选：pip install gensim（>=4.0）；缺省自动降级为 numpy PPMI+SVD。

分层：Python 工具层，依赖 numpy（+ 可选 gensim + 可选 pandas）。
"""

import argparse
import json
import logging
import os
import random
import sqlite3
from collections import defaultdict
from pathlib import Path

import numpy as np

logger = logging.getLogger('skill_embedding')

# ── 常量配置 ──────────────────────────────────────────────────

DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    '.dev_data',
    'loy_showdown.sqlite',
)

DEFAULT_OUTPUT = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    'assets', 'models', 'skill_embedding.json',
)

DEFAULT_DIM = 16
DEFAULT_WINDOW = 5
DEFAULT_SEED = 42

# 图模式随机游走参数
DEFAULT_WALK_LENGTH = 40
DEFAULT_NUM_WALKS = 10

# Word2Vec 训练轮数
DEFAULT_EPOCHS = 10

# 技能序列最短长度（小于该长度的序列丢弃，无法提供共现信号）
DEFAULT_MIN_SEQ_LEN = 2


# ──────────────────────────────────────────────
# 输入：战斗日志模式 —— 从 CSV 构建技能序列
# ──────────────────────────────────────────────

def load_sequences_from_csv(csv_path: str, min_seq_len: int = DEFAULT_MIN_SEQ_LEN):
    """从带 chosen_skill 列的 CSV 构建技能使用序列。

    按 (game_index, side_idx) 分组并按 turn 升序拼接 chosen_skill，
    得到每局每方的一条技能使用序列。过滤掉长度 < min_seq_len 的序列。

    返回 (sequences, skill_count)。
    """
    import pandas as pd

    needed = ['game_index', 'side_idx', 'turn', 'chosen_skill']
    # 只读这 4 列，避免对 1GB CSV 全量解析（其余 234 维特征列不需要）。
    try:
        df = pd.read_csv(csv_path, usecols=needed, dtype={'chosen_skill': str})
    except ValueError as e:
        raise ValueError(
            f'CSV 缺少必需列，可能仍是旧版（无 chosen_skill）。\n'
            f'错误：{e}\n'
            f'请先用改造后的 TurnRecorder 重跑自对弈，生成含 chosen_skill 列的 CSV。'
        ) from e

    df = df[df['chosen_skill'].notna() & (df['chosen_skill'].astype(str).str.len() > 0)]
    df = df.sort_values(['game_index', 'side_idx', 'turn'])

    sequences = []
    for _, g in df.groupby(['game_index', 'side_idx'], sort=False):
        seq = g['chosen_skill'].tolist()
        if len(seq) >= min_seq_len:
            sequences.append(seq)

    all_skills = set(s for seq in sequences for s in seq)
    logger.info(
        f'构建技能序列: {len(sequences)} 条（过滤 <{min_seq_len} 的），'
        f'去重技能数 {len(all_skills)}'
    )
    return sequences, len(all_skills)


# ──────────────────────────────────────────────
# 输入：图模式 —— 从 SQLite 构建 精灵↔技能 图 + 随机游走
# ──────────────────────────────────────────────

def load_skill_graph(db_path: str):
    """从 SQLite 读取 精灵↔技能 关系，构建二部图邻接表。

    返回 (graph, pet_nodes, skill_nodes)。
    节点命名：'pet:{pet_form_id}' / 'skill:{skill_name}'。
    """
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    # 注意：pet_forms 主键为 form_uid（非 id），pet_form_skills 通过
    # pet_form_uid / skill_uid 关联 skills.skill_uid；该表无 is_used 列。
    cur.execute("""
        SELECT pf.form_uid, s.name
        FROM pet_form_skills pfs
        JOIN pet_forms pf ON pfs.pet_form_uid = pf.form_uid
        JOIN skills s ON pfs.skill_uid = s.skill_uid
    """)
    graph = defaultdict(list)
    pet_nodes = set()
    skill_nodes = set()
    for pet_form_uid, skill_name in cur.fetchall():
        pn = f'pet:{pet_form_uid}'
        sn = f'skill:{skill_name}'
        graph[pn].append(sn)
        graph[sn].append(pn)
        pet_nodes.add(pn)
        skill_nodes.add(sn)
    conn.close()
    logger.info(
        f'技能图构建完成: {len(pet_nodes)} 只精灵, '
        f'{len(skill_nodes)} 个技能节点'
    )
    return graph, pet_nodes, skill_nodes


def generate_walks(graph: dict, nodes: list, walk_length: int,
                   num_walks: int, seed: int):
    """对所有节点生成随机游走序列（DeepWalk 风格）。"""
    rng = random.Random(seed)
    walks = []
    for _ in range(num_walks):
        shuffled = list(nodes)
        rng.shuffle(shuffled)
        for node in shuffled:
            walk = [node]
            current = node
            for _ in range(walk_length - 1):
                neighbors = graph.get(current, [])
                if not neighbors:
                    break
                current = rng.choice(neighbors)
                walk.append(current)
            walks.append(walk)
    logger.info(f'生成游走序列: {len(walks)} 条, 每条最长 {walk_length} 步')
    return walks


# ──────────────────────────────────────────────
# 训练：技能 embedding
# ──────────────────────────────────────────────

def train_word2vec(sequences: list, dim: int, window: int, seed: int,
                   epochs: int, min_count: int = 1):
    """gensim Word2Vec(skip-gram) 训练。

    返回 (embeddings_dict, method_label)。未安装 gensim 时抛 ImportError。
    """
    try:
        from gensim.models import Word2Vec
    except ImportError as e:  # pragma: no cover
        raise ImportError(
            'gensim 未安装。请运行: pip install gensim>=4.0\n'
            '或不安装，脚本会自动降级为 numpy PPMI+SVD。'
        ) from e

    model = Word2Vec(
        sentences=sequences,
        vector_size=dim,
        window=window,
        min_count=min_count,
        sg=1,  # skip-gram，适合中低频技能
        workers=4,
        seed=seed,
        epochs=epochs,
    )
    embeddings = {k: model.wv[k].tolist() for k in model.wv.index_to_key}
    logger.info(f'Word2Vec 训练完成: {len(embeddings)} 个节点, {dim} 维')
    return embeddings, 'skill_word2vec'


def train_ppmi_svd(sequences: list, dim: int, window: int, seed: int):
    """numpy PPMI + SVD 降级方案（无需 gensim）。

    从序列构建窗口共现矩阵 → PPMI → 截断 SVD → 取左奇异向量前 dim 维
    （按奇异值加权并 L2 归一化）。

    返回 (embeddings_dict, method_label)。
    """
    vocab = sorted(set(w for seq in sequences for w in seq))
    idx = {w: i for i, w in enumerate(vocab)}
    n = len(vocab)
    if n == 0:
        return {}, 'skill_ppmi_svd'

    cooc = np.zeros((n, n), dtype=np.float64)
    for seq in sequences:
        for i, w in enumerate(seq):
            wi = idx[w]
            lo = max(0, i - window)
            hi = min(len(seq), i + window + 1)
            for j in range(lo, hi):
                if j == i:
                    continue
                cooc[wi, idx[seq[j]]] += 1.0

    col_sum = cooc.sum(axis=0, keepdims=True)
    row_sum = cooc.sum(axis=1, keepdims=True)
    total = cooc.sum()
    total = total if total > 0 else 1.0
    with np.errstate(divide='ignore', invalid='ignore'):
        pmi = np.log2((cooc * total) / (row_sum * col_sum))
    ppmi = np.where(cooc > 0, np.clip(pmi, 0.0, None), 0.0)

    # 截断 SVD
    U, S, _ = np.linalg.svd(ppmi, full_matrices=False)
    k = min(dim, n)
    emb = U[:, :k] * S[:k]
    if k < dim:
        # 维度不足时零填充
        pad = np.zeros((n, dim - k), dtype=np.float64)
        emb = np.hstack([emb, pad])
    norms = np.linalg.norm(emb, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    emb = emb / norms

    embeddings = {vocab[i]: emb[i].tolist() for i in range(n)}
    logger.info(f'PPMI+SVD 训练完成: {len(embeddings)} 个节点, {dim} 维')
    return embeddings, 'skill_ppmi_svd'


def train_embeddings(sequences: list, dim: int, window: int, seed: int,
                     epochs: int, prefer: str = 'auto'):
    """选择训练后端并产出 embedding。

    prefer='auto'：优先 gensim，失败降级 numpy。
    prefer='gensim' / 'numpy'：强制指定。
    """
    if prefer == 'numpy':
        return train_ppmi_svd(sequences, dim, window, seed)
    if prefer == 'gensim':
        return train_word2vec(sequences, dim, window, seed, epochs)
    # auto
    try:
        return train_word2vec(sequences, dim, window, seed, epochs)
    except ImportError as e:
        logger.warning(f'{e}\n回退到 numpy PPMI+SVD')
        return train_ppmi_svd(sequences, dim, window, seed)


# ──────────────────────────────────────────────
# 输出
# ──────────────────────────────────────────────

def save_embeddings(embeddings: dict, output_path: str, dim: int,
                    method: str, source: str, count: int):
    """保存技能 embedding 为 JSON。

    仅保留技能节点（图模式下过滤掉 'pet:' 前缀，并去掉 'skill:' 前缀）。
    输出格式与 species_embedding.json 对齐：
    {
      "version": "v0",
      "dimension": 16,
      "method": "...",
      "source": "battle_self_play" | "sqlite_graph",
      "count": N,
      "embeddings": { skillName: [16 维向量] }
    }
    """
    skill_embeddings = {
        k[len('skill:'):] if k.startswith('skill:') else k: v
        for k, v in embeddings.items()
        if not k.startswith('pet:')
    }

    output = {
        'version': 'v0',
        'dimension': dim,
        'method': method,
        'source': source,
        'count': len(skill_embeddings),
        'embeddings': skill_embeddings,
    }

    out_dir = os.path.dirname(output_path)
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(output, f, ensure_ascii=False, indent=2)

    logger.info(
        f'技能 embedding 保存: {output_path} '
        f'({len(skill_embeddings)} 个技能, method={method}, source={source})'
    )


def main():
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s [%(levelname)s] %(name)s: %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )

    parser = argparse.ArgumentParser(
        description='技能 Embedding 预训练（Stage A 无监督表征学习）')
    parser.add_argument('--mode', choices=['battle', 'graph'], default='auto',
                        help='battle=从自对弈 CSV 构建技能序列；'
                             'graph=从 SQLite 精灵↔技能图随机游走；'
                             'auto=有 --csv 则 battle，否则 graph')
    parser.add_argument('--csv', default=None,
                        help='战斗日志模式：带 chosen_skill 列的 CSV 路径')
    parser.add_argument('--db', default=DEFAULT_DB,
                        help=f'图模式 SQLite 路径（默认: {DEFAULT_DB}）')
    parser.add_argument('--output', default=DEFAULT_OUTPUT,
                        help=f'输出 JSON 路径（默认: {DEFAULT_OUTPUT}）')
    parser.add_argument('--dim', type=int, default=DEFAULT_DIM,
                        help=f'Embedding 维度（默认: {DEFAULT_DIM}）')
    parser.add_argument('--window', type=int, default=DEFAULT_WINDOW,
                        help='Word2Vec / PPMI 窗口大小')
    parser.add_argument('--epochs', type=int, default=DEFAULT_EPOCHS,
                        help='Word2Vec 训练轮数')
    parser.add_argument('--min-seq-len', type=int, default=DEFAULT_MIN_SEQ_LEN,
                        help='战斗日志模式：最短技能序列长度')
    parser.add_argument('--walk-length', type=int, default=DEFAULT_WALK_LENGTH)
    parser.add_argument('--num-walks', type=int, default=DEFAULT_NUM_WALKS)
    parser.add_argument('--seed', type=int, default=DEFAULT_SEED)
    parser.add_argument('--prefer', choices=['auto', 'gensim', 'numpy'],
                        default='auto',
                        help='训练后端：auto 优先 gensim 降级 numpy')
    args = parser.parse_args()

    mode = args.mode
    if mode == 'auto':
        mode = 'battle' if args.csv else 'graph'
    logger.info(f'模式: {mode}')

    if mode == 'battle':
        if not args.csv:
            parser.error('battle 模式需要 --csv 指定带 chosen_skill 列的 CSV')
        sequences, skill_count = load_sequences_from_csv(
            args.csv, min_seq_len=args.min_seq_len)
        source = 'battle_self_play'
    else:
        graph, pet_nodes, _ = load_skill_graph(args.db)
        sequences = generate_walks(
            graph, list(pet_nodes) + list(graph.keys()),
            walk_length=args.walk_length, num_walks=args.num_walks,
            seed=args.seed)
        source = 'sqlite_graph'

    if not sequences:
        logger.warning('未构建到任何序列，跳过训练（无技能共现信号）')
        return

    embeddings, method = train_embeddings(
        sequences, dim=args.dim, window=args.window, seed=args.seed,
        epochs=args.epochs, prefer=args.prefer)

    save_embeddings(embeddings, args.output, dim=args.dim, method=method,
                    source=source, count=len(embeddings))


if __name__ == '__main__':
    main()
