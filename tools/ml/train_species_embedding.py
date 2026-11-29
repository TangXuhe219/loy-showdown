"""Species Embedding 预训练脚本（7d 辅助，P2 优先级）。

实际实现效果：
- 从 SQLite 读取精灵-技能关系（pet_form_skills JOIN pet_forms JOIN skills）
- 构建二部图（精灵节点 ↔ 技能节点）
- DeepWalk 随机游走生成节点序列
- 用 gensim Word2Vec 训练 16 维 embedding
- 输出 species_embedding.json，供 Dart 侧 TypeBasedEmbeddingProvider 加载

设计文档 §4.5 species embedding 预训练方案：
- 方法 1（MVP，本脚本）：基于技能池共现的 Word2Vec 风格
  - 构建图：精灵 ↔ 技能（双向边）
  - DeepWalk 随机游走 → Word2Vec 生成 16 维 embedding
- 方法 2（P2 增强）：基于属性克制图 + 种族值的 GNN（未实现）

当前状态：骨架已搭建，核心流程可用。
  - ✅ 数据读取（从 SQLite）
  - ✅ 图构建（二部图邻接表）
  - ✅ DeepWalk 随机游走
  - ✅ Word2Vec 训练（需 gensim，可选依赖）
  - ✅ 输出 JSON
  - TODO: Node2Vec 的 p/q 参数调优（当前用纯随机游走 = DeepWalk）
  - TODO: 学习方式权重（learn_method 作为边权重，当前统一为 1）

用法：
    # 生成 species embedding
    python tools/ml/train_species_embedding.py \\
        --db ../../.dev_data/loy_showdown.sqlite \\
        --output ../../assets/models/species_embedding.json

    # 自定义维度和游走参数
    python tools/ml/train_species_embedding.py --dim 16 --walk-length 40 --num-walks 10

前置条件：
  数据库需有 pet_forms + pet_form_skills + skills 表（项目已有）。
  gensim 需单独安装：pip install gensim（不在主 requirements.txt 中，避免依赖膨胀）。

分层：Python 工具层，依赖 sqlite3 + gensim（可选）+ numpy。
"""

import argparse
import json
import logging
import os
import random
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

logger = logging.getLogger('species_embedding')

# ── 常量配置 ──────────────────────────────────────────────────

DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    '.dev_data',
    'loy_showdown.sqlite',
)

DEFAULT_OUTPUT = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    'assets', 'models', 'species_embedding.json',
)

# Embedding 维度（与 Dart 侧 TypeBasedEmbeddingProvider 的 kSpeciesEmbeddingDim 一致）
DEFAULT_DIM = 16

# DeepWalk 参数
DEFAULT_WALK_LENGTH = 40      # 每次游走步数
DEFAULT_NUM_WALKS = 10        # 每个节点游走次数
DEFAULT_WINDOW = 5            # Word2Vec 窗口大小
DEFAULT_SEED = 42


def load_pet_skill_graph(db_path: str) -> dict:
    """从 SQLite 读取精灵-技能关系，构建二部图邻接表。

    图节点命名：
    - 精灵节点：'pet:{pet_form_id}'
    - 技能节点：'skill:{skill_name}'

    返回邻接表 {node: [neighbor1, neighbor2, ...]}。
    """
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    # 查询精灵-技能关系
    # pet_form_skills JOIN pet_forms JOIN skills
    cur.execute("""
        SELECT pf.form_uid, pf.pet_name, pf.form_name, pf.primary_type, pf.secondary_type, s.name
        FROM pet_form_skills pfs
        JOIN pet_forms pf ON pfs.pet_form_uid = pf.form_uid
        JOIN skills s ON pfs.skill_uid = s.skill_uid
    """)

    graph = defaultdict(list)
    pet_ids = set()
    pet_types = {}  # form_uid -> (primary_type, secondary_type)

    for row in cur.fetchall():
        form_uid, pet_name, form_name, primary_type, secondary_type, skill_name = row
        pet_node = f'pet:{form_uid}'
        skill_node = f'skill:{skill_name}'

        # 双向边（二部图）
        graph[pet_node].append(skill_node)
        graph[skill_node].append(pet_node)

        pet_ids.add(pet_node)
        pet_types[form_uid] = (primary_type, secondary_type or primary_type)

    conn.close()

    logger.info(f'图构建完成: {len(pet_ids)} 只精灵, {len(graph) - len(pet_ids)} 个技能节点')
    return {
        'graph': dict(graph),
        'pet_ids': sorted(pet_ids),
        'pet_types': pet_types,
    }


def random_walk(graph: dict, start: str, walk_length: int, rng: random.Random) -> list:
    """从 start 节点出发，执行一次随机游走。

    返回节点序列（长度 = walk_length）。
    若中途遇到无邻居节点，提前结束。
    """
    walk = [start]
    current = start
    for _ in range(walk_length - 1):
        neighbors = graph.get(current, [])
        if not neighbors:
            break
        current = rng.choice(neighbors)
        walk.append(current)
    return walk


def generate_walks(graph: dict, pet_nodes: list, walk_length: int,
                   num_walks: int, seed: int) -> list:
    """对所有精灵节点生成随机游走序列。

    返回游走序列列表（每个序列是节点名列表）。
    """
    rng = random.Random(seed)
    walks = []
    for _ in range(num_walks):
        # 每轮打乱节点顺序
        shuffled = list(pet_nodes)
        rng.shuffle(shuffled)
        for node in shuffled:
            walk = random_walk(graph, node, walk_length, rng)
            walks.append(walk)
    logger.info(f'生成游走序列: {len(walks)} 条, 每条最长 {walk_length} 步')
    return walks


def train_word2vec(walks: list, dim: int, window: int, seed: int) -> dict:
    """用 gensim Word2Vec 训练节点 embedding。

    返回 {node: [dim 维向量]}。
    若 gensim 未安装，抛出 ImportError。
    """
    try:
        from gensim.models import Word2Vec
    except ImportError:
        raise ImportError(
            'gensim 未安装。请运行: pip install gensim\n'
            '或使用类型投影法 fallback（Dart 侧 TypeBasedEmbeddingProvider 已实现）。'
        )

    model = Word2Vec(
        sentences=walks,
        vector_size=dim,
        window=window,
        min_count=0,       # 保留所有节点（即使只出现一次）
        sg=1,              # Skip-gram（适合小数据集）
        workers=4,
        seed=seed,
        epochs=10,
    )

    embeddings = {}
    for node in model.wv.index_to_key:
        embeddings[node] = model.wv[node].tolist()

    logger.info(f'Word2Vec 训练完成: {len(embeddings)} 个节点, {dim} 维')
    return embeddings


def type_based_fallback(pet_types: dict, dim: int = DEFAULT_DIM) -> dict:
    """类型投影法 fallback（与 Dart 侧 TypeBasedEmbeddingProvider 逻辑一致）。

    当 gensim 不可用时，用类型 one-hot 投影生成 16 维 embedding。
    仅供测试流程，不推荐用于正式训练。

    投影规则（与 Dart 侧 _typeProject 一致）：
    - 18 种属性 one-hot → 16 维（前 16 直接取，machine→normal, phantom→grass）
    """
    # 18 种属性（与 Dart 侧 RocoType 枚举一致）
    all_types = [
        'normal', 'fire', 'water', 'grass', 'electric', 'ice', 'flying',
        'bug', 'ghost', 'light', 'dark', 'dragon', 'machine', 'phantom',
        'ground', 'poison', 'rock', 'steel',
    ]
    type_to_idx = {t: i for i, t in enumerate(all_types)}

    def project_type(t: str) -> list:
        """将单个属性投影为 16 维向量。"""
        idx = type_to_idx.get(t.lower(), 0)
        # machine (idx=12) → normal (idx=0)
        if idx == 12:
            idx = 0
        # phantom (idx=13) → grass (idx=3)
        elif idx == 13:
            idx = 3
        # 取前 16 维
        vec = [0.0] * dim
        if idx < dim:
            vec[idx] = 1.0
        return vec

    embeddings = {}
    for pet_form_id, (primary, secondary) in pet_types.items():
        # 主属性向量 + 副属性向量（归一化）
        primary_vec = project_type(primary)
        secondary_vec = project_type(secondary)
        # 合并：主属性 0.7 + 副属性 0.3（加权）
        combined = [0.7 * p + 0.3 * s for p, s in zip(primary_vec, secondary_vec)]
        embeddings[f'pet:{pet_form_id}'] = combined

    return embeddings


def save_embeddings(embeddings: dict, pet_types: dict, output_path: str,
                    dim: int, method: str):
    """保存 species embedding 为 JSON。

    输出格式：
    {
      "version": "v0",
      "dimension": 16,
      "method": "deepwalk" | "type_projection_fallback",
      "embeddings": {
        "pet:{pet_form_id}": [16 维向量],
        ...
      }
    }
    """
    # 只保留精灵节点的 embedding（过滤掉技能节点）
    pet_embeddings = {
        node: vec for node, vec in embeddings.items()
        if node.startswith('pet:')
    }

    output = {
        'version': 'v0',
        'dimension': dim,
        'method': method,
        'count': len(pet_embeddings),
        'embeddings': pet_embeddings,
    }

    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(output, f, ensure_ascii=False, indent=2)

    logger.info(f'Species embedding 保存: {output_path} ({len(pet_embeddings)} 只精灵, method={method})')


def main():
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s [%(levelname)s] %(name)s: %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )

    parser = argparse.ArgumentParser(description='Species Embedding 预训练（DeepWalk + Word2Vec）')
    parser.add_argument('--db', default=DEFAULT_DB, help=f'SQLite 数据库路径（默认: {DEFAULT_DB}）')
    parser.add_argument('--output', default=DEFAULT_OUTPUT, help=f'输出 JSON 路径（默认: {DEFAULT_OUTPUT}）')
    parser.add_argument('--dim', type=int, default=DEFAULT_DIM, help=f'Embedding 维度（默认: {DEFAULT_DIM}）')
    parser.add_argument('--walk-length', type=int, default=DEFAULT_WALK_LENGTH)
    parser.add_argument('--num-walks', type=int, default=DEFAULT_NUM_WALKS)
    parser.add_argument('--window', type=int, default=DEFAULT_WINDOW, help='Word2Vec 窗口大小')
    parser.add_argument('--seed', type=int, default=DEFAULT_SEED)
    parser.add_argument(
        '--fallback', action='store_true',
        help='使用类型投影法 fallback（不训练，用于测试流程）',
    )

    args = parser.parse_args()

    # 1. 加载数据
    logger.info(f'读取数据库: {args.db}')
    data = load_pet_skill_graph(args.db)

    if args.fallback:
        # 类型投影法 fallback（不训练）
        logger.info('使用类型投影法 fallback（不训练 Word2Vec）')
        embeddings = type_based_fallback(data['pet_types'], dim=args.dim)
        save_embeddings(embeddings, data['pet_types'], args.output,
                        dim=args.dim, method='type_projection_fallback')
        return

    # 2. 随机游走
    walks = generate_walks(
        data['graph'], data['pet_ids'],
        walk_length=args.walk_length, num_walks=args.num_walks, seed=args.seed,
    )

    # 3. Word2Vec 训练
    try:
        embeddings = train_word2vec(walks, dim=args.dim, window=args.window, seed=args.seed)
        method = 'deepwalk'
    except ImportError as e:
        logger.warning(f'{e}\n回退到类型投影法 fallback')
        embeddings = type_based_fallback(data['pet_types'], dim=args.dim)
        method = 'type_projection_fallback'

    # 4. 保存
    save_embeddings(embeddings, data['pet_types'], args.output,
                    dim=args.dim, method=method)


if __name__ == '__main__':
    main()
