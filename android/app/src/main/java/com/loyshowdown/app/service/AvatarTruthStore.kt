package com.loyshowdown.app.service

import android.graphics.Bitmap
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * 头像真值采集与单局配对（ADR-188 P0）。
 *
 * 实际实现效果：
 * 1. 首发识别时把 12 张头像 crop 写入 `filesDir/avatar_truth/pending/<capturedAtMs>/`
 *    （同帧 10s 内重复扫描复用同一批次，避免面板重开刷出大量目录）；
 * 2. `0x132c` 结算时由协议采集服务调用 [joinSettle]：在
 *    「上次结算 .. 本次结算」窗口内取最近一批 starter crop，与结算 12 只名单
 *    合并为 `filesDir/avatar_truth/truth/<settle_usec>/match.json`；
 * 3. 名单只保留真值字段（去掉 entity_id/player_id，脱敏），crop 标 `exact_set`：
 *    首发 6 crop 与同侧 6 只**集合级一一对应**，槽序未知且不需要（用户 2026-10-25 口径）。
 *
 * 边界（L1-019）：
 * - P0 无 `battle_id`（结算名单 JSON 未携带，DBT-DATA-048 的 P1 补 `battle_id + epoch`）；
 *   配对按「结算排空」窗口，跨服务重启/结算丢失时可能错配。
 * - 0x132c 可能整局不到；没有结算记录就没有 truth 目录。
 * - 局内场上/后备 crop 不进入本模块（ADR-188：顺序不可靠，只作补充素材）。
 *
 * ✅ 符合 L1-013（本地存储收敛服务层）、L1-019（近似显式登记）、L2-004（选择逻辑可单测）。
 */
internal object AvatarTruthStore {
    private const val TAG = "AvatarTruthStore"
    private const val ROOT = "avatar_truth"
    private const val PENDING = "pending"
    /** 局内场上/背包 crop 的待配对目录（与首发 batch 分离，结算时统一挂到 truth）。 */
    private const val PENDING_BATTLE = "pending_battle"
    private const val TRUTH = "truth"
    private const val META = "meta.json"
    private const val MATCH = "match.json"
    private const val UPLOADED = "uploaded.flag"
    private const val MAX_PENDING_BATCHES = 20
    /** 局内 crop 批次上限（每回合都可能采；有界防客户端堆积）。 */
    private const val MAX_PENDING_BATTLE_BATCHES = 60
    /** 未上传真值目录上限：上传失败/离线时也不让客户端无限堆积（超出删最旧）。 */
    private const val MAX_TRUTH_DIRS = 30
    private const val DEDUPE_WINDOW_MS = 10_000L
    private const val CAPTURE_MIN_INTERVAL_MS = 3_000L
    /** 局内 crop 最小间隔（回合/出战位变化触发，避免同帧重复编码）。 */
    private const val BATTLE_CAPTURE_MIN_INTERVAL_MS = 2_000L

    /** 一张首发头像 crop（slot = 首发表槽位 1..6，不是 roster 簇序槽位）。 */
    data class Crop(
        val side: String,
        val starterSlot: Int,
        val regionId: String,
        val bitmap: Bitmap,
    )

    /**
     * 一张局内 crop（场上或背包）。`slot` 仅背包位有意义（待出战 1..5）；
     * 场上头像 slot=0（协议出战位不可靠，不写死槽序）。
     */
    data class ObsCrop(
        val side: String,
        val regionId: String,
        /** `onfield` = 场上头像；`bench` = 待出战/背包栏。 */
        val kind: String,
        val slot: Int,
        val bitmap: Bitmap,
    )

    /** pending 批次摘要（[pickBatchForSettle] 的纯输入，便于单测）。 */
    data class PendingBatch(
        val dir: File,
        val capturedAtMs: Long,
        val resolution: String,
        val cropCount: Int,
    )

    /**
     * 距最近一批同分辨率采集不足 [CAPTURE_MIN_INTERVAL_MS] 时跳过（自动轮询会反复扫首发页，
     * 避免每次重编码 12 张 PNG）。调用方可在构造 Bitmap 前先判，省掉转换开销。
     */
    fun shouldSkipCapture(filesDir: File, resolution: String): Boolean {
        val latest = listPendingBatches(filesDir).maxByOrNull { it.capturedAtMs } ?: return false
        return latest.resolution == resolution &&
            System.currentTimeMillis() - latest.capturedAtMs <= CAPTURE_MIN_INTERVAL_MS
    }

    /**
     * 保存一批首发 crop。同分辨率且在 [DEDUPE_WINDOW_MS] 内的最近批次直接复用（覆盖写），
     * 否则新建批次目录；pending 目录有界（最近 [MAX_PENDING_BATCHES] 批）。
     */
    fun saveStarterBatch(filesDir: File, scene: String, resolution: String, crops: List<Crop>): File? {
        if (crops.isEmpty()) return null
        val now = System.currentTimeMillis()
        val pendingRoot = File(filesDir, "$ROOT/$PENDING").apply { mkdirs() }
        val latest = listPendingBatches(filesDir).maxByOrNull { it.capturedAtMs }
        if (
            latest != null &&
            latest.resolution == resolution &&
            now - latest.capturedAtMs <= CAPTURE_MIN_INTERVAL_MS
        ) {
            return latest.dir
        }
        val dir = if (
            latest != null &&
            latest.resolution == resolution &&
            now - latest.capturedAtMs <= DEDUPE_WINDOW_MS
        ) {
            latest.dir
        } else {
            File(pendingRoot, now.toString()).apply { mkdirs() }
        }

        val arr = JSONArray()
        for (crop in crops) {
            val name = "${crop.side}_${crop.starterSlot}.png"
            File(dir, name).outputStream().use { out ->
                crop.bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
            }
            arr.put(
                JSONObject()
                    .put("file", name)
                    .put("side", crop.side)
                    .put("starter_slot", crop.starterSlot)
                    .put("region_id", crop.regionId)
                    .put("category", "starter_avatar")
                    .put("w", crop.bitmap.width)
                    .put("h", crop.bitmap.height),
            )
        }
        val meta = JSONObject()
            .put("schema", "avatar_truth_crops_v1")
            .put("scene", scene)
            .put("resolution", resolution)
            .put("captured_at_ms", now)
            .put("crops", arr)
        writeAtomic(File(dir, META), meta.toString())
        prunePending(pendingRoot)
        Log.d(TAG, "首发 crop 批次已写: ${dir.name} crops=${arr.length()}")
        return dir
    }

    /**
     * 保存一批局内 crop（场上双方 + 本人待出战/背包栏）。
     *
     * 与首发 batch 分离（`pending_battle/`）：首发才有 exact_set 真值；局内顺序不可靠，
     * 全部标 `supplementary`，只作训练补充素材。最小间隔 [BATTLE_CAPTURE_MIN_INTERVAL_MS]
     * 内的重复请求直接丢弃（回合/出战位变化触发时可能同帧多次调用）。
     */
    fun saveBattleBatch(
        filesDir: File,
        scene: String,
        resolution: String,
        crops: List<ObsCrop>,
    ): File? {
        if (crops.isEmpty()) return null
        val now = System.currentTimeMillis()
        val root = File(filesDir, "$ROOT/$PENDING_BATTLE").apply { mkdirs() }
        val latest = listPendingBatches(filesDir, PENDING_BATTLE).maxByOrNull { it.capturedAtMs }
        if (
            latest != null &&
            latest.resolution == resolution &&
            now - latest.capturedAtMs <= BATTLE_CAPTURE_MIN_INTERVAL_MS
        ) {
            return null
        }
        val dir = File(root, now.toString()).apply { mkdirs() }
        val arr = JSONArray()
        crops.forEachIndexed { index, crop ->
            val name = "${crop.kind}_${crop.side}_${crop.slot}_$index.png"
            File(dir, name).outputStream().use { out ->
                crop.bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
            }
            arr.put(
                JSONObject()
                    .put("file", name)
                    .put("side", crop.side)
                    .put("region_id", crop.regionId)
                    .put("kind", crop.kind)
                    .put("slot", crop.slot)
                    .put(
                        "category",
                        if (crop.kind == "bench") "battle_bench_avatar" else "battle_onfield_avatar",
                    )
                    .put("label_level", "supplementary")
                    .put("w", crop.bitmap.width)
                    .put("h", crop.bitmap.height),
            )
        }
        val meta = JSONObject()
            .put("schema", "avatar_truth_battle_crops_v1")
            .put("kind", "battle")
            .put("scene", scene)
            .put("resolution", resolution)
            .put("captured_at_ms", now)
            .put("crops", arr)
        writeAtomic(File(dir, META), meta.toString())
        prunePending(root, MAX_PENDING_BATTLE_BATCHES)
        Log.d(TAG, "局内 crop 批次已写: ${dir.name} crops=${arr.length()}")
        return dir
    }

    /**
     * 结算配对：在 `(prevSettleUsec, settleUsec]` 内取最近一批 starter crop，
     * 与 0x132c 的 12 只名单合并写 `truth/<settle_usec>/match.json`。
     *
     * 无论是否匹配成功，都会清掉 `captured_at <= settle` 的 pending（跨局不堆积）。
     * 名单不足 6+6（展示位/分侧失败）时拒绝入真值，避免污染。
     */
    fun joinSettle(filesDir: File, settle: JSONObject, prevSettleUsec: Long): File? {
        // 优先墙钟字段（ProtocolCaptureVpnService 由采集起点墙钟 + Rust 相对微秒换算）。
        // 兼容旧调用/旧文件时回退相对 t_wall_usec——但相对值只能用于同一进程内窗口，
        // 跨局/跨重启必须走 settle_wall_usec（否则永远配不上）。
        val settleUsec = settle.optLong("settle_wall_usec", 0L)
            .takeIf { it > 0L }
            ?: settle.optLong("t_wall_usec", 0L)
        if (settleUsec <= 0L) return null
        val batches = listPendingBatches(filesDir)
        val chosen = pickBatchForSettle(batches, settleUsec, prevSettleUsec)
        val settleMs = settleUsec / 1000L
        val prevMs = if (prevSettleUsec > 0L) prevSettleUsec / 1000L else Long.MIN_VALUE
        // 局内 crop：窗口内最多取最近 40 批（每批约 2 场上 + 5 背包；有界防单局膨胀）。
        val battleBatches = listPendingBatches(filesDir, PENDING_BATTLE)
            .filter { it.capturedAtMs in prevMs..settleMs }
            .sortedBy { it.capturedAtMs }
            .takeLast(40)
        // 本局及更早的 pending 在配对结束后清理（不能提前删，chosen 还要读图）。
        fun dropStale() {
            batches.filter { it.capturedAtMs <= settleMs }
                .forEach { it.dir.deleteRecursively() }
            listPendingBatches(filesDir, PENDING_BATTLE)
                .filter { it.capturedAtMs <= settleMs }
                .forEach { it.dir.deleteRecursively() }
        }
        if (chosen == null) {
            dropStale()
            Log.i(TAG, "结算无首发 crop 批次（prev=$prevSettleUsec settle=$settleUsec），跳过")
            return null
        }
        val metaFile = File(chosen.dir, META)
        val meta = runCatching { JSONObject(metaFile.readText()) }.getOrNull()
        if (meta == null) {
            dropStale()
            return null
        }
        val roster = settle.optJSONArray("roster")
        if (roster == null) {
            dropStale()
            return null
        }
        val (myRoster, enemyRoster) = sanitizeRoster(roster)
        if (myRoster.length() < 6 || enemyRoster.length() < 6) {
            Log.w(TAG, "结算名单不足 6+6（my=${myRoster.length()} enemy=${enemyRoster.length()}），拒绝入真值")
            dropStale()
            return null
        }
        val crops = meta.optJSONArray("crops") ?: JSONArray()
        val truthDir = File(File(filesDir, "$ROOT/$TRUTH"), settleUsec.toString()).apply { mkdirs() }
        val outCrops = JSONArray()
        var myCrops = 0
        var enemyCrops = 0
        for (i in 0 until crops.length()) {
            val crop = crops.optJSONObject(i) ?: continue
            val file = crop.optString("file")
            val src = File(chosen.dir, file)
            if (!src.exists()) continue
            val dst = File(truthDir, file)
            if (!src.renameTo(dst)) {
                src.copyTo(dst, overwrite = true)
                src.delete()
            }
            when (crop.optString("side")) {
                "my" -> myCrops++
                "enemy" -> enemyCrops++
            }
            outCrops.put(JSONObject(crop.toString()).put("category", "starter_avatar"))
        }
        // 我方必为 6；敌方只允许 0（大师以下不可见，CORR-RECOG-001）或 6（完整）。
        // 其他数量说明 ROI/裁剪缺失，整局拒绝，避免把残缺集合当真值。
        if (myCrops != 6 || (enemyCrops != 0 && enemyCrops != 6)) {
            Log.w(TAG, "crop 数量不完整（my=$myCrops enemy=$enemyCrops），拒绝入真值")
            truthDir.deleteRecursively()
            dropStale()
            return null
        }

        // 局内 crop 挂到同一 truth 目录的 `battle/` 下：只标 supplementary，不参与 exact 配对。
        // 只挂本局（starter 之后）的局内 crop；窗口可能跨过上一局（0x132c 缺席），
        // 不能把上一局 leftover 混进本局 truth。
        val matchBattleBatches = battleBatches.filter { it.capturedAtMs >= chosen.capturedAtMs }
        val battleRoot = File(truthDir, "battle")
        val battleOut = JSONArray()
        var battleBatchesCopied = 0
        for (batch in matchBattleBatches) {
            val bmeta = runCatching {
                JSONObject(File(batch.dir, META).readText())
            }.getOrNull() ?: continue
            val bcrops = bmeta.optJSONArray("crops") ?: JSONArray()
            if (bcrops.length() == 0) continue
            val batchDir = File(battleRoot, batch.dir.name).apply { mkdirs() }
            var copied = 0
            for (i in 0 until bcrops.length()) {
                val crop = bcrops.optJSONObject(i) ?: continue
                val file = crop.optString("file")
                val src = File(batch.dir, file)
                if (!src.exists()) continue
                src.copyTo(File(batchDir, file), overwrite = true)
                battleOut.put(
                    JSONObject(crop.toString())
                        .put("file", "battle/${batch.dir.name}/$file")
                        .put("batch_captured_at_ms", batch.capturedAtMs)
                        .put(
                            "category",
                            if (crop.optString("kind") == "bench") "battle_bench_avatar" else "battle_onfield_avatar",
                        )
                        .put("label_level", "supplementary"),
                )
                copied++
            }
            if (copied > 0) {
                File(batch.dir, META).copyTo(File(batchDir, META), overwrite = true)
                battleBatchesCopied++
            } else {
                batchDir.deleteRecursively()
            }
        }
        if (battleBatchesCopied == 0) battleRoot.deleteRecursively()

        val match = JSONObject()
            .put("schema", "match_truth_v1")
            .put("platform", "android")
            .put("settle_usec", settleUsec)
            .put("captured_at_ms", chosen.capturedAtMs)
            .put("scene", meta.optString("scene"))
            .put("resolution", meta.optString("resolution"))
            // P0：0x132c 名单 JSON 不含 battleId；P1 补 battle_id + epoch（DBT-DATA-048）。
            .put("battle_id", JSONObject.NULL)
            .put("roster_by_side", JSONObject().put("my", myRoster).put("enemy", enemyRoster))
            .put("crops", outCrops)
            .put("battle_crops", battleOut)
            .put("battle_crop_count", battleOut.length())
            .put("battle_batch_count", battleBatchesCopied)
            .put("battle_label_level", "supplementary")
            .put("battle_label_source", "in_battle_screenshot")
            .put(
                "battle_note",
                "in-battle on-field/bench crops are supplementary only; slot order unreliable",
            )
            .put(
                "visible_sides",
                JSONArray().put("my").also { if (enemyCrops == 6) it.put("enemy") },
            )
            .put(
                "label_level",
                JSONObject().put("my", "exact_set").also {
                    if (enemyCrops == 6) it.put("enemy", "exact_set")
                },
            )
            .put("label_source", "settle_0x132c")
            .put(
                "note",
                "starter crops paired with 0x132c settlement roster by side set; slot order unknown and not required",
            )
        writeAtomic(File(truthDir, MATCH), match.toString())
        dropStale()
        pruneTruth(File(filesDir, "$ROOT/$TRUTH"))
        Log.i(
            TAG,
            "头像真值已生成: ${truthDir.name} starter=${outCrops.length()} " +
                "battle=${battleOut.length()}（batches=$battleBatchesCopied）",
        )
        return truthDir
    }

    /** 结算窗口内最近一批（captured 必须落在 `(prev, settle]`）；纯函数便于单测。 */
    fun pickBatchForSettle(
        batches: List<PendingBatch>,
        settleUsec: Long,
        prevSettleUsec: Long,
    ): PendingBatch? {
        if (settleUsec <= 0L) return null
        val settleMs = settleUsec / 1000L
        val prevMs = if (prevSettleUsec > 0L) prevSettleUsec / 1000L else Long.MIN_VALUE
        return batches
            .filter { it.capturedAtMs in prevMs..settleMs }
            .maxByOrNull { it.capturedAtMs }
    }

    fun listPendingBatches(filesDir: File, subdir: String = PENDING): List<PendingBatch> {
        val root = File(filesDir, "$ROOT/$subdir")
        return root.listFiles { f -> f.isDirectory }?.mapNotNull { dir ->
            val metaFile = File(dir, META)
            if (!metaFile.exists()) return@mapNotNull null
            runCatching {
                val meta = JSONObject(metaFile.readText())
                PendingBatch(
                    dir = dir,
                    capturedAtMs = meta.optLong("captured_at_ms", dir.name.toLongOrNull() ?: 0L),
                    resolution = meta.optString("resolution"),
                    cropCount = meta.optJSONArray("crops")?.length() ?: 0,
                )
            }.getOrNull()
        } ?: emptyList()
    }

    /** 局内待配对批次数量（状态页诊断；不暴露目录名）。 */
    fun battlePendingCount(filesDir: File): Int =
        listPendingBatches(filesDir, PENDING_BATTLE).size

    /** 未上传的真值目录（有 match.json、无 uploaded.flag），按结算时间升序。 */
    fun listUnuploadedTruth(filesDir: File): List<File> {
        val root = File(filesDir, "$ROOT/$TRUTH")
        return root.listFiles { f -> f.isDirectory }
            ?.filter { File(it, MATCH).exists() && !File(it, UPLOADED).exists() }
            ?.sortedBy { it.name.toLongOrNull() ?: 0L }
            ?: emptyList()
    }

    /**
     * 上传成功即删本地目录（用户 2026-10-25 口径：采集数据不能在客户端堆积）。
     *
     * 服务端收到 `source=avatar_truth` 批次后由服务器侧归档器负责进极空间 NAS；
     * 客户端不再保留 `uploaded.flag` 副本。旧版本遗留的带 flag 目录仍会被
     * [listUnuploadedTruth] 跳过，避免重复上传。
     */
    fun markUploaded(dir: File) {
        dir.deleteRecursively()
    }

    /** 名单脱敏：只保留真值字段（去 entity_id/player_id），按 side 分桶。 */
    fun sanitizeRoster(roster: JSONArray): Pair<JSONArray, JSONArray> {
        val my = JSONArray()
        val enemy = JSONArray()
        for (i in 0 until roster.length()) {
            val row = roster.optJSONObject(i) ?: continue
            val out = JSONObject()
                .put("slot", row.optInt("slot"))
                .put("cluster_id", row.optLong("cluster_id"))
                .put("conf_id", row.optLong("conf_id"))
                .put("name", row.optString("name"))
                .put("form", row.optString("form"))
                .put("hp", row.optLong("hp"))
                .put("hp_max", row.optLong("hp_max"))
                .put("state", row.optLong("state"))
                .put("battled", row.optBoolean("battled"))
            when (row.optString("side")) {
                "my" -> my.put(out)
                "enemy" -> enemy.put(out)
            }
        }
        return my to enemy
    }

    /** 用户撤回样本贡献时清空本地产出（含未上传真值）。 */
    fun clearAll(filesDir: File) {
        File(filesDir, ROOT).deleteRecursively()
    }

    private fun prunePending(root: File, max: Int = MAX_PENDING_BATCHES) {
        val dirs = root.listFiles { f -> f.isDirectory }
            ?.sortedBy { it.name.toLongOrNull() ?: 0L } ?: return
        if (dirs.size <= max) return
        dirs.dropLast(max).forEach { it.deleteRecursively() }
    }

    private fun pruneTruth(root: File) {
        val dirs = root.listFiles { f -> f.isDirectory }
            ?.sortedBy { it.name.toLongOrNull() ?: 0L } ?: return
        if (dirs.size <= MAX_TRUTH_DIRS) return
        dirs.dropLast(MAX_TRUTH_DIRS).forEach { it.deleteRecursively() }
    }

    private fun writeAtomic(target: File, text: String) {
        val tmp = File(target.parentFile, "${target.name}.tmp")
        tmp.writeText(text)
        if (!tmp.renameTo(target)) {
            target.writeText(text)
            tmp.delete()
        }
    }
}
