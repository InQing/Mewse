//! 「织意寻词」离线资源包远端多源下载、SHA-256 强制校验与安全解压安装。
//!
//! 约束：
//! - 严格遵守 `#![forbid(unsafe_code)]`，禁用 `unwrap()`；
//! - 全程流式落盘至同级临时文件，支持随时取消并在任何失败/取消路径彻底清理临时产物；
//! - 仅提取匹配 [`SEMANTIC_PACK_FILES`] 白名单的 4 个文件名，天然免疫 Zip Slip 目录穿越；
//! - 解压后校验 `MWRDIDX3` 索引魔数并原子替换写入 Level 1 目录。

use std::collections::HashSet;
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use uuid::Uuid;
use zip::ZipArchive;

use crate::error::{io_err, MewseError, Result};
use crate::semantic::index::inspect_index_header;
use crate::semantic::types::{
    SemanticDownloadProgress, SEMANTIC_INDEX_FILE, SEMANTIC_PACK_EXPECTED_BYTES,
    SEMANTIC_PACK_FILES,
};

/// 单个流式下载缓冲区大小（64 KiB）。
const DOWNLOAD_CHUNK_BYTES: usize = 64 * 1024;

/// 进度事件节流间隔（毫秒）与最小增量字节（256 KiB）。
const PROGRESS_INTERVAL_MS: u128 = 120;
const PROGRESS_STEP_BYTES: u64 = 256 * 1024;

/// 单文件最大解压字节上限（200 MiB），防御恶意 Zip Bomb。
const MAX_ENTRY_BYTES: u64 = 200 * 1024 * 1024;

/// 远端下载源描述符（有序容错列表，后续可直接追加 ModelScope 等国内源）。
#[derive(Debug, Clone, Copy)]
pub struct SemanticDownloadSource {
    pub id: &'static str,
    pub label: &'static str,
    pub url: &'static str,
}

/// 内置有序下载源列表。
pub const SEMANTIC_PACK_SOURCES: &[SemanticDownloadSource] = &[SemanticDownloadSource {
    id: "github-release-v1",
    label: "GitHub Releases",
    url: "https://github.com/InQing/Mewse/releases/download/reverse-dict-v1/mewse-reverse-dict-v1.zip",
}];

/// RAII 临时路径清理守卫：确保任何错误/提前返回路径都不残留 `.mewse.tmp`。
struct TempFileGuard(Option<PathBuf>);

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self(Some(path))
    }

    fn path(&self) -> &Path {
        match self.0.as_ref() {
            Some(p) => p.as_path(),
            None => Path::new(""),
        }
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(p) = self.0.take() {
            let _ = fs::remove_file(p);
        }
    }
}

struct TempDirGuard(Option<PathBuf>);

impl TempDirGuard {
    fn new(path: PathBuf) -> Self {
        Self(Some(path))
    }

    fn path(&self) -> &Path {
        match self.0.as_ref() {
            Some(p) => p.as_path(),
            None => Path::new(""),
        }
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        if let Some(p) = self.0.take() {
            let _ = fs::remove_dir_all(p);
        }
    }
}

/// 执行多源流式下载、可选 SHA-256 强制校验、安全白名单解压与原子安装。
pub fn download_and_extract_pack<F>(
    pack_dir: &Path,
    sources: &[SemanticDownloadSource],
    expected_sha256: Option<&str>,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<Vec<String>>
where
    F: FnMut(SemanticDownloadProgress),
{
    if sources.is_empty() {
        return Err(MewseError::internal_io("未配置可用的离线词库下载源"));
    }

    fs::create_dir_all(pack_dir).map_err(|e| io_err("创建织意寻词离线资源目录失败", &e))?;

    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .user_agent("Mewse-Desktop/0.1")
        .build()
        .map_err(|e| MewseError::internal_io(format!("初始化下载客户端失败：{e}")))?;

    let nonce = Uuid::new_v4().simple().to_string();
    let tmp_zip_guard =
        TempFileGuard::new(pack_dir.join(format!(".download-{nonce}.zip.mewse.tmp")));

    let mut last_error: Option<MewseError> = None;
    let mut succeeded_source: Option<&SemanticDownloadSource> = None;
    let mut downloaded_total = 0u64;
    let mut computed_sha256 = String::new();

    for src in sources {
        if cancel_flag.load(Ordering::SeqCst) {
            emit_cancelled(&mut on_progress, src.label);
            return Err(MewseError::internal_io("已取消下载"));
        }

        match download_from_single_source(
            &client,
            src,
            tmp_zip_guard.path(),
            cancel_flag,
            &mut on_progress,
        ) {
            Ok((bytes, sha_hex)) => {
                downloaded_total = bytes;
                computed_sha256 = sha_hex;
                succeeded_source = Some(src);
                break;
            }
            Err(err) => {
                let _ = fs::remove_file(tmp_zip_guard.path());
                if cancel_flag.load(Ordering::SeqCst) || err.to_string().contains("已取消下载")
                {
                    emit_cancelled(&mut on_progress, src.label);
                    return Err(MewseError::internal_io("已取消下载"));
                }
                last_error = Some(err);
            }
        }
    }

    let active_source = match succeeded_source {
        Some(s) => s,
        None => {
            return Err(last_error.unwrap_or_else(|| {
                MewseError::internal_io("无法下载离线词库，请检查网络后重试或改用本地导入")
            }));
        }
    };

    if cancel_flag.load(Ordering::SeqCst) {
        emit_cancelled(&mut on_progress, active_source.label);
        return Err(MewseError::internal_io("已取消下载"));
    }

    // 校验 SHA-256
    on_progress(SemanticDownloadProgress {
        stage: "verifying".to_string(),
        source_label: active_source.label.to_string(),
        downloaded_bytes: downloaded_total,
        total_bytes: Some(downloaded_total),
        percent: 92,
        message: "正在校验完整性…".to_string(),
    });

    if let Some(expected) = expected_sha256 {
        let normalized_expected = expected.trim().to_ascii_lowercase();
        if !normalized_expected.is_empty() && computed_sha256 != normalized_expected {
            return Err(MewseError::internal_io(
                "下载文件校验未通过（SHA-256 不一致），已丢弃临时文件，请重试或改用本地导入",
            ));
        }
    }

    // 安全解压白名单文件至临时目录
    on_progress(SemanticDownloadProgress {
        stage: "extracting".to_string(),
        source_label: active_source.label.to_string(),
        downloaded_bytes: downloaded_total,
        total_bytes: Some(downloaded_total),
        percent: 95,
        message: "正在解压安装…".to_string(),
    });

    let stage_dir_guard = TempDirGuard::new(pack_dir.join(format!(".extract-{nonce}.mewse.tmp")));
    fs::create_dir_all(stage_dir_guard.path()).map_err(|e| io_err("创建临时解压目录失败", &e))?;

    extract_whitelisted_files(tmp_zip_guard.path(), stage_dir_guard.path())?;

    // 校验 4 个必需文件齐备且索引头为 MWRDIDX3
    for &name in &SEMANTIC_PACK_FILES {
        let p = stage_dir_guard.path().join(name);
        let ok = fs::metadata(&p)
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false);
        if !ok {
            return Err(MewseError::internal_io(format!(
                "压缩包内容不完整，缺少必需文件：{name}"
            )));
        }
    }
    inspect_index_header(&stage_dir_guard.path().join(SEMANTIC_INDEX_FILE))?;

    // 原子替换安装到目标目录
    let mut imported_files = Vec::with_capacity(SEMANTIC_PACK_FILES.len());
    for &name in &SEMANTIC_PACK_FILES {
        let src = stage_dir_guard.path().join(name);
        let dst = pack_dir.join(name);
        replace_extracted_file(&src, &dst)?;
        imported_files.push(name.to_string());
    }

    on_progress(SemanticDownloadProgress {
        stage: "done".to_string(),
        source_label: active_source.label.to_string(),
        downloaded_bytes: downloaded_total,
        total_bytes: Some(downloaded_total),
        percent: 100,
        message: "安装完成".to_string(),
    });

    Ok(imported_files)
}

fn download_from_single_source<F>(
    client: &reqwest::blocking::Client,
    source: &SemanticDownloadSource,
    tmp_zip: &Path,
    cancel_flag: &AtomicBool,
    on_progress: &mut F,
) -> Result<(u64, String)>
where
    F: FnMut(SemanticDownloadProgress),
{
    let mut resp = client.get(source.url).send().map_err(|e| {
        MewseError::internal_io(format!(
            "连接 {} 失败：{e}。如直连较慢可稍后重试或改用本地导入",
            source.label
        ))
    })?;

    if !resp.status().is_success() {
        return Err(MewseError::internal_io(format!(
            "从 {} 下载失败（HTTP {}）",
            source.label,
            resp.status().as_u16()
        )));
    }

    let content_len = resp.content_length().filter(|&len| len > 0).or_else(|| {
        if source.url.starts_with("https://") {
            Some(SEMANTIC_PACK_EXPECTED_BYTES)
        } else {
            None
        }
    });

    let mut file = File::create(tmp_zip).map_err(|e| io_err("创建临时下载文件失败", &e))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; DOWNLOAD_CHUNK_BYTES];
    let mut downloaded = 0u64;
    let mut last_emit_at = Instant::now();
    let mut last_emit_bytes = 0u64;

    on_progress(SemanticDownloadProgress {
        stage: "downloading".to_string(),
        source_label: source.label.to_string(),
        downloaded_bytes: 0,
        total_bytes: content_len,
        percent: 0,
        message: format_download_message(0, content_len),
    });

    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err(MewseError::internal_io("已取消下载"));
        }

        let n = resp
            .read(&mut buf)
            .map_err(|e| MewseError::internal_io(format!("下载中断：{e}")))?;
        if n == 0 {
            break;
        }

        file.write_all(&buf[..n])
            .map_err(|e| io_err("写入临时下载文件失败", &e))?;
        hasher.update(&buf[..n]);
        downloaded += n as u64;

        let elapsed_ms = last_emit_at.elapsed().as_millis();
        if elapsed_ms >= PROGRESS_INTERVAL_MS
            || downloaded.saturating_sub(last_emit_bytes) >= PROGRESS_STEP_BYTES
        {
            let pct = compute_download_percent(downloaded, content_len);
            on_progress(SemanticDownloadProgress {
                stage: "downloading".to_string(),
                source_label: source.label.to_string(),
                downloaded_bytes: downloaded,
                total_bytes: content_len,
                percent: pct,
                message: format_download_message(downloaded, content_len),
            });
            last_emit_at = Instant::now();
            last_emit_bytes = downloaded;
        }
    }

    file.flush()
        .map_err(|e| io_err("刷新临时下载文件失败", &e))?;
    file.sync_all()
        .map_err(|e| io_err("同步临时下载文件失败", &e))?;

    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        let _ = write!(&mut hex, "{b:02x}");
    }

    Ok((downloaded, hex))
}

fn extract_whitelisted_files(zip_path: &Path, stage_dir: &Path) -> Result<()> {
    let file = File::open(zip_path).map_err(|e| io_err("打开临时压缩包失败", &e))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| MewseError::internal_io(format!("压缩包已损坏，无法解压：{e}")))?;

    let whitelist: HashSet<&str> = SEMANTIC_PACK_FILES.iter().copied().collect();
    let mut extracted: HashSet<String> = HashSet::new();

    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|e| MewseError::internal_io(format!("读取压缩包条目失败：{e}")))?;
        if entry.is_dir() {
            continue;
        }

        // 仅截取 `/` 或 `\` 后的文件名做白名单匹配，彻底免疫路径穿越（Zip Slip）。
        let base_name = entry
            .name()
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("")
            .to_string();
        if !whitelist.contains(base_name.as_str()) || extracted.contains(&base_name) {
            continue;
        }

        if entry.size() > MAX_ENTRY_BYTES {
            return Err(MewseError::internal_io(format!(
                "压缩包内文件体积异常（{base_name}），已中止解压"
            )));
        }

        let out_path = stage_dir.join(&base_name);
        let mut out_file =
            File::create(&out_path).map_err(|e| io_err("创建解压目标文件失败", &e))?;
        let mut limited = entry.take(MAX_ENTRY_BYTES + 1);
        let copied = std::io::copy(&mut limited, &mut out_file)
            .map_err(|e| io_err("解压离线资源文件失败", &e))?;
        if copied > MAX_ENTRY_BYTES {
            return Err(MewseError::internal_io(format!(
                "解压文件超出安全大小上限（{base_name}）"
            )));
        }
        out_file
            .flush()
            .map_err(|e| io_err("刷新解压文件失败", &e))?;
        out_file
            .sync_all()
            .map_err(|e| io_err("同步解压文件失败", &e))?;
        extracted.insert(base_name);
    }

    Ok(())
}

fn replace_extracted_file(src: &Path, dst: &Path) -> Result<()> {
    if let Err(err) = fs::rename(src, dst) {
        return Err(io_err("安装离线资源文件失败", &err));
    }
    Ok(())
}

fn compute_download_percent(downloaded: u64, total: Option<u64>) -> u8 {
    match total {
        Some(t) if t > 0 => ((downloaded.saturating_mul(90)) / t).min(90) as u8,
        _ => 0,
    }
}

fn format_download_message(downloaded: u64, total: Option<u64>) -> String {
    let dl_mb = (downloaded as f64) / (1024.0 * 1024.0);
    match total {
        Some(t) if t > 0 => {
            let total_mb = (t as f64) / (1024.0 * 1024.0);
            format!("正在下载 {dl_mb:.1} / {total_mb:.1} MB")
        }
        _ => format!("正在下载 {dl_mb:.1} MB"),
    }
}

fn emit_cancelled<F: FnMut(SemanticDownloadProgress)>(on_progress: &mut F, label: &str) {
    on_progress(SemanticDownloadProgress {
        stage: "cancelled".to_string(),
        source_label: label.to_string(),
        downloaded_bytes: 0,
        total_bytes: None,
        percent: 0,
        message: "已取消下载".to_string(),
    });
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Cursor};
    use std::net::TcpListener;
    use std::sync::Arc;
    use std::thread;

    use zip::write::FileOptions;
    use zip::ZipWriter;

    use super::*;
    use crate::semantic::encoder::EMBEDDING_DIM;
    use crate::semantic::index::INDEX_MAGIC;

    fn make_mini_valid_zip() -> (Vec<u8>, String) {
        let entries_json = serde_json::to_vec(&serde_json::json!([
            {
                "word": "清辉",
                "source": "ci",
                "freq": 10,
                "pinyin": "",
                "derivation": "",
                "display_desc": "清朗的月光。",
                "core_desc": "清朗的月光"
            }
        ]))
        .unwrap();
        let cfg = b"{}";
        let mut idx_bytes = Vec::new();
        idx_bytes.extend_from_slice(INDEX_MAGIC);
        idx_bytes.extend_from_slice(&(EMBEDDING_DIM as u32).to_le_bytes());
        idx_bytes.extend_from_slice(&1u32.to_le_bytes());
        idx_bytes.extend_from_slice(&(cfg.len() as u32).to_le_bytes());
        idx_bytes.extend_from_slice(&(entries_json.len() as u32).to_le_bytes());
        idx_bytes.extend_from_slice(cfg);
        idx_bytes.extend_from_slice(&entries_json);
        idx_bytes.extend_from_slice(&1.0f32.to_le_bytes());
        idx_bytes.extend(std::iter::repeat_n(0u8, EMBEDDING_DIM));

        let mut zip_buf = Vec::new();
        {
            let mut zw = ZipWriter::new(Cursor::new(&mut zip_buf));
            let opts =
                FileOptions::<()>::default().compression_method(zip::CompressionMethod::Stored);
            zw.start_file("mewse-reverse-dict-v1/mewse-rdict.bin", opts)
                .unwrap();
            zw.write_all(&idx_bytes).unwrap();
            zw.start_file("mewse-reverse-dict-v1/model.safetensors", opts)
                .unwrap();
            zw.write_all(b"weights").unwrap();
            zw.start_file("mewse-reverse-dict-v1/config.json", opts)
                .unwrap();
            zw.write_all(b"{}").unwrap();
            zw.start_file("mewse-reverse-dict-v1/tokenizer.json", opts)
                .unwrap();
            zw.write_all(b"{}").unwrap();
            // 恶意穿越路径条目应被白名单直接忽略
            zw.start_file("../evil.txt", opts).unwrap();
            zw.write_all(b"nope").unwrap();
            zw.finish().unwrap();
        }

        let mut hasher = Sha256::new();
        hasher.update(&zip_buf);
        let digest = hasher.finalize();
        let mut hex = String::new();
        for b in digest {
            let _ = write!(&mut hex, "{b:02x}");
        }
        (zip_buf, hex)
    }

    fn spawn_http_once(
        status_line: &'static str,
        body: Vec<u8>,
    ) -> (String, thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line) {
                    if n == 0 || line == "\r\n" || line == "\n" {
                        break;
                    }
                    line.clear();
                }
                let header = format!(
                    "HTTP/1.1 {status_line}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
            }
        });
        (format!("http://{addr}/pack.zip"), handle)
    }

    fn assert_no_temp_artifacts(dir: &Path) {
        if !dir.exists() {
            return;
        }
        for entry in fs::read_dir(dir).unwrap() {
            let name = entry.unwrap().file_name().to_string_lossy().to_string();
            assert!(!name.contains(".mewse.tmp"), "残留临时产物：{name}");
        }
    }

    #[test]
    fn download_verify_and_extract_succeeds_with_progress() {
        let dir = crate::test_support::tempdir();
        let pack_dir = dir.path().join("reverse-dict");
        let (zip_bytes, sha) = make_mini_valid_zip();
        let (url, handle) = spawn_http_once("200 OK", zip_bytes);

        let url_leak: &'static str = Box::leak(url.into_boxed_str());
        let sources = [SemanticDownloadSource {
            id: "local",
            label: "LocalTest",
            url: url_leak,
        }];
        let cancel = AtomicBool::new(false);
        let mut stages = Vec::new();

        let files = download_and_extract_pack(&pack_dir, &sources, Some(&sha), &cancel, |p| {
            stages.push(p.stage);
        })
        .unwrap();
        handle.join().unwrap();

        assert_eq!(files.len(), 4);
        for name in SEMANTIC_PACK_FILES {
            assert!(pack_dir.join(name).is_file());
        }
        assert!(!dir.path().join("evil.txt").exists());
        assert!(stages.contains(&"downloading".to_string()));
        assert!(stages.contains(&"verifying".to_string()));
        assert!(stages.contains(&"extracting".to_string()));
        assert_eq!(stages.last().map(String::as_str), Some("done"));
        assert_no_temp_artifacts(&pack_dir);
    }

    #[test]
    fn download_rejects_sha256_mismatch_and_leaves_no_artifacts() {
        let dir = crate::test_support::tempdir();
        let pack_dir = dir.path().join("reverse-dict");
        let (zip_bytes, _sha) = make_mini_valid_zip();
        let (url, handle) = spawn_http_once("200 OK", zip_bytes);

        let url_leak: &'static str = Box::leak(url.into_boxed_str());
        let sources = [SemanticDownloadSource {
            id: "local",
            label: "LocalTest",
            url: url_leak,
        }];
        let cancel = AtomicBool::new(false);

        let err = download_and_extract_pack(
            &pack_dir,
            &sources,
            Some("0000000000000000000000000000000000000000000000000000000000000000"),
            &cancel,
            |_| {},
        )
        .unwrap_err();
        handle.join().unwrap();

        assert!(err.to_string().contains("SHA-256"));
        assert!(!pack_dir.join(SEMANTIC_INDEX_FILE).exists());
        assert_no_temp_artifacts(&pack_dir);
    }

    #[test]
    fn download_falls_back_to_second_source_on_http_error() {
        let dir = crate::test_support::tempdir();
        let pack_dir = dir.path().join("reverse-dict");
        let (zip_bytes, sha) = make_mini_valid_zip();
        let (bad_url, bad_handle) = spawn_http_once("500 Internal Server Error", b"err".to_vec());
        let (ok_url, ok_handle) = spawn_http_once("200 OK", zip_bytes);

        let bad_leak: &'static str = Box::leak(bad_url.into_boxed_str());
        let ok_leak: &'static str = Box::leak(ok_url.into_boxed_str());
        let sources = [
            SemanticDownloadSource {
                id: "bad",
                label: "BadSource",
                url: bad_leak,
            },
            SemanticDownloadSource {
                id: "ok",
                label: "GoodSource",
                url: ok_leak,
            },
        ];
        let cancel = AtomicBool::new(false);

        let files =
            download_and_extract_pack(&pack_dir, &sources, Some(&sha), &cancel, |_| {}).unwrap();
        bad_handle.join().unwrap();
        ok_handle.join().unwrap();

        assert_eq!(files.len(), 4);
        assert!(pack_dir.join(SEMANTIC_INDEX_FILE).is_file());
        assert_no_temp_artifacts(&pack_dir);
    }

    #[test]
    fn download_can_be_cancelled_and_cleans_temp_file() {
        let dir = crate::test_support::tempdir();
        let pack_dir = dir.path().join("reverse-dict");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_clone = Arc::clone(&cancel);

        let server = thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line) {
                    if n == 0 || line == "\r\n" || line == "\n" {
                        break;
                    }
                    line.clear();
                }
                let chunk = vec![b'x'; 64 * 1024];
                let total = chunk.len() * 8;
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {total}\r\nConnection: close\r\n\r\n"
                );
                let _ = stream.write_all(header.as_bytes());
                for _ in 0..8 {
                    if stream.write_all(&chunk).is_err() {
                        break;
                    }
                    let _ = stream.flush();
                    thread::sleep(Duration::from_millis(30));
                }
            }
        });

        let url_leak: &'static str = Box::leak(format!("http://{addr}/slow.zip").into_boxed_str());
        let sources = [SemanticDownloadSource {
            id: "slow",
            label: "SlowSource",
            url: url_leak,
        }];
        let mut saw_cancelled = false;

        let err = download_and_extract_pack(&pack_dir, &sources, None, &cancel, |p| {
            if p.stage == "downloading" && p.downloaded_bytes > 0 {
                cancel_clone.store(true, Ordering::SeqCst);
            }
            if p.stage == "cancelled" {
                saw_cancelled = true;
            }
        })
        .unwrap_err();
        let _ = server.join();

        assert!(err.to_string().contains("已取消下载"));
        assert!(saw_cancelled);
        assert_no_temp_artifacts(&pack_dir);
    }
}
