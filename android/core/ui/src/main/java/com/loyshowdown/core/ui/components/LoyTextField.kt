package com.loyshowdown.core.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 表单输入框（B54 W0 · ADR-342）。
 *
 * 为什么不用 M3 `OutlinedTextField`：其固有最小高度 56dp 且不暴露 `contentPadding`，
 * `Modifier.height(40.dp)` 会压裁文字；页面为改观感普遍传 `focusedBorderColor = Transparent`，
 * 结果每屏各写一套（社交 6 文件 / 账号 8 文件实测）。此处 `BasicTextField` + 自绘容器，
 * 高度/圆角/字号/描边全部走令牌——与 [LoySearchField] 同一技术路线。
 *
 * 当前实际实现效果：
 * - 单行最小高度 = `Tokens.Dimensions.SearchInputHeight`(40dp)，多行按内容增高；
 * - 描边 1dp：默认 `Divider` / 聚焦 `Primary` / 错误 `Error`；
 * - 占位文案走 `TextTertiary`，禁用态文字 `TextTertiary`（不用透明度）；
 * - `supportingText` 渲染在框体下方（错误时 `Error` 色），不挤压输入区。
 *
 * @param value 当前文本
 * @param onValueChange 文本变化回调（长度限制等由调用方决定）
 * @param placeholder 占位文案（空值时显示）
 * @param singleLine true = 单行（40dp 高）；false = 多行（[minLines]~[maxLines]）
 * @param minLines 多行最小行数（单行模式忽略）
 * @param maxLines 多行最大行数（单行模式忽略）
 * @param enabled 是否可编辑
 * @param isError 错误态（描边转 `Error`）
 * @param supportingText 辅助/错误说明（框体下方，`isError` 时取 `Error` 色）
 * @param leadingIcon 前置图标槽
 * @param trailingIcon 尾随槽（如「添加」按钮；会撑高单行框，按需使用）
 * @param label 字段名（**静态标签**，渲染在框体上方；不是 M3 浮动 label——本项目表单标签历来外置）
 * @param keyboardOptions 键盘类型/IME 动作（如 `ImeAction.Done`）
 * @param keyboardActions 键盘动作回调（如 `onDone` 提交）
 * @param visualTransformation 显示变换（密码掩码用 `PasswordVisualTransformation()`）
 * @param readOnly 只读（仍可聚焦/可点，用于「点开下拉/弹层」的锚点字段；不弹键盘、不收输入）
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007/008（取 Tokens / LoyThemeColors）、L1-009（无组合期建对象外的重活）
 */
@Composable
fun LoyTextField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    singleLine: Boolean = true,
    minLines: Int = 1,
    maxLines: Int = if (singleLine) 1 else 4,
    enabled: Boolean = true,
    isError: Boolean = false,
    supportingText: String? = null,
    leadingIcon: (@Composable () -> Unit)? = null,
    trailingIcon: (@Composable () -> Unit)? = null,
    label: String? = null,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    readOnly: Boolean = false,
) {
    var focused by remember { mutableStateOf(false) }
    val borderColor = when {
        isError -> LoyThemeColors.Error
        focused -> LoyThemeColors.Primary
        else -> LoyThemeColors.Divider
    }
    val textColor = if (enabled) LoyThemeColors.TextPrimary else LoyThemeColors.TextTertiary

    Column(modifier = modifier) {
        if (label != null) {
            Text(
                text = label,
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
        }
        Surface(
            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            color = LoyThemeColors.Surface,
            border = BorderStroke(Tokens.Spacing.Hairline, borderColor),
            modifier = Modifier
                .fillMaxWidth()
                .then(
                    if (singleLine) Modifier.heightIn(min = LoyControlSpecs.TextFieldMinHeight)
                    else Modifier,
                ),
        ) {
            Row(
                verticalAlignment = if (singleLine) Alignment.CenterVertically else Alignment.Top,
                modifier = Modifier.padding(
                    horizontal = Tokens.Spacing.Md,
                    vertical = Tokens.Spacing.Sm,
                ),
            ) {
                if (leadingIcon != null) {
                    leadingIcon()
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                }
                Box(modifier = Modifier.weight(1f)) {
                    if (value.isEmpty() && placeholder != null) {
                        Text(
                            text = placeholder,
                            fontSize = LoyControlSpecs.TextFieldFontSize,
                            color = LoyThemeColors.TextTertiary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    BasicTextField(
                        value = value,
                        onValueChange = onValueChange,
                        readOnly = readOnly,
                        enabled = enabled,
                        singleLine = singleLine,
                        minLines = minLines,
                        maxLines = maxLines,
                        keyboardOptions = keyboardOptions,
                        keyboardActions = keyboardActions,
                        visualTransformation = visualTransformation,
                        textStyle = TextStyle(
                            fontSize = LoyControlSpecs.TextFieldFontSize,
                            lineHeight = (
                                LoyControlSpecs.TextFieldFontSize.value *
                                    LoyControlSpecs.TextFieldLineHeight
                                ).sp,
                            color = textColor,
                        ),
                        cursorBrush = SolidColor(LoyThemeColors.Primary),
                        modifier = Modifier
                            .fillMaxWidth()
                            .onFocusChanged { focused = it.isFocused },
                    )
                }
                if (trailingIcon != null) {
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    trailingIcon()
                }
            }
        }
        if (supportingText != null) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = supportingText,
                fontSize = Tokens.Text.CaptionSize,
                color = if (isError) LoyThemeColors.Error else LoyThemeColors.TextTertiary,
                modifier = Modifier.padding(start = Tokens.Spacing.Xs),
            )
        }
    }
}
