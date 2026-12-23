//! 织意寻词协调器：管理外置离线资源包状态校验、原子导入、懒加载引擎与线程安全检索。

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use crate::error::{io_err, MewseError, Result};
use crate::semantic::download::{
    download_and_extract_pack, SemanticDownloadSource, SEMANTIC_PACK_SOURCES,
};
use crate::semantic::encoder::BgeEncoder;
use crate::semantic::index::{inspect_index_header, SemanticIndex};
use crate::semantic::types::{
    SemanticDownloadProgress, SemanticImportResult, SemanticPackStatus, SemanticSearchResult,
    SEMANTIC_INDEX_FILE, SEMANTIC_PACK_FILES, SEMANTIC_PACK_ZIP_SHA256,
};

struct LoadedEngine {
    encoder: BgeEncoder,
    index: SemanticIndex,
}

struct ActiveDownloadGuard(Arc<AtomicBool>);

impl Drop for ActiveDownloadGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// 织意寻词后端服务协调器，挂载于桌面端全局状态（冷启动零磁盘/模型加载）。
pub struct SemanticCoordinator {
    pack_dir: PathBuf,
    engine: Mutex<Option<Arc<LoadedEngine>>>,
    op_lock: Mutex<()>,
    downloading: Arc<AtomicBool>,
    download_cancel: Arc<AtomicBool>,
}

impl SemanticCoordinator {
    /// 创建指向指定离线资源目录的协调器（不主动读取磁盘）。
    pub fn new(pack_dir: PathBuf) -> Self {
        Self {
            pack_dir,
            engine: Mutex::new(None),
            op_lock: Mutex::new(()),
            downloading: Arc::new(AtomicBool::new(false)),
            download_cancel: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn pack_dir(&self) -> &Path {
        &self.pack_dir
    }

    /// 轻量探测离线资源包就绪态，绝不触发模型加载。
    pub fn status(&self) -> SemanticPackStatus {
        let loaded_counts = self.engine.lock().ok().and_then(|guard| {
            guard.as_ref().map(|eng| {
                (
                    eng.index.entry_count(),
                    eng.index.idiom_count(),
                    eng.index.word_count(),
                )
            })
        });

        let mut missing_files = Vec::new();
        for name in SEMANTIC_PACK_FILES {
            let p = self.pack_dir.join(name);
            let exists = std::fs::metadata(&p)
                .map(|m| m.is_file() && m.len() > 0)
                .unwrap_or(false);
            if !exists {
                missing_files.push(name.to_string());
            }
        }

        if !missing_files.is_empty() {
            return SemanticPackStatus {
                ready: false,
                loaded: loaded_counts.is_some(),
                pack_dir: self.pack_dir.display().to_string(),
                entry_count: loaded_counts.map(|c| c.0),
                idiom_count: loaded_counts.map(|c| c.1),
                word_count: loaded_counts.map(|c| c.2),
                missing_files,
                error: None,
            };
        }

        match inspect_index_header(&self.pack_dir.join(SEMANTIC_INDEX_FILE)) {
            Ok(hdr_count) => {
                let (entry_count, idiom_count, word_count) = match loaded_counts {
                    Some((total, idioms, words)) => (Some(total), Some(idioms), Some(words)),
                    None => (Some(hdr_count), None, None),
                };
                SemanticPackStatus {
                    ready: true,
                    loaded: loaded_counts.is_some(),
                    pack_dir: self.pack_dir.display().to_string(),
                    entry_count,
                    idiom_count,
                    word_count,
                    missing_files: Vec::new(),
                    error: None,
                }
            }
            Err(err) => SemanticPackStatus {
                ready: false,
                loaded: false,
                pack_dir: self.pack_dir.display().to_string(),
                entry_count: None,
                idiom_count: None,
                word_count: None,
                missing_files: Vec::new(),
                error: Some(err.to_string()),
            },
        }
    }

    /// 校验并导入本地资源目录（支持扁平目录、`reverse-dict-pack/` 或 MVP 资产布局）。
    pub fn import_pack(&self, source_dir: &Path) -> Result<SemanticImportResult> {
        let _guard = self
            .op_lock
            .lock()
            .map_err(|_| MewseError::internal_io("资源包导入锁不可用"))?;

        if !source_dir.is_dir() {
            return Err(MewseError::internal_io(format!(
                "所选路径不是有效文件夹：{}",
                source_dir.display()
            )));
        }

        let resolved = resolve_pack_sources(source_dir)?;
        inspect_index_header(&resolved[0].1)?;

        std::fs::create_dir_all(&self.pack_dir)
            .map_err(|e| io_err("创建织意寻词离线资源目录失败", &e))?;

        let mut imported_files = Vec::with_capacity(SEMANTIC_PACK_FILES.len());
        for (target_name, src_path) in resolved {
            let dst_path = self.pack_dir.join(target_name);
            copy_file_atomic(&src_path, &dst_path)?;
            imported_files.push(target_name.to_string());
        }

        if let Ok(mut eng_guard) = self.engine.lock() {
            *eng_guard = None;
        }

        Ok(SemanticImportResult {
            status: self.status(),
            imported_files,
        })
    }

    /// 请求取消当前正在进行的远端离线词库下载。
    pub fn cancel_download(&self) {
        self.download_cancel.store(true, Ordering::SeqCst);
    }

    /// 从内置有序远端源下载、校验 SHA-256 并自动解压安装离线词库包。
    pub fn download_pack<F>(&self, on_progress: F) -> Result<SemanticImportResult>
    where
        F: FnMut(SemanticDownloadProgress),
    {
        self.download_pack_from_sources(
            SEMANTIC_PACK_SOURCES,
            Some(SEMANTIC_PACK_ZIP_SHA256),
            on_progress,
        )
    }

    pub(crate) fn download_pack_from_sources<F>(
        &self,
        sources: &[SemanticDownloadSource],
        expected_sha256: Option<&str>,
        on_progress: F,
    ) -> Result<SemanticImportResult>
    where
        F: FnMut(SemanticDownloadProgress),
    {
        if self
            .downloading
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err(MewseError::internal_io("离线词库正在下载中，请稍候"));
        }
        self.download_cancel.store(false, Ordering::SeqCst);
        let _active_guard = ActiveDownloadGuard(Arc::clone(&self.downloading));

        let _guard = self
            .op_lock
            .lock()
            .map_err(|_| MewseError::internal_io("资源包下载锁不可用"))?;

        let imported_files = download_and_extract_pack(
            &self.pack_dir,
            sources,
            expected_sha256,
            &self.download_cancel,
            on_progress,
        )?;

        if let Ok(mut eng_guard) = self.engine.lock() {
            *eng_guard = None;
        }

        Ok(SemanticImportResult {
            status: self.status(),
            imported_files,
        })
    }

    /// 按需懒加载模型与索引后执行「织意寻词」双轨检索。
    pub fn search(&self, query: &str, per_group: usize) -> Result<SemanticSearchResult> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(SemanticSearchResult {
                query: String::new(),
                exact_match: None,
                idioms: Vec::new(),
                words: Vec::new(),
                elapsed_ms: 0,
            });
        }

        let engine = self.ensure_loaded()?;
        engine
            .index
            .search_grouped(trimmed, &engine.encoder, per_group)
    }

    fn ensure_loaded(&self) -> Result<Arc<LoadedEngine>> {
        if let Ok(guard) = self.engine.lock() {
            if let Some(ref eng) = *guard {
                return Ok(Arc::clone(eng));
            }
        }

        let _op_guard = self
            .op_lock
            .lock()
            .map_err(|_| MewseError::internal_io("织意寻词加载锁不可用"))?;

        if let Ok(guard) = self.engine.lock() {
            if let Some(ref eng) = *guard {
                return Ok(Arc::clone(eng));
            }
        }

        let st = self.status();
        if !st.ready {
            if !st.missing_files.is_empty() {
                return Err(MewseError::internal_io(format!(
                    "离线词库尚未安装，缺少文件：{}",
                    st.missing_files.join("、")
                )));
            }
            if let Some(err) = st.error {
                return Err(MewseError::internal_io(err));
            }
            return Err(MewseError::internal_io("离线词库尚未就绪，请先导入资源包"));
        }

        let encoder = BgeEncoder::load(&self.pack_dir)?;
        let index = SemanticIndex::load(&self.pack_dir.join(SEMANTIC_INDEX_FILE))?;
        let arc = Arc::new(LoadedEngine { encoder, index });

        let mut guard = self
            .engine
            .lock()
            .map_err(|_| MewseError::internal_io("写入语义引擎缓存失败"))?;
        *guard = Some(Arc::clone(&arc));
        Ok(arc)
    }
}

fn resolve_pack_sources(source_dir: &Path) -> Result<Vec<(&'static str, PathBuf)>> {
    let base_dir = if SEMANTIC_PACK_FILES
        .iter()
        .all(|name| is_nonempty_file(&source_dir.join(name)))
    {
        source_dir.to_path_buf()
    } else if SEMANTIC_PACK_FILES
        .iter()
        .all(|name| is_nonempty_file(&source_dir.join("reverse-dict-pack").join(name)))
    {
        source_dir.join("reverse-dict-pack")
    } else {
        source_dir.to_path_buf()
    };

    let mut out = Vec::with_capacity(SEMANTIC_PACK_FILES.len());
    let mut missing = Vec::new();

    for &target_name in &SEMANTIC_PACK_FILES {
        let found = find_candidate_file(&base_dir, target_name);
        match found {
            Some(path) => out.push((target_name, path)),
            None => missing.push(target_name),
        }
    }

    if !missing.is_empty() {
        return Err(MewseError::internal_io(format!(
            "所选目录缺少必需文件：{}",
            missing.join("、")
        )));
    }

    Ok(out)
}

fn find_candidate_file(base_dir: &Path, target_name: &str) -> Option<PathBuf> {
    let direct = base_dir.join(target_name);
    if is_nonempty_file(&direct) {
        return Some(direct);
    }

    if target_name == SEMANTIC_INDEX_FILE {
        let candidates = [
            base_dir
                .join("assets")
                .join("reverse-dict-pack")
                .join(SEMANTIC_INDEX_FILE),
            base_dir.join("mewse-rdict-v2_inspiration.bin"),
            base_dir
                .join("assets")
                .join("mewse-rdict-v2_inspiration.bin"),
        ];
        return candidates.into_iter().find(|p| is_nonempty_file(p));
    }

    let nested = [
        base_dir.join("model").join(target_name),
        base_dir.join("assets").join("model").join(target_name),
        base_dir
            .join("assets")
            .join("reverse-dict-pack")
            .join(target_name),
    ];
    nested.into_iter().find(|p| is_nonempty_file(p))
}

fn is_nonempty_file(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|m| m.is_file() && m.len() > 0)
        .unwrap_or(false)
}

fn copy_file_atomic(src: &Path, dst: &Path) -> Result<()> {
    if let (Ok(cs), Ok(cd)) = (std::fs::canonicalize(src), std::fs::canonicalize(dst)) {
        if cs == cd {
            return Ok(());
        }
    }
    let tmp_path = crate::fs::tmp_path_for(dst);

    let copy_result = (|| -> std::io::Result<()> {
        let mut reader = File::open(src)?;
        let mut writer = File::create(&tmp_path)?;
        std::io::copy(&mut reader, &mut writer)?;
        writer.flush()?;
        writer.sync_all()?;
        Ok(())
    })();

    if let Err(err) = copy_result {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(io_err("复制离线资源文件失败", &err));
    }

    if let Err(err) = std::fs::rename(&tmp_path, dst) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(io_err("替换离线资源文件失败", &err));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::semantic::encoder::EMBEDDING_DIM;
    use crate::semantic::index::INDEX_MAGIC;
    use crate::semantic::types::SemanticWordEntry;

    fn quantize_unit_vec(v: &[f32; EMBEDDING_DIM]) -> (f32, Vec<i8>) {
        let max_abs = v.iter().fold(0.0f32, |m, &x| m.max(x.abs()));
        let scale = if max_abs < 1e-8 { 1.0 } else { max_abs / 127.0 };
        let data = v
            .iter()
            .map(|&x| (x / scale).round().clamp(-127.0, 127.0) as i8)
            .collect();
        (scale, data)
    }

    fn make_synthetic_index(
        path: &Path,
        entries_json: &[u8],
        vecs: &[[f32; EMBEDDING_DIM]],
        count: usize,
    ) {
        let cfg = b"{}";
        let mut out = Vec::new();
        out.extend_from_slice(INDEX_MAGIC);
        out.extend_from_slice(&(EMBEDDING_DIM as u32).to_le_bytes());
        out.extend_from_slice(&(count as u32).to_le_bytes());
        out.extend_from_slice(&(cfg.len() as u32).to_le_bytes());
        out.extend_from_slice(&(entries_json.len() as u32).to_le_bytes());
        out.extend_from_slice(cfg);
        out.extend_from_slice(entries_json);

        let quantized: Vec<(f32, Vec<i8>)> = vecs.iter().map(quantize_unit_vec).collect();
        for (scale, _) in &quantized {
            out.extend_from_slice(&scale.to_le_bytes());
        }
        for (_, data) in &quantized {
            for &q in data {
                out.push(q as u8);
            }
        }
        std::fs::write(path, out).unwrap();
    }

    fn unit_vec_at(a: f32, b_idx: usize) -> [f32; EMBEDDING_DIM] {
        let mut v = [0.0f32; EMBEDDING_DIM];
        v[0] = a;
        v[b_idx] = (1.0 - a * a).max(0.0).sqrt();
        v
    }

    #[test]
    fn synthetic_index_roundtrip_grouped_mmr_and_exact_lookup() {
        let dir = crate::test_support::tempdir();
        let idx_path = dir.path().join("test.bin");

        let meta = serde_json::json!([
            {
                "word": "尽态极妍",
                "source": "idiom",
                "freq": 20,
                "pinyin": "jìn tài jí yán",
                "derivation": "唐·杜牧《阿房宫赋》",
                "display_desc": "容貌姿态美丽娇艳到极点。",
                "core_desc": "容貌姿态美丽娇艳到极点"
            },
            {
                "word": "花容月貌",
                "source": "idiom",
                "freq": 60,
                "pinyin": "huā róng yuè mào",
                "derivation": "",
                "display_desc": "形容女子美丽。",
                "core_desc": "形容女子美丽"
            },
            {
                "word": "玉貌花容",
                "source": "idiom",
                "freq": 20,
                "pinyin": "yù mào huā róng",
                "derivation": "",
                "display_desc": "形容女子容貌极美。",
                "core_desc": "形容女子容貌极美"
            },
            {
                "word": "娇艳",
                "source": "ci",
                "freq": 120,
                "pinyin": "",
                "derivation": "",
                "display_desc": "娇媚艳丽。",
                "core_desc": "娇媚艳丽"
            },
            {
                "word": "碎尸万段",
                "source": "idiom",
                "freq": 59,
                "pinyin": "suì shī wàn duàn",
                "derivation": "",
                "display_desc": "严厉惩罚。",
                "core_desc": "严厉惩罚"
            }
        ]);
        let entries_bytes = serde_json::to_vec(&meta).unwrap();
        let vecs = vec![
            unit_vec_at(0.99, 1),
            unit_vec_at(0.96, 2),
            unit_vec_at(0.95, 3),
            unit_vec_at(0.91, 4),
            unit_vec_at(0.20, 5),
        ];
        make_synthetic_index(&idx_path, &entries_bytes, &vecs, 5);

        assert_eq!(inspect_index_header(&idx_path).unwrap(), 5);
        let idx = SemanticIndex::load(&idx_path).unwrap();
        assert_eq!(idx.entry_count(), 5);
        assert_eq!(idx.idiom_count(), 4);
        assert_eq!(idx.word_count(), 1);

        let exact = idx.lookup_word("尽态极妍").unwrap();
        assert_eq!(exact.pinyin, "jìn tài jí yán");
        assert_eq!(exact.derivation, "唐·杜牧《阿房宫赋》");

        let query_vec = unit_vec_at(1.0, 1);
        let res = idx.search_grouped_with_vec(
            "尽态极妍",
            &exact.core_desc,
            &query_vec,
            Some(SemanticWordEntry {
                word: exact.word.clone(),
                kind: "idiom".into(),
                pinyin: exact.pinyin.clone(),
                explanation: exact.display_desc.clone(),
                derivation: exact.derivation.clone(),
            }),
            Some("尽态极妍"),
            0.0,
            10,
        );

        let em = res.exact_match.unwrap();
        assert_eq!(em.word, "尽态极妍");
        assert_eq!(em.pinyin, "jìn tài jí yán");
        assert_eq!(em.derivation, "唐·杜牧《阿房宫赋》");
        // 排除自身，且碎尸万段低于阈值被筛除
        assert_eq!(res.idioms.len(), 2);
        assert!(res
            .idioms
            .iter()
            .all(|i| i.word != "尽态极妍" && i.word != "碎尸万段"));
        assert_eq!(res.words.len(), 1);
        assert_eq!(res.words[0].word, "娇艳");
    }

    #[test]
    fn reject_invalid_magic_header() {
        let dir = crate::test_support::tempdir();
        let bad = dir.path().join("bad.bin");
        let mut raw = vec![0u8; 64];
        raw[0..8].copy_from_slice(b"MWRDIDX2");
        std::fs::write(&bad, raw).unwrap();

        let err = inspect_index_header(&bad).unwrap_err();
        assert!(err.to_string().contains("MWRDIDX3"));
    }

    #[test]
    fn import_pack_supports_flat_and_nested_and_rejects_missing_or_corrupt() {
        let dir = crate::test_support::tempdir();
        let pack_dir = dir.path().join("appdata").join("reverse-dict");
        let coord = SemanticCoordinator::new(pack_dir.clone());

        let init_status = coord.status();
        assert!(!init_status.ready);
        assert_eq!(init_status.missing_files.len(), 4);

        // 1. 缺文件应拒绝对包写入
        let incomplete = dir.path().join("incomplete");
        std::fs::create_dir_all(&incomplete).unwrap();
        std::fs::write(incomplete.join("config.json"), b"{}").unwrap();
        assert!(coord.import_pack(&incomplete).is_err());

        // 2. 坏魔数应拦截
        let bad_magic_dir = dir.path().join("bad_magic");
        std::fs::create_dir_all(&bad_magic_dir).unwrap();
        std::fs::write(bad_magic_dir.join(SEMANTIC_INDEX_FILE), vec![0u8; 32]).unwrap();
        std::fs::write(bad_magic_dir.join("model.safetensors"), b"stub").unwrap();
        std::fs::write(bad_magic_dir.join("config.json"), b"{}").unwrap();
        std::fs::write(bad_magic_dir.join("tokenizer.json"), b"{}").unwrap();
        assert!(coord.import_pack(&bad_magic_dir).is_err());
        assert!(!coord.status().ready);

        // 3. MVP 嵌套布局（mewse-rdict-v2_inspiration.bin + model/）合法导入
        let mvp_src = dir.path().join("mvp_root");
        std::fs::create_dir_all(mvp_src.join("model")).unwrap();
        let entries_bytes = serde_json::to_vec(&serde_json::json!([
            {
                "word": "清辉",
                "source": "ci",
                "freq": 5,
                "pinyin": "",
                "derivation": "",
                "display_desc": "清朗的月光。",
                "core_desc": "清朗的月光"
            }
        ]))
        .unwrap();
        make_synthetic_index(
            &mvp_src.join("mewse-rdict-v2_inspiration.bin"),
            &entries_bytes,
            &[unit_vec_at(1.0, 1)],
            1,
        );
        std::fs::write(mvp_src.join("model").join("model.safetensors"), b"weights").unwrap();
        std::fs::write(mvp_src.join("model").join("config.json"), b"{}").unwrap();
        std::fs::write(mvp_src.join("model").join("tokenizer.json"), b"{}").unwrap();

        let imported = coord.import_pack(&mvp_src).unwrap();
        assert!(imported.status.ready);
        assert!(!imported.status.loaded);
        assert_eq!(imported.status.entry_count, Some(1));
        assert_eq!(imported.imported_files.len(), 4);
    }

    #[test]
    fn real_pack_smoke_if_present() {
        let pack_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("experiments")
            .join("reverse-dict-mvp")
            .join("assets")
            .join("reverse-dict-pack");
        if !pack_dir.join(SEMANTIC_INDEX_FILE).exists() {
            return;
        }
        let coord = SemanticCoordinator::new(pack_dir);
        let st = coord.status();
        assert!(st.ready);
        assert!(!st.loaded);

        let res1 = coord.search("尽态极妍", 10).unwrap();
        let em1 = res1.exact_match.expect("尽态极妍应精确命中");
        assert!(!em1.pinyin.is_empty());
        assert!(!em1.derivation.is_empty());
        assert!(!res1.idioms.is_empty());
        assert!(res1
            .idioms
            .iter()
            .all(|x| x.word != "尽态极妍" && x.word != "碎尸万段"));

        let res2 = coord.search("漂亮", 10).unwrap();
        let em2 = res2.exact_match.expect("漂亮应精确命中");
        assert_eq!(em2.kind, "word");
        assert!(!res2.words.is_empty() || !res2.idioms.is_empty());

        let res3 = coord.search("秋风冷清凄凉吹过树林", 10).unwrap();
        assert!(res3.exact_match.is_none());
        assert!(
            res3.words.iter().any(|w| w.word == "萧瑟"),
            "期望包含 萧瑟，实际：{:?}",
            res3.words.iter().map(|w| &w.word).collect::<Vec<_>>()
        );
    }
}
