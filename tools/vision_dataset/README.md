# 视觉训练数据集 v1（ADR-200）

把 NAS 原始样本 `samples/<source>/dt=...` 归一成按 **类别 × 平台 × 标签等级** 分好的训练材料。

## 目录

```text
datasets/vision/v1/
  manifest.json        # 计数/缺口/bundle 哈希
  labels.jsonl         # 单图记录
  matches.jsonl        # 单局 roster（仅 avatar_truth）
  bundles/
    starter_avatar/{android,windows}.zip
    battle_onfield_avatar/{android,windows}.zip
    battle_bench_avatar/{android,windows}.zip
```

每个 bundle 内含 `images/` + `index.jsonl`；`exact_set` 的单图没有 `label_pet/label_form`，身份在 `matches.jsonl.roster_by_side`。

## 构建（服务器）

```bash
# 生产 timer 已启用：loy-vision-dataset.timer（每 6h）
sudo systemctl start loy-vision-dataset.service
journalctl -u loy-vision-dataset -n 60 --no-pager
```

手动/离线：

```bash
# 服务器（读 NAS）
python3 tools/vision_dataset/build_vision_dataset.py --out /tmp/vision_v1 --upload

# 离线（已下载的 samples 目录）
python3 tools/vision_dataset/build_vision_dataset.py \
  --samples-root ./samples --out ./vision_v1
```

## 拉取

```bash
# 全量（默认经服务器 SSH → NAS）
python tools/vision_dataset/pull_vision_dataset.py --out ./vision_v1

# 只拉首发 Windows
python tools/vision_dataset/pull_vision_dataset.py \
  --out ./vision_v1 --category starter_avatar --platform windows
```

凭据只从环境变量读取：`LOY_SERVER_HOST` / `LOY_SERVER_PORT` / `LOY_SERVER_USER` /
`LOY_SERVER_PASS` 或 `LOY_SERVER_KEY`。首次使用需把服务器 host key 写入 `~/.ssh/known_hosts`
（`ssh-keyscan -p <port> <host> >> ~/.ssh/known_hosts`）。

## 纪律

- 原始 `samples/` 是唯一审计源；`datasets/vision/v1` 可重建。
- 历史 `training_roi` 中 JPEG <2000B 的过场/纯色帧会被过滤，数量见 `manifest.quality_filters`；该阈值只作用于 unlabeled 补充素材，不作用于 exact_set。
- `unlabeled` 不得当主监督；`supplementary/unlabeled` 只作域适应/预训练。
- `exact_set` 是集合级约束，单图身份未知；禁止把 matcher top1 写回标签（L1-019）。
- 缺口以 `manifest.gaps` 为准：Windows 首发 exact_set、Windows corrected 未落 NAS、敌方背包不可见。
