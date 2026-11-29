//! `PacketTap` 纯逻辑回归（ADR-181 AD-2/AD-5）。
//! 这些用例不依赖 Android / TUN：只钉死「逐包时刻、方向计数、非法包拒绝、批次阈值、丢弃可见」。

use loy_android_capture::{PacketTap, RecordOutcome, TapConfig, TapDirection};

/// 构造最小合法 IPv4 头（本层只校验版本号与长度，不算校验和）。
fn ipv4(len: usize) -> Vec<u8> {
    let mut packet = vec![0u8; len.max(20)];
    packet[0] = 0x45; // IPv4 + IHL=5
    packet[2] = ((len >> 8) & 0xFF) as u8;
    packet[3] = (len & 0xFF) as u8;
    packet
}

fn tap(max_batch_packets: usize) -> PacketTap {
    PacketTap::new(TapConfig {
        max_batch_packets,
        max_packet_len: 9216,
        // 旧用例只验证包数阈值；显式关闭时间上限，避免时间阈值改变既有断言语义。
        max_batch_delay_usec: 0,
    })
}

#[test]
fn records_direction_bytes_and_per_packet_timestamps() {
    let mut tap = tap(16);
    assert_eq!(
        tap.record(TapDirection::ClientToServer, 100, &ipv4(40)),
        RecordOutcome::Buffered
    );
    assert_eq!(
        tap.record(TapDirection::ServerToClient, 250, &ipv4(60)),
        RecordOutcome::Buffered
    );

    let batch = tap.take_batch().expect("两包应形成一批");
    assert_eq!(batch.frames.len(), 2);
    // 逐包时刻保留，不是流级首末包近似
    assert_eq!(batch.frames[0].ts_usec, 100);
    assert_eq!(batch.frames[1].ts_usec, 250);
    assert_eq!(batch.frames[0].data.len(), 40);
    assert_eq!(batch.c2s_packets, 1);
    assert_eq!(batch.s2c_packets, 1);
    assert_eq!(batch.first_ts_usec, 100);
    assert_eq!(batch.last_ts_usec, 250);

    let stats = tap.stats();
    assert_eq!(stats.read_packets, 1);
    assert_eq!(stats.write_packets, 1);
    assert_eq!(stats.read_bytes, 40);
    assert_eq!(stats.write_bytes, 60);
    assert_eq!(stats.batches, 1);
    assert_eq!(stats.delivered_packets, 2);
    assert_eq!(stats.rejected_total(), 0);
}

#[test]
fn flushes_by_time_even_below_packet_threshold() {
    let mut tap = PacketTap::new(TapConfig {
        max_batch_packets: 512,
        max_packet_len: 9216,
        max_batch_delay_usec: 100_000,
    });
    assert_eq!(
        tap.record(TapDirection::ClientToServer, 1_000_000, &ipv4(40)),
        RecordOutcome::Buffered
    );
    assert_eq!(
        tap.record(TapDirection::ServerToClient, 1_050_000, &ipv4(40)),
        RecordOutcome::Buffered
    );
    // 首包后 100ms 到达 ⇒ 即使只有 3 包也必须交给消费侧（否则 512 包阈值会压 12s+）。
    assert_eq!(
        tap.record(TapDirection::ClientToServer, 1_100_000, &ipv4(40)),
        RecordOutcome::FlushNow
    );
    let batch = tap.take_batch().expect("时间阈值应触发批次");
    assert_eq!(batch.frames.len(), 3);
    assert_eq!(batch.first_ts_usec, 1_000_000);
    assert_eq!(batch.last_ts_usec, 1_100_000);
}

#[test]
fn accepts_ipv6_and_rejects_runt_and_oversize_without_queueing() {
    let mut tap = tap(16);

    // IPv6（版本号 6，40B 固定头）——2026-10-26 起双栈，应入批而非拒绝。
    let mut ipv6 = vec![0u8; 40];
    ipv6[0] = 0x60;
    assert_eq!(
        tap.record(TapDirection::ClientToServer, 1, &ipv6),
        RecordOutcome::Buffered
    );

    // 空包 / 截断（< 20B）
    tap.record(TapDirection::ClientToServer, 2, &[]);
    tap.record(TapDirection::ClientToServer, 3, &[0x45, 0, 0]);

    // 超长
    let mut huge = ipv4(9217);
    huge[0] = 0x45;
    tap.record(TapDirection::ClientToServer, 4, &huge);

    let batch = tap.take_batch().expect("IPv6 合法包应入批");
    assert_eq!(batch.frames.len(), 1);
    assert_eq!(batch.frames[0].data[0] >> 4, 6);
    let stats = tap.stats();
    assert_eq!(stats.ipv6, 1);
    assert_eq!(stats.non_ipv4, 0);
    assert_eq!(stats.runts, 2);
    assert_eq!(stats.oversize, 1);
    assert_eq!(stats.queued_packets, 1);
    assert_eq!(stats.rejected_total(), 3);
}

#[test]
fn flushes_at_threshold_and_keeps_order() {
    let mut tap = tap(3);
    assert_eq!(
        tap.record(TapDirection::ClientToServer, 10, &ipv4(20)),
        RecordOutcome::Buffered
    );
    assert_eq!(
        tap.record(TapDirection::ClientToServer, 11, &ipv4(20)),
        RecordOutcome::Buffered
    );
    assert_eq!(
        tap.record(TapDirection::ServerToClient, 12, &ipv4(20)),
        RecordOutcome::FlushNow
    );

    let batch = tap.take_batch().expect("达到阈值应成批");
    let timestamps: Vec<u64> = batch.frames.iter().map(|frame| frame.ts_usec).collect();
    assert_eq!(timestamps, vec![10, 11, 12]);
    assert_eq!(batch.c2s_packets, 2);
    assert_eq!(batch.s2c_packets, 1);
    assert!(tap.take_batch().is_none(), "取走后不得重复交出");
}

#[test]
fn clock_regression_is_clamped_and_counted() {
    let mut tap = tap(16);
    tap.record(TapDirection::ClientToServer, 500, &ipv4(20));
    tap.record(TapDirection::ClientToServer, 100, &ipv4(20));

    let batch = tap.take_batch().expect("两包应成批");
    assert_eq!(batch.frames[0].ts_usec, 500);
    assert_eq!(batch.frames[1].ts_usec, 500, "回退时刻钳到上一包");
    assert_eq!(tap.stats().clock_regressions, 1);
}

#[test]
fn dropped_batches_are_accounted_not_silent() {
    let mut tap = tap(16);
    tap.record(TapDirection::ClientToServer, 1, &ipv4(20));
    let batch = tap.take_batch().expect("一包成批");
    // 模拟投递通道满：调用方拿到 false 后必须记账
    tap.note_dropped(batch.frames.len() as u64);

    let stats = tap.stats();
    assert_eq!(stats.dropped_packets, 1);
    assert_eq!(stats.rejected_total(), 1);
    assert_eq!(stats.delivered_packets, 1, "交出计数与丢弃计数互不影响");
}

#[test]
fn samples_capture_first_packet_endpoints() {
    let mut tap = tap(16);
    let mut packet = ipv4(40);
    packet[9] = 6; // TCP
    packet[12..16].copy_from_slice(&[10, 10, 0, 2]);
    packet[16..20].copy_from_slice(&[1, 2, 3, 4]);
    packet[20..22].copy_from_slice(&8195u16.to_be_bytes());
    packet[22..24].copy_from_slice(&1000u16.to_be_bytes());
    packet[32] = 0x50; // TCP data offset=5（sample 走严格 parse_tcp）
    tap.record(TapDirection::ClientToServer, 1, &packet);

    let sample = tap.stats().sample_c2s.expect("首包样例应被记录");
    assert_eq!(sample.0, std::net::IpAddr::V4(std::net::Ipv4Addr::new(10, 10, 0, 2)));
    assert_eq!(sample.1, std::net::IpAddr::V4(std::net::Ipv4Addr::new(1, 2, 3, 4)));
    assert_eq!(sample.2, 8195);
    assert_eq!(sample.3, 1000);
    assert!(tap.stats().sample_s2c.is_none(), "未收到 s2c 时不得伪造");
}

#[test]
fn pending_len_tracks_unflushed_packets() {
    let mut tap = tap(16);
    assert_eq!(tap.pending_len(), 0);
    tap.record(TapDirection::ClientToServer, 1, &ipv4(20));
    assert_eq!(tap.pending_len(), 1);
    tap.take_batch();
    assert_eq!(tap.pending_len(), 0);
}
