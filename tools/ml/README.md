# `tools/ml` —— 训练与评测方法的公开部分

这里**只公开方法与流程代码**，目的是让训练做法可复现、可讨论、可改进；不随仓库分发的东西如下：

| 不公开 | 说明 |
|---|---|
| 训练数据 / 标注 / 样本集 | 含游戏画面与对局派生数据，可能涉及第三方权利 |
| 模型权重（`.onnx` / `.pt` / `.pth` / `.tflite`） | 训练产物，不随源码分发 |
| `MODEL_CARD` | 模型卡描述训练数据构成与指标，与权重同属不公开范围 |
| 评测基准（benchmark 集、逐例结果） | 防止用基准反推数据分布 |

上述内容不随仓库分发：如需复现，请自备数据与算力。

## 许可提示

根目录 [`LICENSE`](../../LICENSE)（BSL 1.1）与 [`LICENSE-ADDENDUM.md`](../../LICENSE-ADDENDUM.md) 一并适用：
**禁止**使用本仓库的代码、文档、数据或输出训练 / 蒸馏与该项目构成竞争的模型。提交贡献不受此限。

## 目录导览

| 路径 | 作用 |
|---|---|
| `avatar_trainer/` | 头像/图标分类与嵌入训练流水线（含合成样本、指纹常量生成） |
| `calibration/` | 标定批次打包、拉样、台账 |
| `train_*.py` | 价值网 / 策略网 / 教师-学生蒸馏 / 技能与物种嵌入 |
| `eval_*.py` / `evaluate*.py` | 评测脚本（基准数据不随仓） |
| `export_*onnx.py` | 导出为 ONNX / TFLite |
| `dataset.py` / `model.py` | 数据集与模型定义 |
| `belief_features.py` | 信念摘要训练特征编码（`belief_feature_v1`：catalog 固定键序、缩放分组、mask 校验；ADR-503） |
| `build_belief_imitation_samples.py` | 双视角信念语料 → 模仿学习数据集（观测口径防泄漏、数据侧 input_complete 代理闸、`human_clone_split_v1` 切分；ADR-503） |
| `train_belief_imitation.py` | 信念特征模仿训练冒烟（base / +belief_dynamic / +belief_all 对照 + McNemar/按局聚类 bootstrap；ADR-503） |
| `build_decision_trace_v1.py` / `verify_decision_trace.py` | 实时决策样本+overlay → `decision_trace/v1`（B 轨 B0；ADR-530）与 schema/隐私校验 |
| `analyze_decision_trace.py` | `decision_trace/v1` + `counterfactual_review/v1` 批量聚合：分歧簇/regret/谓词关联/候选假设（仅假设不验证；`decision_trace_analysis/v1`） |
| `export_decision_traces.py` | 服务端/NAS 决策上传归档 → 去重合并的 `decision_samples.jsonl` + `decision_trace_overlays.jsonl` + `manifest.json`（喂 `build_decision_trace_v1.py`；晚到 overlay 与旧样本按内容 sha256 去重合并） |

## 运行预期

脚本默认从仓外路径读取数据与权重（见各脚本 `--data` / `--weights` 参数）。
数据缺失时脚本会**显式报错**，不会静默用内置近似数据顶替（与项目 L1-019 口径一致）。
