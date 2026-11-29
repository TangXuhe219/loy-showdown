package com.loyshowdown.app.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.TermGlossary
import com.loyshowdown.core.data.repository.PetRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 术语环境 ViewModel —— 为全应用一次性加载术语表（术语富文本渲染的数据源）。
 *
 * 背景（2026-09-14 · p3-2b）：技能 / 精灵描述中的 `<desc_id=N>名词</>` 标记需要按术语表
 * 解析为「可点击名词」，点击弹出解释。术语表为 218 条 seed 静态数据，被 8 处描述渲染点
 * 消费；若逐处注入参数，需要改动各页面 ViewModel 与组件签名（含中间层透传）。改为在
 * 组合根（MainActivity 的 setContent）加载一次，经
 * [com.loyshowdown.core.ui.components.LocalTerms] 环境供给，消费点零签名改动。
 *
 * 当前实际实现效果：
 * - 构造即在 `viewModelScope` 发起加载（不阻塞主线程；DB 访问由 Repository 内部切 IO）
 * - 加载完成前 [terms] 为 `emptyList()` → 术语渲染降级为「弱化不可点击」，不崩溃
 * - 加载异常仅记日志并保持空表（与「未加载完成」同一降级路径），不向 UI 抛错
 * - 不在此 VM 内做二次加工 / 过滤，直接透出 Repository 结果（页面级筛选属各自页面职责）
 *
 * ✅ 符合 L1-003（UI 零业务逻辑）、L1-014（全局共享状态提升）、L1-018（术语数据口径取自
 *    Rust Core seed 库）、L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
internal class TermsProviderViewModel @Inject constructor(
    private val petRepository: PetRepository,
) : ViewModel() {

    private val _terms = MutableStateFlow<List<TermGlossary>>(emptyList())

    /** 术语全表（初始为空表，加载完成后一次性替换）。 */
    val terms: StateFlow<List<TermGlossary>> = _terms.asStateFlow()

    init {
        viewModelScope.launch {
            try {
                petRepository.initialize()
                val list = petRepository.getAllTerms()
                Log.i("LoyShowdown", "[TermsProviderVM] 术语表加载完成: count=${list.size}")
                _terms.value = list
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[TermsProviderVM] 术语表加载失败（降级为空表，名词不可点击）: $e")
            }
        }
    }
}
