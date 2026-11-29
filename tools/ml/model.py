"""MLP 估值网络模型定义（7d 阶段 A MVP）。

实际实现效果：
- [ValueNetwork]：4 层 MLP，输入 312 维状态编码，输出 1 维胜率 logits
- 结构：312 → 256 → 128 → 64 → 1（与设计文档 §4.5 对齐）
- 训练时 forward 返回 logits（配合 BCEWithLogitsLoss，数值稳定）
- 推理时 predict_proba 返回 Sigmoid 后的概率 [0,1]
- ONNX 导出时包装 Sigmoid，直接输出概率

设计决策：
- 不在 forward 末尾接 Sigmoid，而是用 BCEWithLogitsLoss：
  原因是 BCEWithLogitsLoss 内部用 log-sum-exp trick，数值稳定性优于 Sigmoid+BCELoss，
  尤其在 logits 绝对值较大时能避免梯度消失。
- Dropout(0.2) 仅在训练时生效（eval 模式自动关闭）。
- 输入维度 312 由 StateEncoder.kTotalDimension 锁定，维度历史：
  229（7b 锁定）→ 230（Weather.thunder）→ 234（阶段I4 新增 2 负面印记）
  → 298（阶段 A：per_skill 8 维粗糙编码 → 16 维预训练技能 embedding，
  kActivePetDim 68→100）→ 312（阶段 P2：共鸣类型 one-hot 6 + 上回合动作历史 6 + 击杀威胁 2）。

前置条件（关键！）：
  实际训练前必须确认战斗引擎无 bug（伤害计算/状态处理/胜负判定）。
  若引擎存在 bug，则每回合的 HP 差异信号（标签）是错误的，
  训练出的估值网络会学到错误规律（GIGO）。
  本脚本无法检测引擎 bug，需人工验证。

分层：Python 工具层，不依赖 Dart/Flutter，仅依赖 torch + numpy。
"""

import torch
import torch.nn as nn

# 输入维度：与 packages/battle_ai/lib/src/state_encoder.dart 的
# StateEncoder.kTotalDimension 保持同步。
# 任何一方修改维度时，必须同步更新另一方并重新训练模型。
# 历史：229→230→234→298→312（阶段 A 技能 embedding 落地后实测值）。
#
# 2026-08-07 维度统一（P0）：此前 298 长期滞后于 kTotalDimension 实算 312
# （100*2+21*2+6+22*2+6*2+6+2），自对弈 CSV 表头为 319 列 = 7 元数据列 + f0..f311，
# 旧值会触发 dataset.load_csv 列数校验 raise。
#
# 兼容模式：训练脚本通过 --input-dim 参数覆盖（适配旧 234/298 维历史数据）。
INPUT_DIM = 312


class ValueNetwork(nn.Module):
    """MLP 估值网络：312 维状态编码 → 胜率。

    结构（与设计文档 §4.5 对齐）：
        Input(312) → Linear(256) + ReLU + Dropout(0.2)
                   → Linear(128) + ReLU + Dropout(0.2)
                   → Linear(64) + ReLU
                   → Linear(1)  # 输出 logits，训练用 BCEWithLogitsLoss

    用法：
        model = ValueNetwork()
        logits = model(features)          # 训练：返回 logits
        proba = model.predict_proba(features)  # 推理：返回 Sigmoid 后的概率

    ONNX 导出：导出时用 predict_proba 逻辑（含 Sigmoid），使 ONNX 模型直接输出概率。
    """

    def __init__(self, input_dim: int = INPUT_DIM):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(input_dim, 256),
            nn.ReLU(),
            nn.Dropout(0.2),
            nn.Linear(256, 128),
            nn.ReLU(),
            nn.Dropout(0.2),
            nn.Linear(128, 64),
            nn.ReLU(),
            nn.Linear(64, 1),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        """前向传播，返回 logits（未过 Sigmoid）。

        训练时配合 BCEWithLogitsLoss 使用。
        """
        return self.net(x).squeeze(-1)

    @torch.no_grad()
    def predict_proba(self, x: torch.Tensor) -> torch.Tensor:
        """推理用：返回 Sigmoid 后的胜率概率 [0, 1]。

        ONNX 导出时包装此逻辑，使导出模型直接输出概率。
        """
        return torch.sigmoid(self.forward(x))


def build_inference_model(model: ValueNetwork) -> nn.Module:
    """构建用于 ONNX 导出的推理模型（含 Sigmoid）。

    训练模型 forward 输出 logits，导出 ONNX 时需包装 Sigmoid，
    使 Dart/服务端调用时直接得到概率，无需额外处理。

    返回的模型 eval 模式下 forward 等价于 predict_proba。
    """
    model.eval()
    return _InferenceWrapper(model)


class _InferenceWrapper(nn.Module):
    """推理包装器：在 ValueNetwork 输出后接 Sigmoid。

    直接调用 model.net（不经过 forward 的 squeeze），输出 shape (N, 1)。
    原因：ONNX 的 Squeeze 算子在动态 batch 下行为异常（要求被 squeeze 的维度为 1），
    直接输出 (N, 1) 避免 Squeeze 算子，ONNX 导出更稳定。
    调用方拿到 (N, 1) 后自行 flatten。
    """

    def __init__(self, model: ValueNetwork):
        super().__init__()
        self.model = model

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # 直接调用 net，输出 (N, 1)，不 squeeze
        return torch.sigmoid(self.model.net(x))
