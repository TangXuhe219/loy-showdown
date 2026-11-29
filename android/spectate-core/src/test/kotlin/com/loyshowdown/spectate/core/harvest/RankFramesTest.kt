package com.loyshowdown.spectate.core.harvest

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.Base64

/** 排行帧 → 族系号（protobuf key.field 3）与到底检测口径。 */
class RankFramesTest {

    /** 构造一个最小 TGCP 帧：10B 头（0000 0000 55aa 0000 0000）+ body + 6B 尾（tsf4g + 1B）。 */
    private fun frame(body: ByteArray): ByteArray {
        val header = byteArrayOf(0, 0, 0, 0, 0x55, 0xaa.toByte(), 0, 0, 0, 0)
        // 真实帧尾部是 6 字节：5 字符 tsf4g + 1 字节长度/终止位；解析按「末 6 字节」定位
        val tail = "tsf4g".toByteArray(Charsets.US_ASCII) + byteArrayOf(0)
        return header + body + tail
    }

    /** body = field2(bytes){ field3(varint=family) }。族系号 >127 时 varint 占两字节。 */
    private fun keyBody(family: Int): ByteArray {
        val v = varint(family)
        // 长度 = 字段键 1B + varint 值 N B
        return byteArrayOf(0x12, (1 + v.size).toByte(), 0x18) + v
    }

    private fun varint(value: Int): ByteArray {
        var v = value
        val out = ArrayList<Byte>()
        while (true) {
            if (v and 0x7f.inv() == 0) {
                out += v.toByte()
                break
            }
            out += ((v and 0x7f) or 0x80).toByte()
            v = v ushr 7
        }
        return out.toByteArray()
    }

    @Test
    fun `原始帧解出族系号`() {
        assertEquals(42, RankFrames.familyOfRaw(frame(keyBody(42))))
        assertEquals(218, RankFrames.familyOfRaw(frame(keyBody(218))))
    }

    @Test
    fun `base64 与原始帧同解`() {
        val b64 = Base64.getEncoder().encodeToString(frame(keyBody(77)))
        assertEquals(77, RankFrames.familyOf(b64))
    }

    @Test
    fun `坏帧一律返回 null`() {
        assertNull(RankFrames.familyOfRaw(ByteArray(4)))
        // 魔数不对
        assertNull(RankFrames.familyOfRaw(byteArrayOf(0, 0, 0, 0, 1, 2, 0, 0, 0, 0) + keyBody(9)))
        assertNull(RankFrames.familyOf("not-base64!!"))
    }

    @Test
    fun `同一族系只计一次 新族系才计数`() {
        val seen = mutableSetOf<Int>()
        val line1 = jsonLine(1170, frame(keyBody(42)))
        val line2 = jsonLine(1170, frame(keyBody(42)))
        val line3 = jsonLine(1170, frame(keyBody(43)))
        val other = jsonLine(1000, frame(keyBody(99)))

        val fresh = RankFrames.countNewFamilies(
            sequenceOf(line1, line2, line3, other),
            seen,
        )
        assertEquals(2, fresh)
        assertEquals(setOf(42, 43), seen)
    }

    @Test
    fun `非1170消息与非帧内容被跳过`() {
        val seen = mutableSetOf<Int>()
        val fresh = RankFrames.countNewFamilies(
            sequenceOf(
                """{"msg_type":1000,"plain_b64":"${b64(keyBody(5))}"}""",
                """{"msg_type":1170,"plain_b64":""}""",
                "not a json line",
            ),
            seen,
        )
        assertEquals(0, fresh)
        assertEquals(emptySet<Int>(), seen)
    }

    private fun jsonLine(msgType: Int, rawFrame: ByteArray): String =
        """{"msg_type":$msgType,"plain_b64":"${Base64.getEncoder().encodeToString(rawFrame)}"}"""

    private fun b64(body: ByteArray): String =
        Base64.getEncoder().encodeToString(frame(body))
}
