# ── JNA（原生互操作层，2026-09-25 v1.0.15 闪退修复）──────────────────────────
# JNA 5.14.0 的 AAR **不提供 consumer keep 规则**（实测 AAR 内无 proguard.txt），
# release 开启 R8 后 `com.sun.jna.Pointer` 的 `long peer` 字段被改名
# （R8 mapping 实证：`long peer -> f`），而 jnidispatch 的 Native.initIDs 用
# GetFieldID("peer") 取该字段，取不到即抛：
#   java.lang.UnsatisfiedLinkError: Can't obtain peer field ID for class com.sun.jna.Pointer
#   at com.sun.jna.Native.initIDs → Native.<clinit>
# 表现为「装完点开即闪退」。实机（小米 23127PN0CC / Android 16）与模拟器同栈复现。
# JNA 全量反射访问其类与成员（peer 字段 / Structure 布局 / Library 接口方法名），
# 故必须整包保留。
-keep class com.sun.jna.** { *; }
-keepclassmembers class * extends com.sun.jna.** { public *; }
-dontwarn java.awt.**

# ── UniFFI 生成绑定（包名 uniffi.loy_showdown_ffi，2026-09-25 修正）────────────
# ⚠️ 原规则写作 `com.loyshowdown.uniffi.**`，与生成器实际输出的包名
# `uniffi.loy_showdown_ffi`（见 core/data/.../uniffi/loy_showdown_ffi/）不匹配
# —— 该规则匹配不到任何类，等于没生效（R8 mapping 实证 UniffiLib 接口被改名成 M6.r、
# RustBuffer 被 R8 移除）。UniFFI 经 JNA 反射调用：Library 接口的方法名映射原生符号名、
# @Structure.FieldOrder 按字段名读写结构体，一旦改名即运行期解析失败
# （历史报错形态：「Error looking up function 'uniffi_loy_showdown_ffi_…'」）。
-keep class uniffi.** { *; }

# ── Gson 反射模型（2026-10-17 v1.0.19/1.0.20 release 登录闪退修复）────────────
# Gson 经**字段名反射**把 JSON 键映射到模型字段，R8 对字段改名/裁剪后映射全部落空：
# 解析"成功"但字段全 null（Gson 绕过 Kotlin 构造器，非空声明不设防）。
# 实证（模拟器同栈复现，1.0.19 与 1.0.20 release 均中招）：
#   [AuthRepository.login] 登录成功: accountId=null
#   java.lang.NullPointerException: Parameter specified as non-null is null:
#     method j3.i4.a, parameter name   ← ProfileScreen 把 account.username 传给
#     AuthorAvatar(name: String) 非空参数；登录/会话恢复两路均触发
#     ⇒ 表现为「登录即闪退、之后每次启动都闪退」（1.0.16 起同样签名的历史崩溃同根）。
# 与上方 JNA / UniFFI 同属「R8 破坏反射」病类。凡进入 gson.fromJson(x, T::class.java)
# 的模型类，字段名即契约，必须保名不裁剪；新增 Gson 模型时在此登记。
-keepattributes Signature
-keepattributes *Annotation*
-keep class com.google.gson.reflect.TypeToken { *; }
-keep class * extends com.google.gson.reflect.TypeToken
-keepclassmembers class * { @com.google.gson.annotations.SerializedName <fields>; }
# AuthRepository 会话模型（login / refresh / auth/me / 本地快照四路共用）
-keepclassmembers class com.loyshowdown.core.data.repository.AuthRepository$Account { <fields>; }
-keepclassmembers class com.loyshowdown.core.data.repository.AuthRepository$Player { <fields>; }
-keepclassmembers class com.loyshowdown.core.data.repository.AuthRepository$Session { <fields>; }
# 识别样本队列（SampleQueueStore，TypeToken<List<Entry>> 泛型解析同样依赖 Signature）
-keepclassmembers class com.loyshowdown.app.data.SampleQueueStore$Entry { <fields>; }

# ── 组件按「字符串 ComponentName」启动（2026-11-22 羁绊排行采集/悬浮助手）────────
# 这些 Service 由 `Intent().setComponent(ComponentName(pkg, "<全限定名>"))` 拉起
# （feature:account 开发者卡、采集服务内部互相拉起），Java 侧没有静态引用；
# 虽然 manifest 也声明了它们（R8 会把 manifest 组件当入口保留，一般不会剥），
# 一旦哪天入口写法变化或改由 adb 拉起，改名即 `ClassNotFoundException`。
# 这里显式保名（成员不保，体积影响可忽略）。
-keep class com.loyshowdown.app.harvest.** { *; }
-keep class com.loyshowdown.app.capture.ProtocolCaptureVpnService { *; }
-keep class com.loyshowdown.app.overlay.AccessibilityCaptureService { *; }
-keep class com.loyshowdown.app.overlay.FloatingBallService { *; }
