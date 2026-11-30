package com.loyshowdown.spectate

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp

/**
 * 羁绊排行采集控制卡（ADR-431）。
 *
 * 只渲染：前置能力状态、开始/停止、进度与上次结果、定时提醒设置。
 * 采集逻辑全在 `:spectate-core` 的 harvest 包；本卡不做任何判定。
 */
@Composable
internal fun HarvestCard(
    loggedIn: Boolean,
    a11yOn: Boolean,
    captureOn: Boolean,
    running: Boolean,
    status: String,
    lastResult: String,
    scheduled: Boolean,
    hour: Int,
    minute: Int,
    onStart: () -> Unit,
    onStop: () -> Unit,
    onScheduleToggle: (Boolean) -> Unit,
    onScheduleTime: (Int, Int) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(10.dp))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text("羁绊排行采集", style = MaterialTheme.typography.titleMedium)
        Text(
            "前置：登录 + 无障碍 + VPN 采集 + 悬浮窗；只认已标定分辨率（" +
                "2670×1200 / 2340×1080，其他会显式拒绝）。" +
                "点「启动采集」后出现采集球：进游戏到「羁绊排行 · 全服排行」页，再点采集球开始。",
            style = MaterialTheme.typography.bodySmall,
        )

        val caps = buildString {
            append("登录：").append(if (loggedIn) "是" else "否")
            append(" · 无障碍：").append(if (a11yOn) "已开" else "未开")
            append(" · 采集：").append(if (captureOn) "运行中" else "未启动")
        }
        Text(caps, style = MaterialTheme.typography.bodySmall)

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onStart, enabled = loggedIn && !running) {
                Text(if (captureOn) "开始采集" else "启动采集")
            }
            Button(onClick = onStop, enabled = running) { Text("停止采集") }
        }

        if (status.isNotEmpty()) {
            Text(status, style = MaterialTheme.typography.bodySmall)
        }
        if (lastResult.isNotEmpty()) {
            Text(lastResult, style = MaterialTheme.typography.bodySmall)
        }

        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("定时提醒：", style = MaterialTheme.typography.bodySmall)
            Text(
                if (scheduled) "每天 ${"%02d:%02d".format(hour, minute)}（点此关闭）" else "已关闭（点此开启）",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.clickable { onScheduleToggle(!scheduled) },
            )
        }
        if (scheduled) {
            var hourText by remember(hour) { mutableStateOf("%02d".format(hour)) }
            var minuteText by remember(minute) { mutableStateOf("%02d".format(minute)) }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                SmallField(hourText, { hourText = it.filter(Char::isDigit).take(2) }, "时")
                SmallField(minuteText, { minuteText = it.filter(Char::isDigit).take(2) }, "分")
                Button(onClick = {
                    val h = hourText.toIntOrNull()
                    val m = minuteText.toIntOrNull()
                    if (h != null && m != null && h in 0..23 && m in 0..59) {
                        onScheduleTime(h, m)
                    }
                }) { Text("保存时间") }
            }
        }
    }
}

@Composable
private fun SmallField(
    value: String,
    onValueChange: (String) -> Unit,
    hint: String,
) {
    Column {
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = TextStyle(
                color = MaterialTheme.colorScheme.onSurface,
                fontSize = MaterialTheme.typography.bodyMedium.fontSize,
            ),
            modifier = Modifier
                .width(56.dp)
                .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(6.dp))
                .padding(horizontal = 8.dp, vertical = 6.dp),
        )
        Text(hint, style = MaterialTheme.typography.labelSmall, color = Color.Gray)
    }
}
