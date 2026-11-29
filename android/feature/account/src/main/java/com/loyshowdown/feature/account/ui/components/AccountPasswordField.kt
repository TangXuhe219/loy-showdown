package com.loyshowdown.feature.account.ui.components

import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.feature.account.R

/**
 * 账号域密码输入框（登录 / 注册共用，2026-10-31；2026-11-11 B54 W2 收编基座）。
 *
 * 实际实现效果：
 * - 尾部「眼睛」开关切换明文/圆点（`password_show` / `password_hide`）——服务端对
 *   登录失败只回 401（空正文），用户此前无法自查实际提交的密码字符；开启明文后可
 *   直接看到输入法是否把首字母大写、是否混入全角/空白。
 * - 显式关闭输入法自动纠错与首字母大写（`autoCorrectEnabled = false` +
 *   `KeyboardCapitalization.None`）：中文输入法在密码框仍可能做首字母大写，
 *   造成「肉眼完全相同、服务端判密码错」。密码本身**不做任何 trim / 归一化**，
 *   原样提交（改动密码会让已注册账号无法登录，见 L1-019 数据口径）。
 * - 视觉走 `LoyTextField`（40dp / Ctrl 12dp 圆角 / 令牌描边）：此前是 M3
 *   `OutlinedTextField` 56dp + `shape` 参数自选 Pill，与其余表单两种高度。
 *
 * 与 [com.loyshowdown.feature.account.ui.screens.ForgotPasswordScreen] 的既有
 * 可见性开关同款交互（ADR-072 P2b 收编口径：同类表单控件收敛为单一实现）。
 */
@Composable
fun AccountPasswordField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    placeholder: String? = null,
    modifier: Modifier = Modifier,
) {
    var visible by remember { mutableStateOf(false) }
    LoyTextField(
        value = value,
        onValueChange = onValueChange,
        label = label,
        placeholder = placeholder,
        singleLine = true,
        leadingIcon = { Icon(Icons.Default.Lock, contentDescription = null) },
        trailingIcon = {
            IconButton(onClick = { visible = !visible }) {
                Icon(
                    imageVector = if (visible) Icons.Filled.VisibilityOff else Icons.Filled.Visibility,
                    contentDescription = stringResource(
                        if (visible) R.string.password_hide else R.string.password_show,
                    ),
                )
            }
        },
        visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(
            keyboardType = KeyboardType.Password,
            capitalization = KeyboardCapitalization.None,
            autoCorrectEnabled = false,
        ),
        modifier = modifier,
    )
}
