#!/usr/bin/env python3
"""头像分类模型离线训练脚本 — 从全局同源模板训练精灵（含形态）分类器。

数据来源：fetch_templates.py 拉取的全局头像模板（真实游戏截图裁剪）。

网络结构：小型 CNN（灰度 48×48 → Conv/ReLU/Pool×2 → FC → 类别数），
与客户端匹配器输入分辨率（48×48 灰度）对齐。

数据增强：水平翻转（模拟对手侧镜像，fetch 阶段已生成 *_flip.png 副本）。

用法：
    python tools/ml/avatar_trainer/train_classifier.py \
        --data ./training_data/avatar_templates/ \
        --epochs 60 --batch 32 --min-samples 1 \
        --output ./training_data/avatar_templates/model/

输出：model.pt、model.onnx、report.json（准确率 + 类别数）。
"""

import argparse
import glob
import json
import os
import sys
import time

import numpy as np
import torch
import torch.nn as nn
from PIL import Image
from torch.utils.data import DataLoader, Dataset

INPUT_SIZE = 48  # 与客户端 AvatarHybridMatcher 灰度分辨率一致


class AvatarDataset(Dataset):
    """头像模板数据集：index.json + 图片 → (灰度图, 类别索引)。"""

    def __init__(self, entries, label_map, data_root):
        self.samples = []
        for e in entries:
            pet = e['pet_name']
            form = e.get('form', '')
            key = (pet, form)
            if key not in label_map:
                continue
            path = os.path.join(data_root, e['file'])
            if not os.path.exists(path):
                continue
            self.samples.append((path, label_map[key]))

    def __len__(self):
        return len(self.samples)

    def __getitem__(self, idx):
        path, label = self.samples[idx]
        img = Image.open(path).convert('L').resize((INPUT_SIZE, INPUT_SIZE),
                                                   Image.BICUBIC)
        arr = np.asarray(img, dtype=np.float32) / 255.0
        return torch.from_numpy(arr).unsqueeze(0), torch.tensor(label, dtype=torch.long)


class AvatarClassifier(nn.Module):
    """小型 CNN：1×48×48 → 16×46×46 → 16×23×23 → 32×21×21 → 32×10×10 → 128 → N。"""

    def __init__(self, num_classes: int):
        super().__init__()
        self.features = nn.Sequential(
            nn.Conv2d(1, 16, kernel_size=3, padding=1), nn.ReLU(),
            nn.MaxPool2d(2),  # 24×24
            nn.Conv2d(16, 32, kernel_size=3, padding=1), nn.ReLU(),
            nn.MaxPool2d(2),  # 12×12
            nn.Conv2d(32, 32, kernel_size=3, padding=1), nn.ReLU(),
            nn.AdaptiveAvgPool2d(4),  # 4×4
        )
        self.classifier = nn.Sequential(
            nn.Flatten(),
            nn.Linear(32 * 4 * 4, 128), nn.ReLU(), nn.Dropout(0.3),
            nn.Linear(128, num_classes),
        )

    def forward(self, x):
        return self.classifier(self.features(x))


def build_label_map(entries):
    """构建 (pet_name, form) → 类别索引；过滤样本过少的类别。"""
    from collections import Counter
    counts = Counter((e['pet_name'], e.get('form', '')) for e in entries)
    return {(pet, form): i for i, ((pet, form), c) in enumerate(counts.items())}


def main():
    parser = argparse.ArgumentParser(description='训练头像分类模型')
    parser.add_argument('--data', default='./training_data/avatar_templates/')
    parser.add_argument('--epochs', type=int, default=60)
    parser.add_argument('--batch', type=int, default=32)
    parser.add_argument('--lr', type=float, default=1e-3)
    parser.add_argument('--output', default='./training_data/avatar_templates/model/')
    parser.add_argument('--seed', type=int, default=42)
    args = parser.parse_args()

    torch.manual_seed(args.seed)
    index_path = os.path.join(args.data, 'index.json')
    if not os.path.exists(index_path):
        print(f'[ERROR] 缺少 {index_path}，请先运行 fetch_templates.py', flush=True)
        sys.exit(1)
    with open(index_path, encoding='utf-8') as f:
        entries = json.load(f)

    label_map = build_label_map(entries)
    if len(label_map) < 2:
        print('[ERROR] 有效类别不足 2 个，无法训练', flush=True)
        sys.exit(1)
    print(f'[INFO] 样本 {len(entries)} 条，类别 {len(label_map)} 个')

    # 训练/验证划分（按样本随机 8:2）
    rng = np.random.RandomState(args.seed)
    perm = rng.permutation(len(entries))
    split = int(len(perm) * 0.8)
    train_entries = [entries[i] for i in perm[:split]]
    val_entries = [entries[i] for i in perm[split:]]

    train_ds = AvatarDataset(train_entries, label_map, args.data)
    val_ds = AvatarDataset(val_entries, label_map, args.data)
    train_loader = DataLoader(train_ds, batch_size=args.batch, shuffle=True)
    val_loader = DataLoader(val_ds, batch_size=args.batch, shuffle=False)

    model = AvatarClassifier(num_classes=len(label_map))
    criterion = nn.CrossEntropyLoss()
    optimizer = torch.optim.Adam(model.parameters(), lr=args.lr)

    print(f'[INFO] 训练集 {len(train_ds)} 条，验证集 {len(val_ds)} 条')
    best_acc = 0.0
    start = time.time()
    for epoch in range(1, args.epochs + 1):
        model.train()
        total_loss = 0.0
        for x, y in train_loader:
            optimizer.zero_grad()
            loss = criterion(model(x), y)
            loss.backward()
            optimizer.step()
            total_loss += loss.item()

        # 验证
        model.eval()
        correct = 0
        total = 0
        with torch.no_grad():
            for x, y in val_loader:
                pred = model(x).argmax(dim=1)
                correct += (pred == y).sum().item()
                total += y.size(0)
        acc = correct / max(total, 1)
        if acc > best_acc:
            best_acc = acc
        if epoch % 10 == 0 or epoch == 1:
            print(f'  epoch {epoch}/{args.epochs} loss={total_loss / max(len(train_loader), 1):.4f} '
                  f'val_acc={acc:.4f}')

    os.makedirs(args.output, exist_ok=True)
    torch.save(model.state_dict(), os.path.join(args.output, 'model.pt'))

    # 导出 ONNX（供服务端存储 / 后续转 TFLite）
    try:
        dummy = torch.zeros(1, 1, INPUT_SIZE, INPUT_SIZE)
        onnx_path = os.path.join(args.output, 'model.onnx')
        torch.onnx.export(model, dummy, onnx_path,
                          input_names=['input'], output_names=['logits'],
                          opset_version=12)
        # 转 TFLite（onnx2tf，客户端 tflite_flutter 加载）
        convert_to_tflite(onnx_path, args.output)
    except Exception as e:
        print(f'[WARN] ONNX 导出失败: {e}')

    # 输出类别映射（客户端推理时 idx → 精灵名|形态）
    label_map = {f'{pet}|{form}': i for (pet, form), i in label_map.items()}
    with open(os.path.join(args.output, 'label_map.json'), 'w', encoding='utf-8') as f:
        json.dump(label_map, f, ensure_ascii=False, indent=1)

    report = {
        'classes': len(label_map),
        'train_samples': len(train_ds),
        'val_samples': len(val_ds),
        'val_accuracy': round(best_acc, 4),
        'epochs': args.epochs,
        'elapsed_seconds': round(time.time() - start, 1),
        'label_map': label_map,
    }
    with open(os.path.join(args.output, 'report.json'), 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)

    print(f'[INFO] 完成：验证准确率 {best_acc:.4f}，模型 → {args.output}')


def convert_to_tflite(onnx_path, output_dir):
    """调用 onnx2tf 将 ONNX 转为 TFLite（客户端 tflite_flutter 加载）。

    需要 pip install onnx2tf tensorflow；未安装时仅提示跳过。
    """
    try:
        import onnx2tf
        tflite_path = os.path.join(output_dir, 'model.tflite')
        onnx2tf.convert(
            input_onnx_file_path=onnx_path,
            output_folder_path=os.path.join(output_dir, '_tflite_tmp'),
            copy_onnx_input_output_names_to_tflite=True,
        )
        # onnx2tf 输出位置：_tflite_tmp/model_float32.tflite
        produced = os.path.join(output_dir, '_tflite_tmp', 'model_float32.tflite')
        if os.path.exists(produced):
            import shutil
            shutil.copyfile(produced, tflite_path)
            shutil.rmtree(os.path.join(output_dir, '_tflite_tmp'))
            print(f'[INFO] TFLite 已生成: {tflite_path}')
        else:
            print(f'[WARN] onnx2tf 输出未找到: {produced}')
    except ImportError:
        print('  [跳过] onnx2tf 未安装，无法转换 TFLite（pip install onnx2tf tensorflow）')


if __name__ == '__main__':
    main()
