package com.loyshowdown.app.probe

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * 麦克风探针入口（ADR-297 P2 前置实验，**不是产品代码**）。
 *
 * 用法：装好后打开本页 → 授权麦克风 → **切到游戏打一局**，在对局里回到本页按一次
 * 「录 5 秒」（或从最近任务切回）→ 录完看列表体积。关键判定不在本页，而在
 * `adb logcat -s MicProbe` 的 verdict 行：< 1KB 即「近乎无音频」，说明麦克风被占/被禁。
 *
 * 刻意用原生 View 搭建：探针不该依赖 Compose 主题，也不该被主题改造牵连。
 */
class MicProbeActivity : Activity() {

    private lateinit var status: TextView
    private lateinit var list: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 96, 48, 48)
        }
        status = TextView(this).apply {
            text = "ADR-297 麦克风探针：授权后按下面按钮，边打游戏边录"
            textSize = 14f
        }
        root.addView(status)

        root.addView(button("录 5 秒") { record(5) })
        root.addView(button("录 15 秒") { record(15) })
        root.addView(button("刷新文件列表") { refreshList() })

        list = TextView(this).apply {
            textSize = 12f
            setPadding(0, 24, 0, 0)
        }
        root.addView(list, LinearLayout.LayoutParams(-1, -2))

        setContentView(root)
    }

    private fun button(label: String, onClick: () -> Unit): Button =
        Button(this).apply {
            text = label
            gravity = Gravity.CENTER
            setOnClickListener { onClick() }
        }

    private fun record(seconds: Int) {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_AUDIO)
            status.text = "等待麦克风授权…（授权后再按一次）"
            return
        }
        val intent = Intent(this, MicProbeService::class.java).apply {
            action = MicProbeService.ACTION_START
            putExtra(MicProbeService.EXTRA_SECONDS, seconds)
        }
        startForegroundService(intent)
        status.text = "录制中… ${seconds}s（可切到游戏，录完回来看列表）"
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_AUDIO) {
            status.text = if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
                "已授权，按按钮开始录音"
            } else {
                "麦克风被拒绝 —— 这本身是探针要记录的结论之一（部分用户不会开麦）"
            }
        }
    }

    override fun onResume() {
        super.onResume()
        refreshList()
    }

    private fun refreshList() {
        val files = MicProbeService.probeDir(this).listFiles()?.sortedByDescending { it.name } ?: emptyList()
        if (files.isEmpty()) {
            list.text = "（暂无录音文件）"
            return
        }
        val sb = StringBuilder("录音文件（${files.size} 个）：\n")
        for (f in files.take(20)) {
            // <1KB 基本等于「没录到声音」——这是判定麦克风可用性的最小指标
            val flag = if (f.length() < 1024) "  ⚠ 近乎无音频" else ""
            sb.append("${f.name}  ${f.length()} B$flag\n")
        }
        list.text = sb.toString()
    }

    companion object {
        private const val REQ_AUDIO = 1001
    }
}
