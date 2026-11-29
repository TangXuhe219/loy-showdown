"""ADR-184 P0：ML 数据批次引擎指纹闸（无 torch 依赖，便于独立测试）。

为什么需要：编码器版本/维度未随本次引擎语义变更而改变，旧批与旧模型仅靠维度
无法识别。teacher/cell 批次必须带 `engine_rule_hash`（battle-core/damage-core
源码指纹），否则训练侧默认拒绝；`--allow-pre-fix` 仅用于显式 baseline。
"""

import logging

logger = logging.getLogger('engine_guard')


def require_engine_rule_hash(manifest, allow_pre_fix, kind, expected_schema):
    """校验批次 manifest 的引擎指纹/schema，返回 engine_rule_hash。

    缺指纹或 schema 不符时抛 SystemExit；`allow_pre_fix=True` 放行并告警，
    返回空串表示 pre-fix baseline。
    """
    engine_rule_hash = str(manifest.get('engine_rule_hash', '') or '')
    schema_version = manifest.get('schema_version', 'unknown')
    if not engine_rule_hash:
        if not allow_pre_fix:
            raise SystemExit(
                f'{kind} 批次缺少 engine_rule_hash（旧 schema {schema_version}，'
                '无法证明与当前引擎同源）。请用修复后的 self-play 重生成到新目录；'
                '如仅作 baseline 对照，加 --allow-pre-fix。'
            )
        logger.warning('%s 批次无 engine_rule_hash：按 --allow-pre-fix 作为 pre-fix baseline 使用', kind)
    if schema_version != expected_schema and not allow_pre_fix:
        raise SystemExit(
            f'{kind} schema={schema_version}（期望 {expected_schema}）。'
            '新引擎数据请用修复后的 self-play 重生成；旧批仅可加 --allow-pre-fix 作 baseline。'
        )
    return engine_rule_hash


def assert_rule_hash_matches(batch_hash, current_hash, allow_mismatch, kind):
    """批次指纹 vs 当前源码指纹等值校验（ADR-184 防混训）。

    `current_hash` = 当前源码 `engine_source_hash()`（self-play
    `--print-engine-rule-hash` 打印）。不一致且未显式 `allow_mismatch` 时拒绝——
    伤害公式/引擎语义变更后，旧指纹批不得训进新引擎。
    """
    batch_hash = str(batch_hash or '')
    current_hash = str(current_hash or '')
    if not current_hash or current_hash == 'unreadable':
        logger.warning('%s 当前源码指纹不可读（跳过等值校验；发布二进制环境无法读源码树）', kind)
        return
    if batch_hash != current_hash:
        if not allow_mismatch:
            raise SystemExit(
                f'{kind} 批次 engine_rule_hash={batch_hash} ≠ 当前源码 {current_hash}。'
                '引擎已变更（如伤害公式 v2）时旧批不得训练；确要训练旧批加 --allow-rule-mismatch。'
            )
        logger.warning('%s 批次指纹 %s ≠ 当前 %s（--allow-rule-mismatch 放行）', kind, batch_hash, current_hash)
