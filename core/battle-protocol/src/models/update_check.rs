//! 更新检查协议契约（/check-update 请求/响应、灰度级别）。
//!
//! ## 热更新策略（决策项确认，2026-09-01）
//!
//! 不设独立 HotUpdateService，更新链路由「协议契约 + 服务端路由 + 客户端消费」
//! 三层组成，各司其职：
//! 1. **应用发版**（APK）：Android 走应用商店分发（forceUpdate 强制 / 可选更新），
//!    服务端 `/app/latest` 登记最新版本（当前占位 [TODO]）；force_update 字段
//!    声明全局最低版本（global_min_app_version），客户端兜底校验
//!    `is_local_app_version_too_low`。
//! 2. **数据包热更**（数据版）：`/check-update` 按权威库版本三键
//!    （active_pack_version / data_build_id）判定 → `data_update`（version / build_id /
//!    download_base_url / data_sha256 / files 清单，`supports_incremental` 判增量）；
//!    客户端（Android SettingsViewModel / Web BFF）拉取后经数据文件接口
//!    （FFI 导入）落库。
//! 3. **映射补丁**（counter_skills 等）：服务端 `/counter-skills` 下发 + `/ws/notifications`
//!    广播 + mapping_auto_fixer 自动修复；客户端启动时拉取增量，无需发版。
//!
//! 灰度（gray_level）见 [GrayLevel]：canonical（全量）/ gray（灰度期，由
//! feature_flags.gray_update + 客户端 hash 分桶）/ whitelist（白名单，预留）。
use crate::utils::version_compare::semver_less_than;

/// 更新动作类型。
pub enum UpdateAction {
    ForceUpdate,
    HotUpdate,
    None,
}

/// 灰度级别。
pub enum GrayLevel {
    Canonical,
    Gray,
    Whitelist,
}

/// POST /check-update 请求体。
pub struct UpdateCheckRequest {
    pub app_version: String,
    pub client_id: String,
    pub packs: Vec<PackVersionInfo>,
    pub app_version_code: i32,
    pub data_version: String,
    pub data_build_id: String,
    pub platform: String,
}

/// 客户端上报的单个数据包版本信息。
pub struct PackVersionInfo {
    pub family_id: String,
    pub version: String,
    pub build_id: String,
    pub assets_hash: Option<String>,
}

/// POST /check-update 响应体。
pub struct UpdateCheckResponse {
    pub action: UpdateAction,
    pub global_min_app_version: String,
    pub force_update: Option<ForceUpdateInfo>,
    pub hot_update: Option<HotUpdateInfo>,
    pub gray_level: GrayLevel,
    pub message: String,
    pub data_update: Option<DataUpdateInfo>,
    pub app_update: Option<AppUpdateInfo>,
}

impl UpdateCheckResponse {
    /// 客户端兜底校验：本地 appVersion 是否低于服务端声明的 globalMinAppVersion。
    pub fn is_local_app_version_too_low(&self, local_app_version: &str) -> bool {
        if self.global_min_app_version.is_empty() {
            return false;
        }
        semver_less_than(local_app_version, &self.global_min_app_version)
    }
}

/// 数据包更新动作。
pub enum DataUpdateAction {
    HotUpdate,
    None,
}

/// APK 更新动作。
pub enum AppUpdateAction {
    ForceUpdate,
    OptionalUpdate,
    None,
}

/// 数据包热更新详情。
pub struct DataUpdateInfo {
    pub action: DataUpdateAction,
    pub version: String,
    pub build_id: String,
    pub download_base_url: String,
    pub data_sha256: String,
    pub files: Option<Vec<FileEntry>>,
    pub gray_level: GrayLevel,
    pub min_app_version: String,
}

impl DataUpdateInfo {
    /// 是否支持增量更新。
    pub fn supports_incremental(&self) -> bool {
        self.files.as_ref().map_or(false, |f| !f.is_empty())
    }

    /// 客户端兜底校验。
    pub fn is_local_app_version_too_low(&self, local_app_version: &str) -> bool {
        if self.min_app_version.is_empty() {
            return false;
        }
        semver_less_than(local_app_version, &self.min_app_version)
    }
}

/// APK 更新详情。
pub struct AppUpdateInfo {
    pub action: AppUpdateAction,
    pub version: String,
    pub version_code: i32,
    pub apk_url: String,
    pub apk_sha256: String,
    pub apk_size: i32,
    pub min_app_version: String,
    pub min_data_version: String,
    pub platform: String,
    pub release_notes: String,
    pub gray_level: GrayLevel,
}

#[allow(dead_code)]
fn default_platform() -> String {
    "android".to_string()
}

/// 强制更新详情。
pub struct ForceUpdateInfo {
    pub min_app_version: String,
    pub reason: String,
    pub store_url: String,
}

/// 热更新详情。
pub struct HotUpdateInfo {
    pub family_id: String,
    pub version: String,
    pub build_id: String,
    pub download_url: String,
    pub sha256: String,
    pub file_size: i32,
    pub min_client_version: String,
    pub gray_level: GrayLevel,
    pub manifest_url: Option<String>,
    pub file_base_url: Option<String>,
    pub files: Option<Vec<FileEntry>>,
    pub asset_base_url: Option<String>,
    pub assets: Option<Vec<FileEntry>>,
}

impl HotUpdateInfo {
    /// 是否支持增量更新。
    pub fn supports_incremental(&self) -> bool {
        self.files.is_some() && self.file_base_url.is_some()
    }

    /// 是否有资源更新。
    pub fn has_assets_update(&self) -> bool {
        self.asset_base_url.is_some()
            && self.assets.as_ref().map_or(false, |a| !a.is_empty())
    }

    /// 客户端兜底校验。
    pub fn is_local_app_version_too_low(&self, local_app_version: &str) -> bool {
        if self.min_client_version.is_empty() {
            return false;
        }
        semver_less_than(local_app_version, &self.min_client_version)
    }
}

/// 文件条目。
pub struct FileEntry {
    pub path: String,
    pub sha256: String,
    pub size: i32,
    pub category: String,
}

#[allow(dead_code)]
fn default_category() -> String {
    "data".to_string()
}