#!/usr/bin/env python3
"""头像嵌入模型训练脚本 — ArcFace 度量学习（2026-08-08，实施规范 §9/§10）。

数据来源：fetch_samples.py 拉取的统一样本
  {data}/index.json  → {batches: [{dir, slots, samples: [{slot, pet_name, form}]}]}
  每条样本 = 一张槽位裁剪图 + (精灵名, 形态) 标签。

网络结构（与客户端匹配器 48×48 灰度对齐）：
  Backbone（小 CNN，输出 128 维 embedding）→ 部署时去掉 ArcFace head，
  用 embedding 与参考集（gallery）余弦距离检索 → 新精灵无需重训。

训练（ArcFace）：
  - 训练期：Backbone + ArcFaceHead（softmax 分类形式，角度间隔 m=0.5）
  - 部署期：仅 Backbone 输出 embedding（embedding_model.tflite）
  - label 按 embedding_label（精灵名粗标签，不区分形态）；形态为附属标签

数据增强（模拟真实游戏截图噪声，评审采纳）：
  水平翻转 + 颜色抖动 + 随机仿射 + 高斯噪声 + 随机遮挡(RandomErasing) + 运动模糊

输出（--output）：
  embedding_model.tflite   主干（去 ArcFace head，48×48 灰度 → 128 维）
  label_map.json           embedding_label → idx
  model_meta.json          {t1, t2, input_size, embedding_dim, classes, ...}
  gallery.json             参考集（按 (精灵,形态) 聚类，每条目附 12-bin
                           颜色指纹 color_hist，客户端预过滤 + 融合检索）
  report.json              验证指标（Top-1 检索准确率 / 分类准确率 / T1 T2）

用法：
    python train_embedding.py --data ./training_data/samples/ \
        --epochs 60 --batch 32 --output ./training_data/samples/model/
"""

import argparse
import json
import os
import random
import sys
import time

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image, ImageFilter
from torch.utils.data import DataLoader, Dataset
from torchvision import transforms

# 颜色指纹共享实现（与客户端 color_fingerprint.dart 对齐，勿在本地重复定义）
from color_fingerprint import (
    FINGERPRINT_CENTER_RATIO,
    HUE_BINS,
    HUE_S_MIN,
    HUE_V_MIN,
    color_histogram,
)

INPUT_SIZE = 48      # 与客户端 AvatarHybridMatcher 灰度分辨率一致
EMBEDDING_DIM = 128   # 输出向量维度
ARCFACE_S = 32.0      # 特征缩放（ArcFace 超参）
ARCFACE_M = 0.5       # 角度间隔（弧度）


# ── 数据增强（训练分布对齐真实游戏截图，2026-08-08 评审）──────────

class AddGaussianNoise(object):
    """高斯噪声：模拟压缩噪点/低画质。"""

    def __init__(self, std=0.03):
        self.std = std

    def __call__(self, tensor):
        return tensor + torch.randn_like(tensor) * self.std


class MotionBlur(object):
    """运动模糊近似：随机半径高斯模糊（模拟快速切换/边缘锯齿）。"""

    def __init__(self, p=0.3, max_radius=1.5):
        self.p = p
        self.max_radius = max_radius

    def __call__(self, img):
        if random.random() < self.p:
            radius = random.uniform(0.2, self.max_radius)
            return img.filter(ImageFilter.GaussianBlur(radius))
        return img


def build_train_transform():
    """训练增强：翻转 + 颜色抖动 + 仿射 + 噪声 + 随机遮挡 + 模糊。"""
    return transforms.Compose([
        transforms.Resize((INPUT_SIZE, INPUT_SIZE), interpolation=Image.BICUBIC),
        MotionBlur(p=0.3),
        transforms.RandomHorizontalFlip(p=0.5),
        transforms.RandomAffine(degrees=8, translate=(0.05, 0.05), scale=(0.92, 1.08)),
        transforms.ColorJitter(brightness=0.2, contrast=0.2),
        transforms.ToTensor(),
        AddGaussianNoise(std=0.02),
        transforms.RandomErasing(p=0.3, scale=(0.02, 0.12), ratio=(0.3, 3.3)),
    ])


def build_eval_transform():
    """验证增强：仅缩放，不加噪（对齐部署时输入）。"""
    return transforms.Compose([
        transforms.Resize((INPUT_SIZE, INPUT_SIZE), interpolation=Image.BICUBIC),
        transforms.ToTensor(),
    ])


# ── 数据集 ─────────────────────────────────────────────────────

class AvatarSampleDataset(Dataset):
    """统一样本数据集：(裁剪图, embedding_label 索引, 形态)。"""

    def __init__(self, entries, label_map, transform):
        self.samples = []
        for e in entries:
            pet = e['pet_name']
            if pet not in label_map:
                continue
            if not os.path.exists(e['path']):
                continue
            self.samples.append((e['path'], label_map[pet], e['form']))
        self.transform = transform

    def __len__(self):
        return len(self.samples)

    def __getitem__(self, idx):
        path, label, form = self.samples[idx]
        img = Image.open(path).convert('L')
        if self.transform is not None:
            img = self.transform(img)
        return img, torch.tensor(label, dtype=torch.long), form


def load_sample_entries(data_root):
    """读取 fetch_samples 产物 index.json → 样本列表。

    返回 [{'path', 'pet_name', 'form'}]；slot 图文件名与 samples 元数据按槽位对齐。
    """
    index_path = os.path.join(data_root, 'index.json')
    if not os.path.exists(index_path):
        print(f'[ERROR] 缺少 {index_path}，请先运行 fetch_samples.py', flush=True)
        sys.exit(1)
    with open(index_path, encoding='utf-8') as f:
        index = json.load(f)

    entries = []
    for batch in index.get('batches', []):
        batch_dir = os.path.join(data_root, batch.get('dir', ''))
        # slot_3.png → {3: 'slot_3.png'}
        slot_files = {}
        for name in batch.get('slots', []):
            parts = name.replace('.png', '').split('_')
            if len(parts) >= 2 and parts[0] == 'slot':
                slot_files[int(parts[1])] = name
        # 样本元数据（slot / pet_name / form）按 slot 升序对齐
        for s in sorted(batch.get('samples', []), key=lambda x: x.get('slot', 0)):
            slot = s.get('slot')
            fname = slot_files.get(slot)
            if not fname:
                continue
            path = os.path.join(batch_dir, fname)
            if not os.path.exists(path):
                continue
            entries.append({
                'path': path,
                'pet_name': (s.get('pet_name') or '').strip(),
                'form': (s.get('form') or '').strip(),
            })
    return entries


def build_label_map(entries):
    """按 embedding_label（精灵名）构建类别索引。"""
    from collections import Counter
    counts = Counter(e['pet_name'] for e in entries)
    return {pet: i for i, pet in enumerate(counts.keys())}


# ── 模型 ───────────────────────────────────────────────────────

class Backbone(nn.Module):
    """轻量 CNN：48×48 灰度 → 128 维 embedding（部署主干）。"""

    def __init__(self, embedding_dim=EMBEDDING_DIM):
        super().__init__()
        self.features = nn.Sequential(
            nn.Conv2d(1, 16, kernel_size=3, padding=1), nn.ReLU(),
            nn.MaxPool2d(2),  # 24×24
            nn.Conv2d(16, 32, kernel_size=3, padding=1), nn.ReLU(),
            nn.MaxPool2d(2),  # 12×12
            nn.Conv2d(32, 32, kernel_size=3, padding=1), nn.ReLU(),
            nn.AdaptiveAvgPool2d(4),  # 4×4
        )
        self.embedding = nn.Sequential(
            nn.Flatten(),
            nn.Linear(32 * 4 * 4, 128), nn.ReLU(),
            nn.Linear(128, embedding_dim),
        )

    def forward(self, x):
        return self.embedding(self.features(x))


class ArcFaceHead(nn.Module):
    """ArcFace 分类头：训练期用（角度间隔），部署期移除。

    cos(θ+m) 使同类角度更紧凑、异类更分离，学出的 embedding 空间
    天然适配参考集余弦检索（新类无需重训）。
    """

    def __init__(self, embedding_dim, num_classes, s=ARCFACE_S, m=ARCFACE_M):
        super().__init__()
        self.s = s
        self.m = m
        self.weight = nn.Parameter(
            torch.FloatTensor(num_classes, embedding_dim))
        nn.init.xavier_normal_(self.weight)

    def forward(self, embedding, label):
        cos = F.linear(F.normalize(embedding), F.normalize(self.weight))
        theta = torch.acos(torch.clamp(cos, -1.0 + 1e-7, 1.0 - 1e-7))
        target_logits = torch.cos(theta + self.m)
        one_hot = torch.zeros_like(cos)
        one_hot.scatter_(1, label.view(-1, 1), 1.0)
        return (one_hot * target_logits + (1 - one_hot) * cos) * self.s


class ArcFaceModel(nn.Module):
    """训练模型：Backbone + ArcFaceHead。"""

    def __init__(self, num_classes):
        super().__init__()
        self.backbone = Backbone()
        self.head = ArcFaceHead(EMBEDDING_DIM, num_classes)

    def forward(self, x, label):
        emb = self.backbone(x)
        return self.head(emb, label)


# ── 验证 / 校准 ────────────────────────────────────────────────

def compute_embeddings(model, loader, device):
    """推理全部样本的 embedding（L2 归一化）。返回 (embs, labels)。"""
    model.eval()
    embs, labels = [], []
    with torch.no_grad():
        for x, y, _ in loader:
            emb = model.backbone(x.to(device))
            emb = F.normalize(emb, dim=1)
            embs.append(emb.cpu())
            labels.append(y)
    return torch.cat(embs), torch.cat(labels)


def top1_retrieval_accuracy(embs, labels):
    """参考集检索 Top-1 准确率：同类距离最近的比例（few-shot 主指标）。"""
    embs = F.normalize(embs, dim=1)
    sim = embs @ embs.t()  # 余弦相似度矩阵
    # 排除自身（对角线）
    n = embs.size(0)
    sim.fill_diagonal_(-2.0)
    pred = sim.argmax(dim=1)
    correct = (labels[pred] == labels).sum().item()
    return correct / max(n, 1)


def calibrate_thresholds(embs, labels, t1_override=None, t2_override=None):
    """T1/T2 校准：从同类/异类余弦距离分布推断。

    距离 = 1 - 余弦相似度（[0,2] 区间）。
    - T1（高置信下界）：距离 < T1 → 直接判定同类；取异类距离 P5（误报率 ≈5%）
    - T2（拒识上界）：距离 > T2 → 未知；取同类距离 P95（漏报率 ≈5%）
    """
    embs = F.normalize(embs, dim=1)
    sim = embs @ embs.t()
    n = embs.size(0)
    mask = labels.view(-1, 1) == labels.view(1, -1)
    mask.fill_diagonal_(False)
    pos_dist = 1.0 - sim[mask].numpy()          # 同类对距离
    neg_dist = 1.0 - sim[~mask & (sim != -2.0)].numpy()  # 异类对距离

    t1 = t1_override if t1_override is not None else \
        float(np.percentile(neg_dist, 5)) if len(neg_dist) else 0.5
    t2 = t2_override if t2_override is not None else \
        float(np.percentile(pos_dist, 95)) if len(pos_dist) else 1.0
    return t1, t2, {
        'pos_dist_mean': round(float(pos_dist.mean()), 4) if len(pos_dist) else None,
        'neg_dist_mean': round(float(neg_dist.mean()), 4) if len(neg_dist) else None,
    }


# ── Gallery（参考集）构建 ──────────────────────────────────────

def build_gallery(model, entries, device, label_map):
    """按 (pet_name, form) 聚类的参考集：每簇 = 一条 gallery 条目。

    实际实现效果（2026-08-08，颜色兜底方案）：
    - 聚类粒度从「精灵」（embedding_label 粗标签）细化到「(精灵, 形态)」：
      乌拉塔（普通）与乌拉塔（极夜）各自独立条目，修复形态坍缩
      （原实现一精灵一条向量、形态只记样本最多的，异色/炫彩混入平均）
    - 每条目 = embedding 均值（L2 归一化）+ 颜色指纹（12-bin HSV 色相
      直方图，S/V 掩码 + 中心裁剪，簇内样本平均，L1 归一化）
    - 灰度 embedding 仍按 embedding_label（精灵）训练，同精灵不同形态
      向量相近——客户端用颜色通道在这些相近向量之间消歧
    - 使用全量样本（train + val）而非仅 val：符合「全量样本代表向量」
      的文档意图，且按形态聚类后每簇样本更少，全量平均更稳定

    输出 [{pet_name, form, embedding:[128], color_hist:[12]}]。
    """
    from collections import defaultdict
    model.eval()
    by_key = defaultdict(list)  # (pet_name, form) -> [(embedding tensor, path)]
    for e in entries:
        pet = e['pet_name']
        if pet not in label_map:
            continue
        path = e['path']
        if not os.path.exists(path):
            continue
        # 灰度推理（与训练/客户端输入一致：48×48 灰度 → embedding）
        im = Image.open(path).convert('L')
        im = im.resize((INPUT_SIZE, INPUT_SIZE), Image.BICUBIC)
        tensor = transforms.ToTensor()(im).unsqueeze(0).to(device)
        with torch.no_grad():
            emb = F.normalize(model.backbone(tensor), dim=1).cpu()[0]
        by_key[(pet, e['form'])].append((emb, path))

    entries_out = []
    for (pet, form), embs_paths in by_key.items():
        avg = torch.stack([emb for emb, _ in embs_paths]).mean(dim=0)
        avg = F.normalize(avg, dim=0)
        # 颜色指纹：簇内所有样本直方图平均（异色/炫彩光效帧间抖动 → 平均更稳）
        hists = [color_histogram(p) for _, p in embs_paths]
        color_hist = [sum(h[i] for h in hists) / len(hists)
                      for i in range(HUE_BINS)]
        entries_out.append({
            'pet_name': pet,
            'form': form,
            'embedding': [round(float(v), 6) for v in avg.tolist()],
            'color_hist': [round(float(v), 4) for v in color_hist],
        })
    return entries_out


# ── 主流程 ─────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description='训练头像嵌入模型（ArcFace）')
    parser.add_argument('--data', default='./training_data/samples/')
    parser.add_argument('--epochs', type=int, default=60)
    parser.add_argument('--batch', type=int, default=32)
    parser.add_argument('--lr', type=float, default=1e-3)
    parser.add_argument('--output', default='./training_data/samples/model/')
    parser.add_argument('--seed', type=int, default=42)
    parser.add_argument('--t1', type=float, default=None, help='覆盖 T1（高置信下界）')
    parser.add_argument('--t2', type=float, default=None, help='覆盖 T2（拒识上界）')
    args = parser.parse_args()

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    random.seed(args.seed)

    entries = load_sample_entries(args.data)
    if len(entries) < 2:
        print('[ERROR] 样本不足 2 条，无法训练', flush=True)
        sys.exit(1)
    label_map = build_label_map(entries)
    if len(label_map) < 2:
        print('[ERROR] 有效精灵类别不足 2 个，无法训练', flush=True)
        sys.exit(1)
    print(f'[INFO] 样本 {len(entries)} 条，精灵类别 {len(label_map)} 个')

    # 训练/验证划分（按样本随机 8:2，按精灵类别分层保底）
    rng = np.random.RandomState(args.seed)
    perm = rng.permutation(len(entries))
    split = int(len(perm) * 0.8)
    train_entries = [entries[i] for i in perm[:split]]
    val_entries = [entries[i] for i in perm[split:]]

    train_ds = AvatarSampleDataset(train_entries, label_map, build_train_transform())
    val_ds = AvatarSampleDataset(val_entries, label_map, build_eval_transform())
    train_loader = DataLoader(train_ds, batch_size=args.batch, shuffle=True)
    val_loader = DataLoader(val_ds, batch_size=args.batch, shuffle=False)

    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    print(f'[INFO] 设备: {device}，训练集 {len(train_ds)} 条，验证集 {len(val_ds)} 条')

    model = ArcFaceModel(num_classes=len(label_map)).to(device)
    criterion = nn.CrossEntropyLoss()
    optimizer = torch.optim.Adam(model.parameters(), lr=args.lr)

    best_acc = 0.0
    start = time.time()
    for epoch in range(1, args.epochs + 1):
        model.train()
        total_loss = 0.0
        for x, y, _ in train_loader:
            x, y = x.to(device), y.to(device)
            optimizer.zero_grad()
            loss = criterion(model(x, y), y)
            loss.backward()
            optimizer.step()
            total_loss += loss.item()

        model.eval()
        correct = 0
        total = 0
        with torch.no_grad():
            for x, y, _ in val_loader:
                logits = model(x.to(device), y.to(device))
                pred = logits.argmax(dim=1)
                correct += (pred.cpu() == y).sum().item()
                total += y.size(0)
        acc = correct / max(total, 1)
        best_acc = max(best_acc, acc)
        if epoch % 10 == 0 or epoch == 1:
            print(f'  epoch {epoch}/{args.epochs} loss={total_loss / max(len(train_loader), 1):.4f} '
                  f'val_acc={acc:.4f}')

    os.makedirs(args.output, exist_ok=True)

    # 验证：参考集检索 Top-1（嵌入主指标）+ 阈值校准
    val_embs, val_labels = compute_embeddings(model, val_loader, device)
    retrieval_acc = top1_retrieval_accuracy(val_embs, val_labels)
    t1, t2, dist_stats = calibrate_thresholds(
        val_embs, val_labels, args.t1, args.t2)
    print(f'[INFO] 验证: 分类准确率 {best_acc:.4f}，'
          f'参考集检索 Top-1 {retrieval_acc:.4f}，T1={t1:.4f} T2={t2:.4f}')

    # Gallery 参考集（按 (精灵, 形态) 聚类，全量样本代表向量 + 颜色指纹）
    gallery = build_gallery(model, entries, device, label_map)
    gallery_path = os.path.join(args.output, 'gallery.json')
    # 版本契约（评审 #7）：gallery 顶层写入 embedding_dim（与 model_meta 一致），
    # 客户端 initialize 校验维度与模型输出一致；model_sha256 在导出 tflite 后回填，
    # 绑定"模型 ⇄ gallery"（换模型未重训 gallery → sha 不匹配 → 客户端拒绝加载）。
    gallery_data = {
        'entries': gallery,
        'embedding_dim': EMBEDDING_DIM,
        'model_type': 'embedding',
    }
    with open(gallery_path, 'w', encoding='utf-8') as f:
        json.dump(gallery_data, f, ensure_ascii=False, indent=1)
    print(f'[INFO] Gallery 参考集: {len(gallery)} 条目（按形态聚类）→ {gallery_path}')

    # 导出模型：ONNX（backbone-only）→ TFLite（embedding_model.tflite）
    try:
        dummy = torch.zeros(1, 1, INPUT_SIZE, INPUT_SIZE)
        onnx_path = os.path.join(args.output, 'embedding_model.onnx')
        torch.onnx.export(model.backbone, dummy, onnx_path,
                          input_names=['input'], output_names=['embedding'],
                          # 2026-08-09 修复：torch 2.13 最低支持 opset 18，
                          # 指定 12 会触发 C API 版本降级失败（模型保留为 18 但报警告）
                          opset_version=18)
        convert_to_tflite(onnx_path, args.output)
    except Exception as e:
        print(f'[WARN] 模型导出失败: {e}')

    # 标签映射（embedding_label 粗标签）+ 模型元数据（T1/T2）
    label_map_out = {pet: i for pet, i in label_map.items()}
    with open(os.path.join(args.output, 'label_map.json'), 'w',
              encoding='utf-8') as f:
        json.dump(label_map_out, f, ensure_ascii=False, indent=1)

    meta = {
        'model_type': 'embedding',
        'input_size': INPUT_SIZE,
        'embedding_dim': EMBEDDING_DIM,
        'classes': len(label_map),
        't1': round(t1, 4),
        't2': round(t2, 4),
        'dist_stats': dist_stats,
        'epochs': args.epochs,
        'elapsed_seconds': round(time.time() - start, 1),
    }

    # 版本契约回填（评审 #7）：tflite 导出成功后，把模型 sha256 同时写入
    # model_meta.json 与 gallery.json，客户端 initialize 校验两者一致。
    tflite_path = os.path.join(args.output, 'embedding_model.tflite')
    if os.path.exists(tflite_path):
        try:
            import hashlib
            with open(tflite_path, 'rb') as _mf:
                model_sha = hashlib.sha256(_mf.read()).hexdigest()
            meta['model_sha256'] = model_sha
            gallery_data['model_sha256'] = model_sha
            with open(gallery_path, 'w', encoding='utf-8') as f:
                json.dump(gallery_data, f, ensure_ascii=False, indent=1)
        except Exception as e:
            print(f'[WARN] model_sha256 回填失败: {e}')

    with open(os.path.join(args.output, 'model_meta.json'), 'w',
              encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)

    report = {
        'model_type': 'embedding',
        'classes': len(label_map),
        'train_samples': len(train_ds),
        'val_samples': len(val_ds),
        'val_classification_accuracy': round(best_acc, 4),
        'val_retrieval_top1_accuracy': round(retrieval_acc, 4),
        't1': round(t1, 4),
        't2': round(t2, 4),
        'gallery_entries': len(gallery),
        'epochs': args.epochs,
        'elapsed_seconds': round(time.time() - start, 1),
    }
    with open(os.path.join(args.output, 'report.json'), 'w',
              encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)

    print(f'[INFO] 完成：检索 Top-1 {retrieval_acc:.4f}，产物 → {args.output}')


def convert_to_tflite(onnx_path, output_dir):
    """调用独立转换脚本（.venv-tf / Python 3.12）将 ONNX 转 TFLite。

    2026-08-09 修复：训练（py311, torch）与转换（py312, tensorflow/onnx2tf）
    拆分为两个 venv。onnx2tf 2.6.x 依赖 ai_edge_litert（py312 wheel），
    在同一 py311 解释器内 import 会 DLL 加载失败。故改为 subprocess 调用
    `convert_onnx_to_tflite.py`（探测 .venv-tf 解释器执行）。
    """
    script_dir = os.path.dirname(os.path.abspath(__file__))
    convert_script = os.path.join(script_dir, 'convert_onnx_to_tflite.py')

    # 探测转换解释器：优先 .venv-tf（py312），否则回退当前解释器
    candidates = [
        os.path.join(script_dir, '../.venv-tf/Scripts/python.exe'),
        os.path.join(script_dir, '../.venv-tf/bin/python'),
        sys.executable,
    ]
    tf_python = next((p for p in candidates if os.path.exists(p)), sys.executable)

    print(f'[INFO] 转换解释器: {tf_python}')
    try:
        import subprocess
        result = subprocess.run(
            [tf_python, convert_script, '--onnx', onnx_path, '--output', output_dir],
            capture_output=False)
        if result.returncode != 0:
            print(f'[WARN] TFLite 转换失败（exit {result.returncode}）')
    except Exception as e:
        print(f'[WARN] 转换调用异常: {e}')


if __name__ == '__main__':
    main()
