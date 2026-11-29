package com.loyshowdown.core.ui.components

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * [GameEmbedData.fromDelta] 双形态解析向量（B58）。
 *
 * 向量对齐 Web `tests/article-delta.test.ts` 的 game embed 用例
 * （同一生产数据形态两端必须解析出同一组字段，L1-012 契约跨端一致）：
 * - 扁平 `{game:{kind,n,f,ft,uid,e,t,d}}`；
 * - data 嵌套 `{game:{kind,data:{…}}}`（loyshowdown.com 真实文章实测形态）。
 */
class GameEmbedTest {

    private fun parse(json: String): GameEmbedData? =
        JsonParser.parseString(json).asJsonObject.let { GameEmbedData.fromDelta(it) }

    @Test
    fun `扁平形态全字段解析 displayName 优先作展示文本`() {
        // 对齐 Web 向量：{ insert: { game: { kind: 'pet', n: '小火猫', d: '小火猫·火', uid: 'abc123' } } }
        val embed = parse("""{"kind":"pet","n":"小火猫","d":"小火猫·火","uid":"abc123"}""")
        assertEquals("pet", embed?.kind)
        assertEquals("小火猫", embed?.name)
        assertEquals("小火猫·火", embed?.displayName)
        assertEquals("abc123", embed?.formUid)
        assertEquals("小火猫·火", embed?.displayText)
    }

    @Test
    fun `无 displayName 回退 name 字段齐全`() {
        // 对齐 Web 向量：{ kind: 'type', n: 'fire', e: 'fire', f: '', ft: '', uid: '', t: '' }
        val embed = parse("""{"kind":"type","n":"fire","e":"fire","f":"","ft":"","uid":"","t":""}""")
        assertEquals("type", embed?.kind)
        assertEquals("fire", embed?.element)
        assertEquals("fire", embed?.displayText)
        assertTrue(embed?.hasInlineIcon == true)
    }

    @Test
    fun `空对象返回 null 不产生引用`() {
        // 对齐 Web 向量：{ insert: { game: {} } } → 无占位节点
        assertNull(parse("""{}"""))
    }

    @Test
    fun `未知 kind 单名也有效降级保留`() {
        // 对齐 Web 向量：{ kind: 'unknown', n: 'x' } → 仍输出（降级保留），仅名称无图标
        val embed = parse("""{"kind":"unknown","n":"x"}""")
        assertEquals("unknown", embed?.kind)
        assertEquals("x", embed?.displayText)
        assertFalse(embed?.hasInlineIcon == true)
    }

    @Test
    fun `data 嵌套形态生产真实文章格式`() {
        // 对齐 Web 向量（loyshowdown.com《欢迎各位小洛克！》正文实测）：
        //   {"game": {"data": {"d": ".", "n": "迪莫"}, "kind": "pet"}}
        //   {"game": {"data": {"n": "火焰箭"}, "kind": "skill"}}
        val pet = parse("""{"data":{"d":".","n":"迪莫"},"kind":"pet"}""")
        assertEquals("pet", pet?.kind)
        assertEquals("迪莫", pet?.name)
        assertEquals(".", pet?.displayText)

        val skill = parse("""{"data":{"n":"火焰箭"},"kind":"skill"}""")
        assertEquals("skill", skill?.kind)
        assertEquals("火焰箭", skill?.displayText)
        assertTrue(skill?.hasInlineIcon == true)
    }

    @Test
    fun `kind 在外层字段在内层 data 嵌套时仍可解析`() {
        // Android/Web 编辑器（mdToDelta）产物形态：kind 在外、payload 全在 data 内。
        val embed = parse("""{"kind":"pet","data":{"n":"锥尾羊","f":"首领化","ft":"leader"}}""")
        assertEquals("pet", embed?.kind)
        assertEquals("锥尾羊", embed?.name)
        assertEquals("首领化", embed?.formName)
        assertEquals("leader", embed?.formType)
        assertEquals("锥尾羊", embed?.displayText)
    }

    @Test
    fun `扁平字段优先于 data 嵌套同名字段`() {
        // 对齐 Web get 语义：direct 先于 nested（快照升级不删旧字段时以扁平为准）。
        val embed = parse("""{"kind":"skill","n":"扁平名","data":{"n":"嵌套名"}}""")
        assertEquals("扁平名", embed?.name)
    }

    @Test
    fun `非字符串原始值按缺失处理对齐 Web typeof 严格口径`() {
        val embed = parse("""{"kind":"skill","n":"过山车","uid":12345}""")
        assertEquals("过山车", embed?.name)
        assertEquals("", embed?.formUid)
    }

    @Test
    fun `bloodline 与 magic 无图标源仅名称降级`() {
        // 对齐 Web iconUrlOf：bloodline/magic/trait → null（仅名称），attribute 缺 element 也降级
        val bloodline = parse("""{"kind":"bloodline","n":"土系血脉"}""")
        assertFalse(bloodline?.hasInlineIcon == true)
        val typeNoElement = parse("""{"kind":"type","n":"火"}""")
        assertFalse(typeNoElement?.hasInlineIcon == true)
    }
}
