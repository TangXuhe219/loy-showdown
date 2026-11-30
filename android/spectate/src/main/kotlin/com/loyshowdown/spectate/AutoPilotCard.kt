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
 * 定时全自动采集卡（ADR-432）。
 *
 * 口径：常电常开 + 定时唤醒；默认策略 = 游戏常驻大厅（不碰摇杆）。
 * 大厅丢失/需要重登录 → 自动流程停下并发通知，不盲点。
 */
@Composable
internal fun AutoPilotCard(
    enabled: Boolean,
    hour: Int,
    minute: Int,
    running: Boolean,
    status: String,
    lastResult: String,
    onToggle: (Boolean) -> Unit,
    onTime: (Int, Int) -> Unit,
    onTestRun: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(10.dp))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text("定时全自动采集", style = MaterialTheme.typography.titleMedium)
        Text(
            "每天到点自动唤醒 → 校验游戏大厅 → 导航到羁绊排行 → 采集 → 回大厅。" +
                "前提：手机常电常开、游戏保持登录并停在大厅；大厅丢失/需要重登录会停下并通知。",
            style = MaterialTheme.typography.bodySmall,
        )

        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("自动采集：", style = MaterialTheme.typography.bodySmall)
            Text(
                if (enabled) "已开启（每天 ${"%02d:%02d".format(hour, minute)}）" else "已关闭（点此开启）",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.clickable { onToggle(!enabled) },
            )
        }

        if (enabled) {
            var hourText by remember(hour) { mutableStateOf("%02d".format(hour)) }
            var minuteText by remember(minute) { mutableStateOf("%02d".format(minute)) }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                SmallAutoField(hourText, { hourText = it.filter(Char::isDigit).take(2) }, "时")
                SmallAutoField(minuteText, { minuteText = it.filter(Char::isDigit).take(2) }, "分")
                Button(onClick = {
                    val h = hourText.toIntOrNull()
                    val m = minuteText.toIntOrNull()
                    if (h != null && m != null && h in 0..23 && m in 0..59) onTime(h, m)
                }) { Text("保存时间") }
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onTestRun, enabled = !running) { Text("立即试跑") }
            Button(onClick = { onToggle(false) }, enabled = running) { Text("停止") }
        }

        if (status.isNotEmpty()) Text(status, style = MaterialTheme.typography.bodySmall)
        if (lastResult.isNotEmpty()) Text(lastResult, style = MaterialTheme.typography.bodySmall)
        Text(
            "提示：需授予「显示在其他应用上层」与精确闹钟（Android 12+）；" +
                "游戏停在大厅是稳定运行的前提。",
            style = MaterialTheme.typography.labelSmall,
            color = Color.Gray,
        )
    }
}

@Composable
private fun SmallAutoField(value: String, onValueChange: (String) -> Unit, hint: String) {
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
