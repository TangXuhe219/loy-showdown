package com.loyshowdown.core.data.repository

import android.content.Context
import android.util.Log
import com.google.gson.JsonParser
import com.loyshowdown.core.data.model.TypeComboScore
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * 属性组合宇宙预算表仓库（ADR-131）—— APK assets 本地公式产物加载。
 *
 * 实际实现效果：
 * - 读取 assets/seed_data/type_combo_scores.json（pet_rating_gen 生成，与
 *   PetDimensionScoresRepository 同链路分发：Android APK assets.srcDir）；
 * - 首次加载后进程内缓存（Mutex 防并发重复解析）；
 * - 加载失败返回空表（属性克制计算器的属性分行隐藏兜底，不阻塞主流程）；
 * - [find] 按归一组合键查表（[TypeComboScore.keyOf] 契约），未命中 → null。
 *
 * ✅ 符合 L1-013（IO 收敛仓库层）、L1-018（数值产物 Rust Core 单源）、L2-017（Dispatchers.IO）
 */
@Singleton
class TypeComboScoresRepository @Inject constructor(
    @ApplicationContext private val context: Context,
) {
    companion object {
        private const val PATH = "seed_data/type_combo_scores.json"
    }

    private val mutex = Mutex()
    private var rowsCache: List<TypeComboScore>? = null

    /** 组合宇宙全表（空表 = 无数据/加载失败，UI 隐藏分数行）。 */
    suspend fun loadRows(): List<TypeComboScore> {
        rowsCache?.let { return it }
        return mutex.withLock {
            rowsCache?.let { return it }
            val rows = withContext(Dispatchers.IO) {
                try {
                    val text = context.assets.open(PATH).use { it.bufferedReader(Charsets.UTF_8).readText() }
                    JsonParser.parseString(text).asJsonObject
                        .getAsJsonArray("combos")
                        ?.mapNotNull { el -> if (el.isJsonObject) TypeComboScore.fromJson(el.asJsonObject) else null }
                        ?: emptyList()
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[TypeComboScoresRepository] $PATH 加载失败（隐藏属性分行）: ${e.message}")
                    emptyList()
                }
            }
            Log.d("LoyShowdown", "[TypeComboScoresRepository] 组合宇宙 ${rows.size} 行")
            rowsCache = rows
            rows
        }
    }

    /** 按（未归一的）属性列表查组合行；null = 未命中（表未加载 / 未知属性组合）。 */
    suspend fun find(types: List<String>): TypeComboScore? {
        val key = TypeComboScore.keyOf(types)
        if (key.isEmpty()) return null
        return loadRows().firstOrNull { it.key == key }
    }
}
