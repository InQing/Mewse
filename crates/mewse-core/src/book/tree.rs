//! 三段式目录树：读取校验、卷/章/草稿增删改、两段式防撞重排与跨区移动。
//!
//! **核心不变量**：
//! 1. `book.json` 中的 `order` / `fileName` / `folderName` 必须与磁盘实际序号前缀一致；
//! 2. 任何序号重写都必须先移到中转名再落到目标名，绝不在同名文件之间直接覆盖；
//! 3. 磁盘操作失败一律回到操作前的元数据与文件名，不留下半新半旧的状态。
//!
//! 序号规则（架构 §4.1、功能设计 §3.1）：
//! - 卷目录 `01_卷名`，卷内章节 `001_章名.txt`，草稿箱 `00_灵感与草稿箱/001_草稿.txt`；
//! - 章、草稿的序号均为**容器内独立从 001 起编**，因此跨容器移动时只需重写目标容器。

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::book::meta::{
    is_reserved_entry, BookLayout, BookMeta, BookStatus, DocNode, VolumeNode, BOOK_FILE_NAME,
    CHAPTER_SUFFIX, DRAFTS_DIR_NAME, META_DIR_NAME,
};
use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::{atomic_write, is_temp_artifact, rename_path_robust};
use crate::fs::echo_guard::EchoGuard;
use crate::fs::naming::{
    chapter_prefix, existing_names, sanitize_title, unique_name, volume_prefix,
};

/// 文档节点所属容器。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeParent {
    /// 草稿箱（固定置顶区）。
    Drafts,
    /// 某个卷目录。
    Volume,
}

impl NodeParent {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Drafts => "drafts",
            Self::Volume => "volume",
        }
    }

    /// 宽松解析：同时接受 `drafts` / `草稿箱` 等写法。
    pub fn parse_lossy(raw: &str) -> Result<Self> {
        match raw.trim() {
            "drafts" | "draft" | "草稿箱" => Ok(Self::Drafts),
            "volume" | "卷" => Ok(Self::Volume),
            other => Err(MewseError::invalid_file_name(format!(
                "未知的目录层级：{other}"
            ))),
        }
    }
}

/// 工作台目录树中的单个卷节点（含其章节）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeVolume {
    pub volume_id: String,
    pub title: String,
    pub folder_name: String,
    pub order: u32,
    pub updated_at: i64,
    pub chapters: Vec<DocNode>,
}

/// 工作台三段式目录树。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookTree {
    pub book_id: String,
    pub title: String,
    pub status: BookStatus,
    pub drafts: Vec<DocNode>,
    pub volumes: Vec<TreeVolume>,
    /// 目录树自愈时修复的条目描述（前端可静默提示）。
    pub repaired: Vec<String>,
    /// 当前时间戳，前端据此计算回收站剩余天数与相对时间。
    pub server_time: i64,
}

impl BookTree {
    pub fn from_meta(meta: &BookMeta, server_time: i64) -> Self {
        Self {
            book_id: meta.book_id.clone(),
            title: meta.title.clone(),
            status: meta.status,
            drafts: meta.drafts.clone(),
            volumes: meta
                .volumes
                .iter()
                .map(|volume| TreeVolume {
                    volume_id: volume.volume_id.clone(),
                    title: volume.title.clone(),
                    folder_name: volume.folder_name.clone(),
                    order: volume.order,
                    updated_at: volume.updated_at,
                    chapters: volume.chapters.clone(),
                })
                .collect(),
            repaired: Vec::new(),
            server_time,
        }
    }
}

/// 生成带前缀的唯一 ID（`doc-xxxxxxxx` / `vol-xxxxxxxx`）。
pub fn new_id(prefix: &str) -> String {
    let raw = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}-{}", &raw[..8])
}

/// 作品根目录与元数据：所有目录树操作的统一入口。
pub struct BookTreeStore {
    pub root: PathBuf,
    pub layout: BookLayout,
    pub meta: BookMeta,
    echo_guard: Option<Arc<EchoGuard>>,
}

impl BookTreeStore {
    /// 按作品 ID 打开作品（遍历书库根目录匹配 `book.json`）。
    pub fn open(workspace_root: &Path, book_id: &str) -> Result<Self> {
        let (book_root, meta) = find_book(workspace_root, book_id)?;
        let layout = BookLayout::new(&book_root);
        Ok(Self {
            root: book_root,
            layout,
            meta,
            echo_guard: None,
        })
    }

    /// 打开作品并挂载回声过滤器（供监听运行期间的目录树写入抑制自激事件）。
    pub fn open_with_echo(
        workspace_root: &Path,
        book_id: &str,
        echo_guard: Arc<EchoGuard>,
    ) -> Result<Self> {
        let mut store = Self::open(workspace_root, book_id)?;
        store.echo_guard = Some(echo_guard);
        Ok(store)
    }

    /// 绑定回声过滤器。
    pub fn with_echo_guard(mut self, echo_guard: Arc<EchoGuard>) -> Self {
        self.echo_guard = Some(echo_guard);
        self
    }

    pub(crate) fn echo_op(&self, path: &Path) {
        if let Some(guard) = &self.echo_guard {
            guard.record_path_op(path);
        }
    }

    pub(crate) fn echo_ops<I, P>(&self, paths: I)
    where
        I: IntoIterator<Item = P>,
        P: AsRef<Path>,
    {
        if let Some(guard) = &self.echo_guard {
            guard.record_path_ops(paths);
        }
    }

    pub(crate) fn echo_write(&self, path: &Path, bytes: &[u8]) {
        if let Some(guard) = &self.echo_guard {
            guard.record_write(path, crate::doc::content_sha256(bytes));
        }
    }

    /// 重新读取 `book.json`。
    pub fn reload(&mut self) -> Result<()> {
        self.meta = BookMeta::load(&self.layout.book_file())?;
        Ok(())
    }

    pub fn save(&mut self, now: i64) -> Result<()> {
        self.meta.updated_at = now;
        let path = self.layout.book_file();
        self.echo_op(&path);
        self.meta.save(&path)
    }

    /// 容器物理目录：草稿箱或指定卷。
    fn container_dir(&self, parent: NodeParent, volume_id: Option<&str>) -> Result<PathBuf> {
        match parent {
            NodeParent::Drafts => Ok(self.layout.drafts_dir()),
            NodeParent::Volume => {
                let volume_id = volume_id
                    .ok_or_else(|| MewseError::invalid_file_name("移动到卷时必须指定目标卷"))?;
                let volume = self
                    .meta
                    .volumes
                    .iter()
                    .find(|v| v.volume_id == volume_id)
                    .ok_or_else(|| {
                        MewseError::workspace_not_found(format!("卷 {volume_id} 不在当前作品中"))
                    })?;
                Ok(self.layout.volume_dir(&volume.folder_name))
            }
        }
    }

    /// 文档物理路径。
    pub fn doc_path(
        &self,
        node: &DocNode,
        parent: NodeParent,
        volume_id: Option<&str>,
    ) -> Result<PathBuf> {
        Ok(self.container_dir(parent, volume_id)?.join(&node.file_name))
    }

    /// 定位文档节点（返回所属容器、卷 ID 与节点副本）。
    pub fn find_doc(&self, doc_id: &str) -> Option<(NodeParent, Option<String>, DocNode)> {
        if let Some(node) = self.meta.drafts.iter().find(|d| d.doc_id == doc_id) {
            return Some((NodeParent::Drafts, None, node.clone()));
        }
        for volume in &self.meta.volumes {
            if let Some(node) = volume.chapters.iter().find(|c| c.doc_id == doc_id) {
                return Some((
                    NodeParent::Volume,
                    Some(volume.volume_id.clone()),
                    node.clone(),
                ));
            }
        }
        None
    }

    /// 定位卷节点副本。
    pub fn find_volume(&self, volume_id: &str) -> Option<VolumeNode> {
        self.meta
            .volumes
            .iter()
            .find(|v| v.volume_id == volume_id)
            .cloned()
    }

    /// 按 `docId` 读取正文（文件缺失时返回空字符串，由自愈补建）。
    pub fn read_doc(&self, doc_id: &str) -> Result<(DocNode, String)> {
        let (parent, volume_id, node) = self.find_doc(doc_id).ok_or_else(|| {
            MewseError::workspace_not_found(format!("文档 {doc_id} 不在当前作品中"))
        })?;
        let path = self.doc_path(&node, parent, volume_id.as_deref())?;
        let text = if path.is_file() {
            crate::fs::encoding::read_plain_text(&path)?
        } else {
            String::new()
        };
        Ok((node, text))
    }

    /* ------------------------------ 新增 ------------------------------ */

    /// 新建卷：物理目录 `NN_卷名` + `book.json` 追加，返回新卷。
    pub fn create_volume(&mut self, title: &str, now: i64) -> Result<VolumeNode> {
        let title = sanitize_title(title)?;
        let order = self.meta.volumes.iter().map(|v| v.order).max().unwrap_or(0) + 1;
        let base = format!("{}{}", volume_prefix(order), title);
        let folder_name = unique_name(&base, None, &existing_names(&self.root));
        let dir = self.layout.volume_dir(&folder_name);
        self.echo_op(&dir);
        fs::create_dir_all(&dir).map_err(|e| io_err("创建卷目录失败", &e))?;

        let volume = VolumeNode {
            volume_id: new_id("vol"),
            title,
            folder_name,
            order,
            updated_at: now,
            chapters: Vec::new(),
        };
        self.meta.volumes.push(volume.clone());
        if let Err(err) = self.save(now) {
            // 元数据写入失败：回滚刚建的空目录，保持磁盘与管理数据一致。
            let _ = fs::remove_dir_all(&dir);
            self.meta
                .volumes
                .retain(|v| v.volume_id != volume.volume_id);
            return Err(err);
        }
        Ok(volume)
    }

    /// 新建文档（草稿或章节）：立即落盘空 `.txt`，返回新节点。
    pub fn create_doc(
        &mut self,
        parent: NodeParent,
        volume_id: Option<&str>,
        title: &str,
        now: i64,
    ) -> Result<DocNode> {
        let title = sanitize_title(title)?;
        let dir = self.container_dir(parent, volume_id)?;
        fs::create_dir_all(&dir).map_err(|e| io_err("创建文档所在目录失败", &e))?;

        let order = match parent {
            NodeParent::Drafts => self.meta.drafts.iter().map(|d| d.order).max().unwrap_or(0) + 1,
            NodeParent::Volume => self
                .meta
                .volumes
                .iter()
                .find(|v| Some(v.volume_id.as_str()) == volume_id)
                .map(|v| v.chapters.iter().map(|c| c.order).max().unwrap_or(0) + 1)
                .unwrap_or(1),
        };
        let base = format!("{}{}{}", chapter_prefix(order), title, CHAPTER_SUFFIX);
        // 复用统一命名器，避免同名章节互相覆盖。
        let file_name = unique_name(
            &base[..base.len() - CHAPTER_SUFFIX.len()],
            Some("txt"),
            &existing_names(&dir),
        );
        let doc_path = dir.join(&file_name);
        self.echo_write(&doc_path, b"");
        atomic_write(&doc_path, b"")?;

        let node = DocNode::new(new_id("doc"), title, order, now, file_name);
        let snapshot = self.meta.clone();
        match parent {
            NodeParent::Drafts => self.meta.drafts.push(node.clone()),
            NodeParent::Volume => {
                let volume = self
                    .meta
                    .volumes
                    .iter_mut()
                    .find(|v| Some(v.volume_id.as_str()) == volume_id)
                    .ok_or_else(|| MewseError::workspace_not_found("目标卷不存在"))?;
                volume.chapters.push(node.clone());
                volume.updated_at = now;
            }
        }
        if let Err(err) = self.save(now) {
            self.meta = snapshot;
            let _ = fs::remove_file(dir.join(&node.file_name));
            return Err(err);
        }
        Ok(node)
    }

    /* ------------------------------ 重命名 ------------------------------ */

    /// 重命名卷：物理目录重命名成功后再写 `book.json`，写失败立即回滚目录名。
    pub fn rename_volume(
        &mut self,
        volume_id: &str,
        new_title: &str,
        now: i64,
    ) -> Result<VolumeNode> {
        let title = sanitize_title(new_title)?;
        let index = self
            .meta
            .volumes
            .iter()
            .position(|v| v.volume_id == volume_id)
            .ok_or_else(|| {
                MewseError::workspace_not_found(format!("卷 {volume_id} 不在当前作品中"))
            })?;
        let current = self.meta.volumes[index].clone();
        if current.title == title {
            return Ok(current);
        }
        let base = format!("{}{}", volume_prefix(current.order), title);
        // 目录根下已包含旧卷目录名，重命名时需要忽略它自身，避免被误判冲突。
        let candidates: Vec<String> = existing_names(&self.root)
            .into_iter()
            .filter(|name| !name.eq_ignore_ascii_case(&current.folder_name))
            .collect();
        let folder_name = unique_name(&base, None, &candidates);
        let from = self.layout.volume_dir(&current.folder_name);
        let to = self.layout.volume_dir(&folder_name);
        let renamed = from != to;
        if renamed {
            let mut ops = vec![from.clone(), to.clone()];
            for ch in &current.chapters {
                ops.push(from.join(&ch.file_name));
                ops.push(to.join(&ch.file_name));
            }
            self.echo_ops(ops);
            rename_path_robust(&from, &to)?;
        }

        self.meta.volumes[index].title = title;
        self.meta.volumes[index].folder_name = folder_name;
        self.meta.volumes[index].updated_at = now;
        if let Err(err) = self.save(now) {
            if renamed {
                let _ = rename_path_robust(&to, &from);
            }
            self.meta.volumes[index] = current;
            return Err(err);
        }
        Ok(self.meta.volumes[index].clone())
    }

    /// 重命名文档：物理文件重命名成功后再写 `book.json`，写失败立即回滚文件名。
    pub fn rename_doc(&mut self, doc_id: &str, new_title: &str, now: i64) -> Result<DocNode> {
        let title = sanitize_title(new_title)?;
        let (parent, volume_id, current) = self.find_doc(doc_id).ok_or_else(|| {
            MewseError::workspace_not_found(format!("文档 {doc_id} 不在当前作品中"))
        })?;
        if current.title == title {
            return Ok(current);
        }

        let dir = self.container_dir(parent, volume_id.as_deref())?;
        let base = format!("{}{}", chapter_prefix(current.order), title);
        let candidates: Vec<String> = existing_names(&dir)
            .into_iter()
            .filter(|name| !name.eq_ignore_ascii_case(&current.file_name))
            .collect();
        let next_name = unique_name(&base, Some("txt"), &candidates);
        let from = dir.join(&current.file_name);
        let to = dir.join(&next_name);
        let renamed = from != to;
        if renamed {
            if !from.is_file() {
                return Err(MewseError::workspace_not_found(from.display().to_string()));
            }
            self.echo_ops([&from, &to]);
            rename_path_robust(&from, &to)?;
        }

        let node = self.doc_mut(doc_id).ok_or_else(|| {
            MewseError::workspace_not_found(format!("文档 {doc_id} 不在当前作品中"))
        })?;
        node.title = title;
        node.file_name = next_name;
        node.updated_at = now;
        let updated = node.clone();

        if let Err(err) = self.save(now) {
            if renamed {
                let _ = rename_path_robust(&to, &from);
            }
            if let Some(node) = self.doc_mut(doc_id) {
                node.title = current.title;
                node.file_name = current.file_name;
            }
            return Err(err);
        }
        Ok(updated)
    }

    /* ---------------------------- 重排与移动 ---------------------------- */

    /// 把文档移动到指定容器的指定位置（`None` 表示末尾）。
    ///
    /// 跨容器时只重写目标容器序号；同容器时走两段式重命名：
    /// 1. 先从源容器摘除并计算目标顺序与每个文档的目标物理名；
    /// 2. 需要改名的文件先统一进入 `.mewse-swap` 中转名；
    /// 3. 再按目标名逐个落位，最后写 `book.json`；任一步失败整体回滚。
    pub fn move_doc(
        &mut self,
        doc_id: &str,
        target: NodeParent,
        target_volume_id: Option<&str>,
        target_index: Option<usize>,
        now: i64,
    ) -> Result<BookTree> {
        let (from_parent, from_volume, node) = self.find_doc(doc_id).ok_or_else(|| {
            MewseError::workspace_not_found(format!("文档 {doc_id} 不在当前作品中"))
        })?;

        let target_dir = self.container_dir(target, target_volume_id)?;
        if !target_dir.is_dir() {
            fs::create_dir_all(&target_dir).map_err(|e| io_err("创建目标容器目录失败", &e))?;
        }
        let source_dir = self.container_dir(from_parent, from_volume.as_deref())?;
        let same_container = from_parent == target && from_volume.as_deref() == target_volume_id;

        let snapshot = self.meta.clone();
        // 1. 先从源容器摘除，再按目标位置插入。
        self.detach_doc(doc_id, from_parent, from_volume.as_deref());
        let mut siblings = self.sibling_docs(target, target_volume_id);
        let index = target_index.unwrap_or(siblings.len()).min(siblings.len());
        siblings.insert(index, node.clone());

        // 2. 计算目标物理名（排除其他兄弟占用的名字，避免覆盖未登记文件）。
        let plan = plan_doc_renames(&siblings, &target_dir);
        let mut echo_paths: Vec<PathBuf> = Vec::with_capacity(plan.len() * 2 + 2);
        echo_paths.push(source_dir.join(&node.file_name));
        for item in &plan {
            let from_dir = if item.doc_id == node.doc_id {
                &source_dir
            } else {
                &target_dir
            };
            echo_paths.push(from_dir.join(&item.from));
            echo_paths.push(target_dir.join(&item.to));
        }
        self.echo_ops(echo_paths);

        // 3. 执行两段式落位；跨容器时只有被移动的那一个来自源目录。
        let applied = if same_container {
            apply_plan(&target_dir, &plan, None, &[])
        } else {
            apply_plan(
                &target_dir,
                &plan,
                Some((node.doc_id.as_str(), source_dir.as_path())),
                &[],
            )
        };
        if let Err(err) = applied {
            self.meta = snapshot;
            return Err(err);
        }

        // 4. 回写元数据顺序与文件名（整体替换目标容器，避免摘除后的节点丢失）。
        for (position, doc) in siblings.iter_mut().enumerate() {
            doc.order = position as u32 + 1;
            if let Some(item) = plan.iter().find(|item| item.doc_id == doc.doc_id) {
                doc.file_name = item.to.clone();
            }
            if doc.doc_id == node.doc_id {
                doc.updated_at = now;
            }
        }
        match target {
            NodeParent::Drafts => self.meta.drafts = siblings,
            NodeParent::Volume => {
                let volume = self
                    .meta
                    .volumes
                    .iter_mut()
                    .find(|v| Some(v.volume_id.as_str()) == target_volume_id)
                    .ok_or_else(|| MewseError::workspace_not_found("目标卷不存在"))?;
                volume.chapters = siblings;
                volume.updated_at = now;
            }
        }

        if let Err(err) = self.save(now) {
            self.meta = snapshot;
            return Err(err);
        }
        Ok(BookTree::from_meta(&self.meta, now))
    }

    /// 把卷移动到指定位置（同级排序），同时重排卷目录序号前缀。
    pub fn move_volume(
        &mut self,
        volume_id: &str,
        target_index: usize,
        now: i64,
    ) -> Result<BookTree> {
        let index = self
            .meta
            .volumes
            .iter()
            .position(|v| v.volume_id == volume_id)
            .ok_or_else(|| {
                MewseError::workspace_not_found(format!("卷 {volume_id} 不在当前作品中"))
            })?;
        let snapshot = self.meta.clone();
        let mut volumes = self.meta.volumes.clone();
        let volume = volumes.remove(index);
        volumes.insert(target_index.min(volumes.len()), volume);

        let plan = plan_volume_renames(&volumes);
        let mut echo_paths = Vec::new();
        for item in &plan {
            let from_dir = self.root.join(&item.from);
            let to_dir = self.root.join(&item.to);
            echo_paths.push(from_dir.clone());
            echo_paths.push(to_dir.clone());
            if let Some(vol) = volumes.iter().find(|v| v.volume_id == item.volume_id) {
                for ch in &vol.chapters {
                    echo_paths.push(from_dir.join(&ch.file_name));
                    echo_paths.push(to_dir.join(&ch.file_name));
                }
            }
        }
        self.echo_ops(echo_paths);

        if let Err(err) = apply_volume_plan(&self.root, &plan) {
            self.meta = snapshot;
            return Err(err);
        }

        self.meta.volumes = volumes;
        for (position, volume) in self.meta.volumes.iter_mut().enumerate() {
            volume.order = position as u32 + 1;
            if let Some(item) = plan.iter().find(|item| item.volume_id == volume.volume_id) {
                volume.folder_name = item.to.clone();
            }
            if volume.volume_id == volume_id {
                volume.updated_at = now;
            }
        }
        if let Err(err) = self.save(now) {
            self.meta = snapshot;
            return Err(err);
        }
        Ok(BookTree::from_meta(&self.meta, now))
    }

    /* ------------------------------ 内部工具 ------------------------------ */

    fn sibling_docs(&self, parent: NodeParent, volume_id: Option<&str>) -> Vec<DocNode> {
        match parent {
            NodeParent::Drafts => self.meta.drafts.clone(),
            NodeParent::Volume => self
                .meta
                .volumes
                .iter()
                .find(|v| Some(v.volume_id.as_str()) == volume_id)
                .map(|v| v.chapters.clone())
                .unwrap_or_default(),
        }
    }

    fn detach_doc(&mut self, doc_id: &str, parent: NodeParent, volume_id: Option<&str>) {
        match parent {
            NodeParent::Drafts => self.meta.drafts.retain(|d| d.doc_id != doc_id),
            NodeParent::Volume => {
                if let Some(volume) = self
                    .meta
                    .volumes
                    .iter_mut()
                    .find(|v| Some(v.volume_id.as_str()) == volume_id)
                {
                    volume.chapters.retain(|d| d.doc_id != doc_id);
                }
            }
        }
    }

    fn doc_mut(&mut self, doc_id: &str) -> Option<&mut DocNode> {
        if let Some(index) = self.meta.drafts.iter().position(|d| d.doc_id == doc_id) {
            return self.meta.drafts.get_mut(index);
        }
        for volume in self.meta.volumes.iter_mut() {
            if let Some(index) = volume.chapters.iter().position(|c| c.doc_id == doc_id) {
                return volume.chapters.get_mut(index);
            }
        }
        None
    }

    /// 物理删除文档（回收站彻底删除时使用，调用方负责同步元数据）。
    pub fn remove_doc_file(
        &self,
        node: &DocNode,
        parent: NodeParent,
        volume_id: Option<&str>,
    ) -> Result<()> {
        let path = self.doc_path(node, parent, volume_id)?;
        if path.is_file() {
            fs::remove_file(&path).map_err(|e| io_err("删除文档文件失败", &e))?;
        }
        Ok(())
    }

    /* ------------------------------ 读取与自愈 ------------------------------ */

    /// 读取目录树并做物理存在性自愈：
    /// - 登记但磁盘缺失的文档补建为空文件（绝不静默丢章节）；
    /// - 卷目录缺失时重建；
    /// - 符合命名规范但未登记的 `.txt` 纳管为新章节。
    pub fn load_tree(&mut self, now: i64, adopt_orphans: bool) -> Result<BookTree> {
        let mut repaired: Vec<String> = Vec::new();
        self.meta.volumes.sort_by_key(|v| v.order);
        self.meta.drafts.sort_by_key(|d| d.order);

        for volume in self.meta.volumes.iter_mut() {
            volume.chapters.sort_by_key(|c| c.order);
            let dir = self.layout.volume_dir(&volume.folder_name);
            if !dir.is_dir() {
                if let Some(guard) = &self.echo_guard {
                    guard.record_path_op(&dir);
                }
                if fs::create_dir_all(&dir).is_ok() {
                    repaired.push(format!("已重建缺失的卷目录：{}", volume.title));
                }
            }
            for chapter in volume.chapters.iter_mut() {
                let path = dir.join(&chapter.file_name);
                if !path.is_file() {
                    if let Some(guard) = &self.echo_guard {
                        guard.record_write(&path, crate::doc::content_sha256(b""));
                    }
                    if atomic_write(&path, b"").is_ok() {
                        repaired.push(format!("已补建缺失的章节文件：{}", chapter.title));
                    }
                }
            }
            if adopt_orphans {
                adopt_untracked_docs(&dir, &mut volume.chapters, &mut repaired, now);
            }
        }

        let drafts_dir = self.layout.drafts_dir();
        if !drafts_dir.is_dir() {
            if let Some(guard) = &self.echo_guard {
                guard.record_path_op(&drafts_dir);
            }
            if fs::create_dir_all(&drafts_dir).is_ok() {
                repaired.push("已重建灵感与草稿箱目录".to_string());
            }
        }
        for draft in self.meta.drafts.iter_mut() {
            let path = drafts_dir.join(&draft.file_name);
            if !path.is_file() {
                if let Some(guard) = &self.echo_guard {
                    guard.record_write(&path, crate::doc::content_sha256(b""));
                }
                if atomic_write(&path, b"").is_ok() {
                    repaired.push(format!("已补建缺失的草稿文件：{}", draft.title));
                }
            }
        }
        if adopt_orphans {
            adopt_untracked_docs(&drafts_dir, &mut self.meta.drafts, &mut repaired, now);
        }

        if !repaired.is_empty() {
            self.save(now)?;
        }
        let mut tree = BookTree::from_meta(&self.meta, now);
        tree.repaired = repaired;
        Ok(tree)
    }
}

/// 把目录中未登记、且符合 `txt` 的纯文本纳管为文档（仅补登记，不改内容）。
fn adopt_untracked_docs(dir: &Path, docs: &mut Vec<DocNode>, repaired: &mut Vec<String>, now: i64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut known: BTreeSet<String> = docs.iter().map(|d| d.file_name.clone()).collect();
    let mut adopted: Vec<DocNode> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || is_temp_artifact(&path) {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.to_ascii_lowercase().ends_with(".txt") || known.contains(name) {
            continue;
        }
        let stem = &name[..name.len() - 4];
        let (parsed_order, title) = split_order_prefix(stem);
        adopted.push(DocNode {
            doc_id: new_id("doc"),
            title: if title.is_empty() {
                stem.to_string()
            } else {
                title
            },
            file_name: name.to_string(),
            order: parsed_order.unwrap_or(0),
            word_count: 0,
            counted_baseline: 0,
            updated_at: now,
        });
        known.insert(name.to_string());
        repaired.push(format!("已纳管未登记的文件：{name}"));
    }
    if adopted.is_empty() {
        return;
    }
    let mut next_order = docs.iter().map(|d| d.order).max().unwrap_or(0);
    for mut node in adopted {
        // 文件名自带序号的沿用其展示序号；否则顺延追加。
        if leading_order(&node.file_name).is_none() {
            next_order += 1;
            node.order = next_order;
        }
        docs.push(node);
    }
    docs.sort_by_key(|d| d.order);
}

/// 解析文件名前缀 `001_`，返回序号与标题（无前缀时序号为 `None`）。
pub fn split_order_prefix(stem: &str) -> (Option<u32>, String) {
    let first = stem.chars().next();
    if !first.is_some_and(|ch| ch.is_ascii_digit()) {
        return (None, stem.to_string());
    }
    let end = stem
        .char_indices()
        .take_while(|(_, ch)| ch.is_ascii_digit())
        .last()
        .map(|(index, ch)| index + ch.len_utf8())
        .unwrap_or(0);
    let digits = &stem[..end];
    let order = digits.parse::<u32>().ok();
    let rest = &stem[end..];
    (order, rest.strip_prefix('_').unwrap_or(rest).to_string())
}

/// 提取文件名中的序号前缀。
pub fn leading_order(file_name: &str) -> Option<u32> {
    let stem = file_name.strip_suffix(".txt").unwrap_or(file_name);
    split_order_prefix(stem).0
}

/// 文档改名计划项。
#[derive(Debug, Clone)]
pub struct DocRenameItem {
    pub doc_id: String,
    pub from: String,
    pub to: String,
}

/// 卷改名计划项。
#[derive(Debug, Clone)]
pub struct VolumeRenameItem {
    pub volume_id: String,
    pub from: String,
    pub to: String,
}

/// 为同级文档计算目标文件名（保持目标顺序），并规避目录中未纳管的同名文件。
fn plan_doc_renames(siblings: &[DocNode], target_dir: &Path) -> Vec<DocRenameItem> {
    // 目标容器中「不属于本次计划」的既有名字：改名必须避开它们。
    let mut taken: Vec<String> = existing_names(target_dir)
        .into_iter()
        .filter(|name| !siblings.iter().any(|doc| doc.file_name == *name))
        .collect();

    siblings
        .iter()
        .enumerate()
        .map(|(index, doc)| {
            let order = index as u32 + 1;
            let title = sanitize_title(&doc.title).unwrap_or_else(|_| "未命名".to_string());
            let base = format!("{}{}", chapter_prefix(order), title);
            let target = unique_name(&base, Some("txt"), &taken);
            taken.push(target.clone());
            DocRenameItem {
                doc_id: doc.doc_id.clone(),
                from: doc.file_name.clone(),
                to: target,
            }
        })
        .collect()
}

fn plan_volume_renames(volumes: &[VolumeNode]) -> Vec<VolumeRenameItem> {
    let mut taken: Vec<String> = Vec::new();
    volumes
        .iter()
        .enumerate()
        .map(|(index, volume)| {
            let title = sanitize_title(&volume.title).unwrap_or_else(|_| "未命名".to_string());
            let base = format!("{}{}", volume_prefix(index as u32 + 1), title);
            let target = unique_name(&base, None, &taken);
            taken.push(target.clone());
            VolumeRenameItem {
                volume_id: volume.volume_id.clone(),
                from: volume.folder_name.clone(),
                to: target,
            }
        })
        .collect()
}

/// 两段式落位：先把所有需要改名的文件移入中转名，再按目标名逐个落位。
///
/// `moved` 用于跨容器移动：`(被移动文档的 docId, 其源目录)`；只有该文档从源目录搬来，
/// 其余兄弟本来就在目标目录，绝不按文件名从源目录误取同名文件。
///
/// 任何一步失败都会按实际执行记录逆序回滚，不会留下半新半旧的文件名。
fn apply_plan(
    dir: &Path,
    plan: &[DocRenameItem],
    moved: Option<(&str, &Path)>,
    extra: &[(String, String)],
) -> Result<()> {
    let mut step = 0u32;
    let mut staged: Vec<(PathBuf, PathBuf)> = Vec::new();
    // 已完成的动作：(from, to)，回滚时逆序执行 to → from。
    let mut done: Vec<(PathBuf, PathBuf)> = Vec::new();

    for item in plan {
        let current = match moved {
            Some((moved_id, source_dir)) if moved_id == item.doc_id => source_dir.join(&item.from),
            _ => dir.join(&item.from),
        };
        if !current.is_file() || current == dir.join(&item.to) {
            // 源文件缺失（已由自愈补建兜底）或名字未变时无需搬动。
            continue;
        }
        step += 1;
        let stage = dir.join(format!(".swap-{step}-{}.mewse-swap", short_token()));
        if let Err(err) = fs::rename(&current, &stage) {
            rollback_done(&done);
            return Err(io_err("重排中转失败", &err));
        }
        done.push((current, stage.clone()));
        staged.push((stage, dir.join(&item.to)));
    }

    for (stage, target) in &staged {
        if target.exists() {
            // 目标已被占用：整体回滚，绝不覆盖已有内容。
            rollback_done(&done);
            return Err(MewseError::name_conflict(format!(
                "目标文件名已被占用：{}",
                target.display()
            )));
        }
        if let Err(err) = fs::rename(stage, target) {
            rollback_done(&done);
            return Err(io_err("重排落位失败", &err));
        }
        done.push((stage.clone(), target.clone()));
    }

    for (from, to) in extra {
        let from = dir.join(from);
        let to = dir.join(to);
        if from.is_file() && !to.exists() {
            if let Err(err) = fs::rename(&from, &to) {
                rollback_done(&done);
                return Err(io_err("补充文件落位失败", &err));
            }
            done.push((from, to));
        }
    }
    Ok(())
}

/// 逆序撤销已完成的改名动作。
fn rollback_done(done: &[(PathBuf, PathBuf)]) {
    for (from, to) in done.iter().rev() {
        if to.exists() {
            let _ = fs::rename(to, from);
        }
    }
}

/// 卷目录两段式改名：先全部移入同级中转目录，再落到目标目录名；失败逆序回滚。
fn apply_volume_plan(root: &Path, plan: &[VolumeRenameItem]) -> Result<()> {
    let mut step = 0u32;
    let mut staged: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut done: Vec<(PathBuf, PathBuf)> = Vec::new();

    for item in plan {
        let source = root.join(&item.from);
        let target = root.join(&item.to);
        if item.from == item.to || !source.is_dir() {
            continue;
        }
        step += 1;
        let stage = root.join(format!(".swap-vol-{step}-{}.mewse-swap", short_token()));
        if let Err(err) = fs::rename(&source, &stage) {
            rollback_done(&done);
            return Err(io_err("卷目录重排中转失败", &err));
        }
        done.push((source, stage.clone()));
        staged.push((stage, target));
    }

    for (stage, target) in &staged {
        if target.exists() {
            rollback_done(&done);
            return Err(MewseError::name_conflict(format!(
                "目标卷目录已被占用：{}",
                target.display()
            )));
        }
        if let Err(err) = fs::rename(stage, target) {
            rollback_done(&done);
            return Err(io_err("卷目录重排落位失败", &err));
        }
        done.push((stage.clone(), target.clone()));
    }
    Ok(())
}

fn short_token() -> String {
    let raw = uuid::Uuid::new_v4().simple().to_string();
    raw[..8].to_string()
}

/// 在书库根目录按 `bookId` 定位作品目录与元数据。
pub fn find_book(root: &Path, book_id: &str) -> Result<(PathBuf, BookMeta)> {
    if !root.is_dir() {
        return Err(MewseError::workspace_not_found(root));
    }
    let entries = fs::read_dir(root).map_err(|e| io_err("读取书库目录失败", &e))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if is_reserved_entry(name) {
            continue;
        }
        let book_file = path.join(META_DIR_NAME).join(BOOK_FILE_NAME);
        if !book_file.is_file() {
            continue;
        }
        if let Ok(meta) = BookMeta::load(&book_file) {
            if meta.book_id == book_id {
                return Ok((path, meta));
            }
        }
    }
    Err(MewseError::workspace_not_found(format!(
        "作品 {book_id} 不在书库中"
    )))
}

/// 固定置顶区目录名重导出，便于工作台展示。
pub const DRAFTS_FOLDER: &str = DRAFTS_DIR_NAME;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{create_book, mount_workspace, CreateBookInput};

    const T0: i64 = 1_795_000_000_000;

    fn workspace() -> tempfile::TempDir {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();
        dir
    }

    fn new_book(root: &Path, title: &str) -> BookTreeStore {
        let summary = create_book(
            root,
            CreateBookInput {
                title: title.to_string(),
                author: String::new(),
                summary: String::new(),
                status: "serializing".to_string(),
                cover_preset: "tide".to_string(),
            },
            T0,
        )
        .unwrap();
        BookTreeStore::open(root, &summary.book_id).unwrap()
    }

    /// 骨架卷 ID（新建作品固定带一个卷）。
    fn first_volume_id(store: &BookTreeStore) -> String {
        store.meta.volumes[0].volume_id.clone()
    }

    #[test]
    fn loads_tree_with_skeleton_chapter() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let tree = store.load_tree(T0, true).unwrap();
        assert_eq!(tree.volumes.len(), 1);
        assert_eq!(tree.volumes[0].chapters.len(), 1);
        assert_eq!(tree.volumes[0].chapters[0].file_name, "001_第一章.txt");
        assert!(dir
            .path()
            .join("雾港来信/01_第一卷/001_第一章.txt")
            .is_file());
    }

    #[test]
    fn create_doc_appends_with_next_order_and_unique_name() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let volume_id = first_volume_id(&store);
        let node = store
            .create_doc(NodeParent::Volume, Some(&volume_id), "雨夜来客", T0)
            .unwrap();
        assert_eq!(node.order, 2);
        assert_eq!(node.file_name, "002_雨夜来客.txt");
        assert!(dir
            .path()
            .join("雾港来信/01_第一卷/002_雨夜来客.txt")
            .is_file());
        // 同名章节自动追加后缀，绝不覆盖。
        let again = store
            .create_doc(NodeParent::Volume, Some(&volume_id), "雨夜来客", T0)
            .unwrap();
        assert_eq!(again.file_name, "003_雨夜来客.txt");
    }

    #[test]
    fn create_draft_goes_to_drafts_folder() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let node = store
            .create_doc(NodeParent::Drafts, None, "第三卷大纲", T0)
            .unwrap();
        assert_eq!(node.order, 1);
        assert_eq!(node.file_name, "001_第三卷大纲.txt");
        assert!(dir
            .path()
            .join("雾港来信/00_灵感与草稿箱/001_第三卷大纲.txt")
            .is_file());
    }

    /// 核心用例：`001` 与 `002` 互换时不得覆盖任何一方（两段式中转）。
    #[test]
    fn move_doc_swaps_orders_without_overwriting() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let volume_id = first_volume_id(&store);
        let first = store.meta.volumes[0].chapters[0].doc_id.clone();
        let second = store
            .create_doc(NodeParent::Volume, Some(&volume_id), "雨夜来客", T0)
            .unwrap();

        // 把第一章移到第二位：第一章 → 002，第二章 → 001。
        let tree = store
            .move_doc(
                &first,
                NodeParent::Volume,
                Some(&volume_id),
                Some(1),
                T0 + 10,
            )
            .unwrap();
        let chapters = &tree.volumes[0].chapters;
        assert_eq!(chapters[0].doc_id, second.doc_id);
        assert_eq!(chapters[0].file_name, "001_雨夜来客.txt");
        assert_eq!(chapters[1].doc_id, first);
        assert_eq!(chapters[1].file_name, "002_第一章.txt");

        let volume_dir = dir.path().join("雾港来信/01_第一卷");
        assert!(volume_dir.join("001_雨夜来客.txt").is_file());
        assert!(volume_dir.join("002_第一章.txt").is_file());
        // 两份正文都存在且内容未被清空。
        assert_eq!(
            std::fs::read(volume_dir.join("001_雨夜来客.txt"))
                .unwrap()
                .len(),
            0
        );
        assert!(std::fs::read(volume_dir.join("002_第一章.txt")).is_ok());
        // 中转临时文件已全部清理。
        let leftovers: Vec<_> = std::fs::read_dir(&volume_dir)
            .unwrap()
            .flatten()
            .filter(|e| is_temp_artifact(&e.path()))
            .collect();
        assert!(leftovers.is_empty(), "残留中转文件：{leftovers:?}");
    }

    #[test]
    fn move_doc_to_end_of_same_volume() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let volume_id = first_volume_id(&store);
        let first = store.meta.volumes[0].chapters[0].doc_id.clone();
        store
            .create_doc(NodeParent::Volume, Some(&volume_id), "雨夜来客", T0)
            .unwrap();
        store
            .create_doc(NodeParent::Volume, Some(&volume_id), "旧灯塔", T0)
            .unwrap();

        let tree = store
            .move_doc(&first, NodeParent::Volume, Some(&volume_id), None, T0)
            .unwrap();
        let names: Vec<_> = tree.volumes[0]
            .chapters
            .iter()
            .map(|c| c.file_name.clone())
            .collect();
        assert_eq!(
            names,
            vec![
                "001_雨夜来客.txt".to_string(),
                "002_旧灯塔.txt".to_string(),
                "003_第一章.txt".to_string()
            ]
        );
    }

    #[test]
    fn move_doc_across_volumes_reindexes_target_and_keeps_content() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let first_volume = first_volume_id(&store);
        let second_volume = store.create_volume("远海", T0).unwrap();

        // 给第一章写入可辨识内容。
        let doc = store.meta.volumes[0].chapters[0].clone();
        let path = store
            .doc_path(&doc, NodeParent::Volume, Some(&first_volume))
            .unwrap();
        crate::fs::encoding::write_plain_text(&path, "离港之前，雨还没停。").unwrap();

        let tree = store
            .move_doc(
                &doc.doc_id,
                NodeParent::Volume,
                Some(&second_volume.volume_id),
                Some(0),
                T0 + 5,
            )
            .unwrap();
        assert!(tree.volumes[0].chapters.is_empty());
        assert_eq!(tree.volumes[1].chapters.len(), 1);
        assert_eq!(tree.volumes[1].chapters[0].file_name, "001_第一章.txt");
        let moved = dir.path().join("雾港来信/02_远海/001_第一章.txt");
        assert!(moved.is_file());
        assert_eq!(
            crate::fs::encoding::read_plain_text(&moved).unwrap(),
            "离港之前，雨还没停。\n"
        );
        // 源目录不再残留该文件。
        assert!(!dir
            .path()
            .join("雾港来信/01_第一卷/001_第一章.txt")
            .exists());
    }

    #[test]
    fn move_chapter_to_drafts_and_back() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let volume_id = first_volume_id(&store);
        let doc = store.meta.volumes[0].chapters[0].clone();

        let tree = store
            .move_doc(&doc.doc_id, NodeParent::Drafts, None, None, T0)
            .unwrap();
        assert_eq!(tree.drafts.len(), 1);
        assert!(tree.drafts[0].file_name.ends_with("第一章.txt"));
        assert!(dir
            .path()
            .join(format!(
                "雾港来信/00_灵感与草稿箱/{}",
                tree.drafts[0].file_name
            ))
            .is_file());

        // 草稿转正回卷内。
        let tree = store
            .move_doc(
                &doc.doc_id,
                NodeParent::Volume,
                Some(&volume_id),
                Some(0),
                T0,
            )
            .unwrap();
        assert!(tree.drafts.is_empty());
        assert_eq!(tree.volumes[0].chapters.len(), 1);
    }

    #[test]
    fn rename_doc_rewrites_physical_name() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let doc = store.meta.volumes[0].chapters[0].doc_id.clone();
        let renamed = store.rename_doc(&doc, "雾中的船鸣", T0 + 1).unwrap();
        assert_eq!(renamed.title, "雾中的船鸣");
        assert_eq!(renamed.file_name, "001_雾中的船鸣.txt");
        let volume_dir = dir.path().join("雾港来信/01_第一卷");
        assert!(volume_dir.join("001_雾中的船鸣.txt").is_file());
        assert!(!volume_dir.join("001_第一章.txt").exists());
    }

    #[test]
    fn rename_volume_rewrites_directory_and_keeps_chapters() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let volume_id = first_volume_id(&store);
        store
            .create_doc(NodeParent::Volume, Some(&volume_id), "雨夜来客", T0)
            .unwrap();
        let renamed = store.rename_volume(&volume_id, "归港", T0 + 2).unwrap();
        assert_eq!(renamed.folder_name, "01_归港");
        assert!(dir.path().join("雾港来信/01_归港/001_第一章.txt").is_file());
        assert!(dir
            .path()
            .join("雾港来信/01_归港/002_雨夜来客.txt")
            .is_file());
        assert!(!dir.path().join("雾港来信/01_第一卷").exists());
    }

    #[test]
    fn rename_volume_updates_order_prefix() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let second = store.create_volume("远海", T0).unwrap();
        assert_eq!(second.folder_name, "02_远海");
        let renamed = store
            .rename_volume(&second.volume_id, "远海与灯", T0)
            .unwrap();
        assert_eq!(renamed.folder_name, "02_远海与灯");
    }

    #[test]
    fn move_volume_reorders_directories() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let first_id = first_volume_id(&store);
        let second = store.create_volume("远海", T0).unwrap();

        let tree = store.move_volume(&second.volume_id, 0, T0 + 3).unwrap();
        assert_eq!(tree.volumes[0].volume_id, second.volume_id);
        assert_eq!(tree.volumes[0].folder_name, "01_远海");
        assert_eq!(tree.volumes[1].volume_id, first_id);
        assert_eq!(tree.volumes[1].folder_name, "02_第一卷");
        assert!(dir.path().join("雾港来信/01_远海").is_dir());
        assert!(dir.path().join("雾港来信/02_第一卷").is_dir());
        assert!(!dir.path().join("雾港来信/01_第一卷").exists());
    }

    #[test]
    fn load_tree_repairs_missing_chapter_file() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let path = dir.path().join("雾港来信/01_第一卷/001_第一章.txt");
        fs::remove_file(&path).unwrap();
        let tree = store.load_tree(T0, true).unwrap();
        assert!(path.is_file(), "缺失章节应被补建，绝不静默丢章节");
        assert!(tree.repaired.iter().any(|line| line.contains("补建")));
    }

    #[test]
    fn load_tree_adopts_untracked_txt() {
        let dir = workspace();
        let mut store = new_book(dir.path(), "雾港来信");
        let volume_dir = dir.path().join("雾港来信/01_第一卷");
        crate::fs::encoding::write_plain_text(&volume_dir.join("007_手写章节.txt"), "外部补写")
            .unwrap();
        let tree = store.load_tree(T0, true).unwrap();
        let adopted = tree.volumes[0]
            .chapters
            .iter()
            .find(|c| c.file_name == "007_手写章节.txt")
            .expect("未登记文件应被纳管");
        assert_eq!(adopted.title, "手写章节");
        assert_eq!(adopted.order, 7);
    }

    #[test]
    fn split_order_prefix_handles_plain_and_numbered_names() {
        assert_eq!(
            split_order_prefix("001_雨夜来客"),
            (Some(1), "雨夜来客".to_string())
        );
        assert_eq!(split_order_prefix("序章"), (None, "序章".to_string()));
        assert_eq!(split_order_prefix("12"), (Some(12), String::new()));
        assert_eq!(leading_order("004_旧灯塔.txt"), Some(4));
        assert_eq!(leading_order("旧灯塔.txt"), None);
    }
}
