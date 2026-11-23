//! 非正文元数据无冲突自动合并（功能设计 §4.4.5、架构 §4.2-4）：
//!
//! 1. `daily_stats.json`：按 `日期 -> deviceId` 分桶取并集（同设备取 `updatedAt` 较新者），100% 无损叠加；
//! 2. `book.json`：按 `docId` / `volumeId` 集合并集（保留双方离线新增，解决跨卷移动归属），
//!    排除已知移入回收站或确认删除的条目，并支持随后按物理文件自愈校准。

use std::collections::{BTreeMap, HashMap, HashSet};

use crate::book::meta::{BookMeta, DocNode, VolumeNode};
use crate::book::tree::NodeParent;
use crate::stats::DailyStats;

/// 合并双端 `daily_stats.json`：按自然日与设备 ID 分桶无损并集（绝不覆盖另一台设备的当天产出）。
pub fn merge_daily_stats(local: &DailyStats, cloud: &DailyStats) -> DailyStats {
    let mut merged = DailyStats {
        schema_version: local.schema_version.max(cloud.schema_version),
        days: local.days.clone(),
    };
    for (date_key, cloud_day) in &cloud.days {
        let day_slot = merged.days.entry(date_key.clone()).or_default();
        for (device_id, cloud_dev) in &cloud_day.devices {
            match day_slot.devices.get(device_id) {
                Some(local_dev) if local_dev.updated_at > cloud_dev.updated_at => {}
                Some(local_dev)
                    if local_dev.updated_at == cloud_dev.updated_at
                        && local_dev.doc_deltas.len() >= cloud_dev.doc_deltas.len() => {}
                _ => {
                    day_slot
                        .devices
                        .insert(device_id.clone(), cloud_dev.clone());
                }
            }
        }
    }
    merged
}

#[derive(Debug, Clone)]
struct PlacedDoc {
    parent: NodeParent,
    volume_id: Option<String>,
    node: DocNode,
    prefer_local: bool,
}

/// 合并双端 `_meta/book.json` 结构（无冲突自动合并）：
/// - `excluded_doc_ids`: 已确认移入回收站或确认删除的 `docId`，合并时绝不从另一侧旧 `book.json` 复活；
/// - `prefer_local_doc_ids`: 明确应保留本地统计口径（`wordCount`/`countedBaseline`）的文档（如尚未拉取更新或保留本地）。
pub fn merge_book_meta(
    local: &BookMeta,
    cloud: &BookMeta,
    excluded_doc_ids: &HashSet<String>,
    prefer_local_doc_ids: &HashSet<String>,
) -> BookMeta {
    let pick_local_header = local.updated_at >= cloud.updated_at;
    let header = if pick_local_header { local } else { cloud };

    // 1. 收集双端全部 Volume 的元信息（按 volumeId 并集，更新的 updatedAt 决定卷名/序号）。
    let mut volumes_map: BTreeMap<String, VolumeNode> = BTreeMap::new();
    for vol in &local.volumes {
        volumes_map.insert(
            vol.volume_id.clone(),
            VolumeNode {
                chapters: Vec::new(),
                ..vol.clone()
            },
        );
    }
    for vol in &cloud.volumes {
        match volumes_map.get(&vol.volume_id) {
            Some(existing) if existing.updated_at >= vol.updated_at => {}
            _ => {
                volumes_map.insert(
                    vol.volume_id.clone(),
                    VolumeNode {
                        chapters: Vec::new(),
                        ..vol.clone()
                    },
                );
            }
        }
    }

    // 2. 收集双端全部文档并按 docId 去重（确保同一 docId 只归属一个容器，解决跨卷/草稿转正移动）。
    let mut docs_map: HashMap<String, PlacedDoc> = HashMap::new();
    let mut insert_doc =
        |parent: NodeParent, vol_id: Option<&str>, doc: &DocNode, is_local: bool| {
            if excluded_doc_ids.contains(&doc.doc_id) {
                return;
            }
            let candidate = PlacedDoc {
                parent,
                volume_id: vol_id.map(str::to_string),
                node: doc.clone(),
                prefer_local: is_local,
            };
            match docs_map.get(&doc.doc_id) {
                None => {
                    docs_map.insert(doc.doc_id.clone(), candidate);
                }
                Some(existing) => {
                    let take_new = if prefer_local_doc_ids.contains(&doc.doc_id) {
                        is_local
                    } else {
                        doc.updated_at > existing.node.updated_at
                            || (doc.updated_at == existing.node.updated_at && is_local)
                    };
                    if take_new {
                        let mut chosen = candidate;
                        // 若未指定优先本端且保留了同文档，保留较可信的字数基准
                        if !is_local
                            && existing.prefer_local
                            && prefer_local_doc_ids.contains(&doc.doc_id)
                        {
                            chosen.node.word_count = existing.node.word_count;
                            chosen.node.counted_baseline = existing.node.counted_baseline;
                        }
                        docs_map.insert(doc.doc_id.clone(), chosen);
                    }
                }
            }
        };

    for d in &local.drafts {
        insert_doc(NodeParent::Drafts, None, d, true);
    }
    for v in &local.volumes {
        for ch in &v.chapters {
            insert_doc(NodeParent::Volume, Some(&v.volume_id), ch, true);
        }
    }
    for d in &cloud.drafts {
        insert_doc(NodeParent::Drafts, None, d, false);
    }
    for v in &cloud.volumes {
        for ch in &v.chapters {
            insert_doc(NodeParent::Volume, Some(&v.volume_id), ch, false);
        }
    }

    // 3. 把去重后的文档放回各自目标容器，并按 order 排序。
    let mut drafts: Vec<DocNode> = Vec::new();
    for placed in docs_map.into_values() {
        match placed.parent {
            NodeParent::Drafts => drafts.push(placed.node),
            NodeParent::Volume => {
                if let Some(vid) = &placed.volume_id {
                    if let Some(vol) = volumes_map.get_mut(vid) {
                        vol.chapters.push(placed.node);
                        continue;
                    }
                }
                // 极少见兜底：目标卷不存在时落入草稿箱，绝不静默丢章。
                drafts.push(placed.node);
            }
        }
    }
    drafts.sort_by(|a, b| a.order.cmp(&b.order).then(a.doc_id.cmp(&b.doc_id)));

    let mut volumes: Vec<VolumeNode> = volumes_map.into_values().collect();
    for vol in &mut volumes {
        vol.chapters
            .sort_by(|a, b| a.order.cmp(&b.order).then(a.doc_id.cmp(&b.doc_id)));
    }
    volumes.sort_by(|a, b| a.order.cmp(&b.order).then(a.volume_id.cmp(&b.volume_id)));

    BookMeta {
        schema_version: local.schema_version.max(cloud.schema_version),
        book_id: local.book_id.clone(),
        title: header.title.clone(),
        author: header.author.clone(),
        summary: header.summary.clone(),
        status: header.status,
        cover: header.cover.clone(),
        created_at: local.created_at.min(cloud.created_at),
        updated_at: local.updated_at.max(cloud.updated_at),
        drafts,
        volumes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::meta::{BookStatus, Cover};

    #[test]
    fn merge_daily_stats_preserves_all_devices_on_same_day() {
        let mut local = DailyStats::default();
        local.record_doc_delta("2026-11-22", "dev-win", "doc-1", 1200, 100);
        local.record_doc_delta("2026-11-22", "dev-mac", "doc-2", 300, 90);

        let mut cloud = DailyStats::default();
        cloud.record_doc_delta("2026-11-22", "dev-mac", "doc-2", 500, 150);
        cloud.record_doc_delta("2026-11-21", "dev-mac", "doc-2", 800, 50);

        let merged = merge_daily_stats(&local, &cloud);
        assert_eq!(merged.book_today_net_delta_display("2026-11-22"), 1700);
        assert_eq!(merged.book_today_net_delta_display("2026-11-21"), 800);
        assert_eq!(
            merged.doc_today_net_delta_display("2026-11-22", "doc-1"),
            1200
        );
        assert_eq!(
            merged.doc_today_net_delta_display("2026-11-22", "doc-2"),
            500
        );
    }

    #[test]
    fn merge_book_meta_unions_offline_chapters_and_respects_moves_and_deletes() {
        let mut local = BookMeta::new(
            "book-1".into(),
            "雾港来信",
            "",
            "",
            BookStatus::Serializing,
            Cover::default(),
            100,
        )
        .unwrap();
        local.volumes.push(VolumeNode {
            volume_id: "vol-1".into(),
            title: "第一卷".into(),
            folder_name: "01_第一卷".into(),
            order: 1,
            updated_at: 200,
            chapters: vec![
                DocNode::new(
                    "doc-1".into(),
                    "第一章".into(),
                    1,
                    100,
                    "001_第一章.txt".into(),
                ),
                DocNode::new(
                    "doc-local".into(),
                    "本地新增".into(),
                    2,
                    200,
                    "002_本地新增.txt".into(),
                ),
            ],
        });

        let mut cloud = BookMeta::new(
            "book-1".into(),
            "雾港来信",
            "",
            "",
            BookStatus::Serializing,
            Cover::default(),
            100,
        )
        .unwrap();
        cloud.volumes.push(VolumeNode {
            volume_id: "vol-1".into(),
            title: "第一卷".into(),
            folder_name: "01_第一卷".into(),
            order: 1,
            updated_at: 150,
            chapters: vec![
                DocNode::new(
                    "doc-1".into(),
                    "第一章".into(),
                    1,
                    100,
                    "001_第一章.txt".into(),
                ),
                DocNode::new(
                    "doc-cloud".into(),
                    "云端新增".into(),
                    2,
                    250,
                    "002_云端新增.txt".into(),
                ),
                DocNode::new(
                    "doc-deleted".into(),
                    "已删除".into(),
                    3,
                    100,
                    "003_已删除.txt".into(),
                ),
            ],
        });

        let excluded: HashSet<String> = ["doc-deleted".to_string()].into_iter().collect();
        let merged = merge_book_meta(&local, &cloud, &excluded, &HashSet::new());
        let ids: Vec<&str> = merged.volumes[0]
            .chapters
            .iter()
            .map(|c| c.doc_id.as_str())
            .collect();
        assert_eq!(ids, vec!["doc-1", "doc-cloud", "doc-local"]);
    }
}
