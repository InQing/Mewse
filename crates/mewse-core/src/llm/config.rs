//! Level 1 独立敏感文件 `<app_data_dir>/ai_config.json` 读写、脱敏与档案管理。
//!
//! 物理隔离于 `app_config.json`、Level 2 书库目录与 Level 3 作品目录，永不进入云同步。

use std::path::{Path, PathBuf};

use uuid::Uuid;

use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::llm::endpoint::{resolve_endpoint_url, validate_custom_headers, validate_proxy_url};
use crate::llm::types::{
    LlmConfig, LlmErrorKind, LlmNetworkSettingsInput, LlmProfileInput, LlmProviderProfile,
    LLM_CONFIG_FILE_NAME, LLM_CONFIG_SCHEMA_VERSION, MAX_TIMEOUT_SECS, MIN_TIMEOUT_SECS,
};

/// 给定 `AppData` 根目录，返回独立 AI 配置文件路径。
pub fn llm_config_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(LLM_CONFIG_FILE_NAME)
}

fn new_profile_id() -> String {
    let raw = Uuid::new_v4().simple().to_string();
    format!("prof-{}", &raw[..8])
}

fn invalid_config(message: impl Into<String>) -> MewseError {
    MewseError::llm(LlmErrorKind::InvalidConfig, None, message, false)
}

fn backup_corrupt(path: &Path) {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let backup = path.with_file_name(format!("ai_config.corrupt-{stamp}.json"));
    let _ = std::fs::copy(path, &backup);
}

#[cfg(unix)]
fn tighten_file_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = std::fs::metadata(path) {
        let mut perms = meta.permissions();
        perms.set_mode(0o600);
        let _ = std::fs::set_permissions(path, perms);
    }
}

#[cfg(not(unix))]
fn tighten_file_permissions(_path: &Path) {}

fn normalize_temperature(value: Option<f32>) -> Option<f32> {
    value
        .filter(|v| v.is_finite())
        .map(|v| (v.clamp(0.0, 2.0) * 100.0).round() / 100.0)
}

fn normalize_max_tokens(value: Option<u32>) -> Option<u32> {
    value.filter(|&v| v > 0).map(|v| v.clamp(1, 200_000))
}

impl LlmConfig {
    /// 规范化配置并修复悬挂的 `default_profile_id`。
    pub fn normalized(mut self) -> Self {
        self.schema_version = LLM_CONFIG_SCHEMA_VERSION;
        self.timeout_secs = self.timeout_secs.clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS);
        self.proxy_url = self
            .proxy_url
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        for profile in &mut self.profiles {
            profile.temperature = normalize_temperature(profile.temperature);
            profile.max_tokens = normalize_max_tokens(profile.max_tokens);
        }

        if let Some(ref default_id) = self.default_profile_id {
            if !self.profiles.iter().any(|p| &p.id == default_id) {
                self.default_profile_id = self.profiles.first().map(|p| p.id.clone());
            }
        } else {
            self.default_profile_id = self.profiles.first().map(|p| p.id.clone());
        }

        self
    }

    /// 从磁盘加载；缺失返回 `Ok(None)`，损坏时备份原文件并返回 `CorruptionRecovered`。
    pub fn load(path: &Path) -> Result<Option<Self>> {
        if !path.exists() {
            return Ok(None);
        }
        let bytes = std::fs::read(path).map_err(|e| io_err("读取 AI 配置失败", &e))?;
        if bytes.iter().all(|b| b.is_ascii_whitespace()) {
            return Ok(None);
        }
        match serde_json::from_slice::<Self>(&bytes) {
            Ok(config) => Ok(Some(config.normalized())),
            Err(err) => {
                backup_corrupt(path);
                Err(MewseError::CorruptionRecovered {
                    message: format!("AI 配置无法解析，已备份原文件并重置：{err}"),
                })
            }
        }
    }

    /// 惰性读取或回落空默认配置（零磁盘污染，绝不阻断启动）。
    pub fn load_or_default(path: &Path) -> Result<Self> {
        match Self::load(path) {
            Ok(Some(cfg)) => Ok(cfg),
            Ok(None) | Err(MewseError::CorruptionRecovered { .. }) => Ok(Self::default()),
            Err(err) => Err(err),
        }
    }

    /// 原子写盘（Unix 下同步收紧文件权限至 `0600`）。
    pub fn save(&self, path: &Path) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|e| MewseError::internal_io(format!("序列化 AI 配置失败：{e}")))?;
        atomic_write(path, &bytes)?;
        tighten_file_permissions(path);
        Ok(())
    }

    /// 新建或更新供应商档案，返回最终保存的档案 ID。
    ///
    /// - 首个档案自动设为默认档案；
    /// - 更新已有档案时：`clear_api_key == true` 清空密钥；`api_key == None` 保留原密钥。
    pub fn upsert_profile(&mut self, input: LlmProfileInput, now_ms: i64) -> Result<String> {
        let existing_index = input
            .id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .and_then(|id| self.profiles.iter().position(|p| p.id == id));

        let existing_key = existing_index
            .and_then(|idx| self.profiles.get(idx))
            .map(|p| p.api_key.clone())
            .unwrap_or_default();

        let profile = build_profile_from_input(input, existing_key, now_ms)?;
        let id = profile.id.clone();

        if let Some(idx) = existing_index {
            self.profiles[idx] = profile;
        } else {
            self.profiles.push(profile);
        }

        if self.default_profile_id.is_none()
            || !self
                .default_profile_id
                .as_deref()
                .is_some_and(|def| self.profiles.iter().any(|p| p.id == def))
        {
            self.default_profile_id = Some(id.clone());
        }

        Ok(id)
    }

    /// 删除指定档案；若删除的是当前默认档案，则自动顺延至第一条或置 `None`。
    pub fn delete_profile(&mut self, profile_id: &str) -> Result<()> {
        let before = self.profiles.len();
        self.profiles.retain(|p| p.id != profile_id);
        if self.profiles.len() == before {
            return Err(MewseError::llm(
                LlmErrorKind::NotFound,
                None,
                format!("未找到模型档案：{profile_id}"),
                false,
            ));
        }
        if self.default_profile_id.as_deref() == Some(profile_id) {
            self.default_profile_id = self.profiles.first().map(|p| p.id.clone());
        }
        Ok(())
    }

    /// 切换默认模型档案。
    pub fn set_default_profile(&mut self, profile_id: &str) -> Result<()> {
        if !self.profiles.iter().any(|p| p.id == profile_id) {
            return Err(MewseError::llm(
                LlmErrorKind::NotFound,
                None,
                format!("未找到模型档案：{profile_id}"),
                false,
            ));
        }
        self.default_profile_id = Some(profile_id.to_string());
        Ok(())
    }

    /// 校验并更新代理模式、代理地址与超时设置。
    pub fn update_network_settings(&mut self, input: LlmNetworkSettingsInput) -> Result<()> {
        let proxy_url = validate_proxy_url(input.proxy_mode, input.proxy_url.as_deref())?;
        self.proxy_mode = input.proxy_mode;
        self.proxy_url = proxy_url;
        self.timeout_secs = input.timeout_secs.clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS);
        Ok(())
    }

    /// 查找指定档案，未传时回落至默认档案。
    pub fn resolve_profile(&self, profile_id: Option<&str>) -> Result<&LlmProviderProfile> {
        let target_id = profile_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or(self.default_profile_id.as_deref());

        let Some(id) = target_id else {
            return Err(MewseError::llm(
                LlmErrorKind::NotConfigured,
                None,
                "尚未配置可用模型，请先在「模型设置」中添加",
                false,
            ));
        };

        self.profiles.iter().find(|p| p.id == id).ok_or_else(|| {
            MewseError::llm(
                LlmErrorKind::NotConfigured,
                None,
                "所选模型档案不存在，请先在「模型设置」中重新选择",
                false,
            )
        })
    }
}

/// 将表单入参校验并组装为完整 `LlmProviderProfile`（同时用于保存与草稿态「测试连接」）。
pub(crate) fn build_profile_from_input(
    input: LlmProfileInput,
    fallback_api_key: String,
    now_ms: i64,
) -> Result<LlmProviderProfile> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(invalid_config("模型档案名称不能为空"));
    }
    let model = input.model.trim();
    if model.is_empty() {
        return Err(invalid_config("模型 ID 不能为空"));
    }
    let base_url = input.base_url.trim();
    // 提前校验 URL 合法性，防止非法地址落盘。
    let _ = resolve_endpoint_url(input.protocol, base_url, input.use_exact_endpoint)?;
    let custom_headers = validate_custom_headers(&input.custom_headers)?;

    let api_key = if input.clear_api_key {
        String::new()
    } else if let Some(new_key) = input.api_key {
        let trimmed = new_key.trim();
        if trimmed.is_empty() {
            fallback_api_key
        } else {
            trimmed.to_string()
        }
    } else {
        fallback_api_key
    };

    let id = input
        .id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(new_profile_id);

    Ok(LlmProviderProfile {
        id,
        name: name.to_string(),
        protocol: input.protocol,
        base_url: base_url.to_string(),
        use_exact_endpoint: input.use_exact_endpoint,
        model: model.to_string(),
        api_key,
        custom_headers,
        temperature: normalize_temperature(input.temperature),
        max_tokens: normalize_max_tokens(input.max_tokens),
        updated_at: now_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::types::{LlmProtocol, LlmProxyMode};

    fn sample_input(name: &str, api_key: Option<&str>) -> LlmProfileInput {
        LlmProfileInput {
            id: None,
            name: name.to_string(),
            protocol: LlmProtocol::OpenaiChat,
            base_url: "https://api.openai.com/v1".to_string(),
            use_exact_endpoint: false,
            model: "gpt-4o-mini".to_string(),
            api_key: api_key.map(ToOwned::to_owned),
            clear_api_key: false,
            custom_headers: Vec::new(),
            temperature: Some(0.8),
            max_tokens: Some(4096),
        }
    }

    #[test]
    fn roundtrip_save_load_and_key_preservation_rules() {
        let dir = crate::test_support::tempdir();
        let path = llm_config_path(dir.path());
        assert!(LlmConfig::load(&path).unwrap().is_none());

        let mut cfg = LlmConfig::load_or_default(&path).unwrap();
        assert!(cfg.profiles.is_empty());

        let id1 = cfg
            .upsert_profile(sample_input("主力", Some("sk-secret-key-9999")), 1000)
            .unwrap();
        assert_eq!(cfg.default_profile_id.as_deref(), Some(id1.as_str()));

        // 编辑不传 apiKey → 保留原密钥
        let mut edit_keep = sample_input("主力-改名", None);
        edit_keep.id = Some(id1.clone());
        cfg.upsert_profile(edit_keep, 2000).unwrap();
        assert_eq!(cfg.profiles[0].api_key, "sk-secret-key-9999");
        assert_eq!(cfg.profiles[0].name, "主力-改名");

        // 编辑传空白 apiKey → 同样保留原密钥
        let mut edit_blank = sample_input("主力-改名2", Some("   "));
        edit_blank.id = Some(id1.clone());
        cfg.upsert_profile(edit_blank, 2500).unwrap();
        assert_eq!(cfg.profiles[0].api_key, "sk-secret-key-9999");

        // 显式清空密钥
        let mut edit_clear = sample_input("本地免密", Some("ignored"));
        edit_clear.id = Some(id1.clone());
        edit_clear.clear_api_key = true;
        cfg.upsert_profile(edit_clear, 3000).unwrap();
        assert_eq!(cfg.profiles[0].api_key, "");

        cfg.save(&path).unwrap();
        let loaded = LlmConfig::load(&path).unwrap().unwrap();
        assert_eq!(loaded, cfg);

        // 视图永不含明文 Key
        let mut cfg2 = loaded;
        let id2 = cfg2
            .upsert_profile(sample_input("备用", Some("sk-topsecret-1234")), 4000)
            .unwrap();
        let view_json = serde_json::to_string(&cfg2.to_view()).unwrap();
        assert!(!view_json.contains("topsecret-1234"));
        assert!(view_json.contains("sk-****1234"));

        // 删除默认项自动顺延至第二项
        cfg2.delete_profile(&id1).unwrap();
        assert_eq!(cfg2.default_profile_id.as_deref(), Some(id2.as_str()));
        cfg2.delete_profile(&id2).unwrap();
        assert_eq!(cfg2.default_profile_id, None);
    }

    #[test]
    fn corrupt_ai_config_is_backed_up_and_recovers_to_default() {
        let dir = crate::test_support::tempdir();
        let path = llm_config_path(dir.path());
        std::fs::write(&path, b"{broken json").unwrap();

        let err = LlmConfig::load(&path).unwrap_err();
        assert!(matches!(err, MewseError::CorruptionRecovered { .. }));

        let backups: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .contains("ai_config.corrupt-")
            })
            .collect();
        assert_eq!(backups.len(), 1);

        let recovered = LlmConfig::load_or_default(&path).unwrap();
        assert_eq!(recovered, LlmConfig::default());
    }

    #[test]
    fn network_settings_clamp_timeout_and_validate_proxy() {
        let mut cfg = LlmConfig::default();
        assert!(cfg
            .update_network_settings(LlmNetworkSettingsInput {
                proxy_mode: LlmProxyMode::Manual,
                proxy_url: None,
                timeout_secs: 60,
            })
            .is_err());

        cfg.update_network_settings(LlmNetworkSettingsInput {
            proxy_mode: LlmProxyMode::Manual,
            proxy_url: Some("http://127.0.0.1:7890".into()),
            timeout_secs: 999,
        })
        .unwrap();
        assert_eq!(cfg.timeout_secs, MAX_TIMEOUT_SECS);
        assert_eq!(cfg.proxy_url.as_deref(), Some("http://127.0.0.1:7890"));
    }
}
