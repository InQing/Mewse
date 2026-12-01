//! 设定台（Studio）跨窗拖拽停靠热区判定纯逻辑（平台无关）。
//!
//! 与前端 `src/utils/studioDock.ts` 保持 100% 同源几何规则：
//! - 有效视口：主窗口完整内容区（外扩 `16 * scale` 外缘容差，兼容最大化贴边拖动）；
//! - 左边缘：`cursor_x <= stage_phys_x + clamp(stage_w * 0.25, 140 * scale, 320 * scale)`（含左侧目录与左上顶栏）；
//! - 右边缘：`cursor_x >= stage_phys_x + stage_w - edge_w`（含右上顶栏）；
//! - 顶部中央：非左右边缘且 `cursor_y <= stage_phys_y + clamp(stage_h * 0.10, 48 * scale, 72 * scale)`（含顶栏中央）；
//! - 窄窗口守卫：分屏最小舞台逻辑宽 `650px`；不足时若展开了左侧目录且折叠后（`+204px`）达标则自动折叠目录，否则阻塞停靠。

use serde::{Deserialize, Serialize};

/// 停靠分屏所需的最小主窗口写作舞台逻辑宽度（正文 300px + 分隔条 9px + 设定台 340px）。
pub const STUDIO_DOCK_MIN_STAGE_WIDTH: f64 = 650.0;
/// 左侧目录展开态相较折叠态额外占用的固定逻辑宽度（248px - 44px）。
pub const SIDEBAR_EXPANDED_EXTRA_WIDTH: f64 = 204.0;
/// 窗口外缘贴边容差（逻辑像素）：避免全屏/最大化时紧贴屏幕边缘导致指针越界脱靶。
pub const DOCK_OUTER_TOLERANCE_PX: f64 = 16.0;

/// 拖拽停靠热区枚举：左分屏、右分屏或顶部独占主画布。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StudioDockZone {
    Left,
    Right,
    Top,
}

/// 主窗口停靠预览蒙层状态载荷。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioDockPreviewPayload {
    pub zone: Option<StudioDockZone>,
    pub blocked: bool,
    pub reason: Option<String>,
    pub auto_collapse_sidebar: bool,
}

impl StudioDockPreviewPayload {
    /// 空预览（未命中任何停靠热区）。
    pub fn empty() -> Self {
        Self {
            zone: None,
            blocked: false,
            reason: None,
            auto_collapse_sidebar: false,
        }
    }
}

/// 跨窗停靠热区判定所需的物理坐标系几何输入。
#[derive(Debug, Clone, Copy)]
pub struct DockHitTestInput {
    pub cursor_x: f64,
    pub cursor_y: f64,
    pub window_phys_x: f64,
    pub window_phys_y: f64,
    pub window_phys_w: f64,
    pub window_phys_h: f64,
    pub stage_phys_x: f64,
    pub stage_phys_y: f64,
    pub stage_phys_w: f64,
    pub stage_phys_h: f64,
    pub stage_logical_w: f64,
    pub main_scale: f64,
    pub sidebar_collapsed: bool,
}

/// 在物理像素坐标系下判定全局指针是否命中主窗口的左/右分屏或顶部独占热区。
pub fn hit_test_dock_zone(input: DockHitTestInput) -> StudioDockPreviewPayload {
    if input.stage_phys_w <= 0.0 || input.stage_phys_h <= 0.0 || input.main_scale <= 0.0 {
        return StudioDockPreviewPayload::empty();
    }

    let (win_x, win_y, win_w, win_h) = if input.window_phys_w > 0.0 && input.window_phys_h > 0.0 {
        (
            input.window_phys_x,
            input.window_phys_y,
            input.window_phys_w,
            input.window_phys_h,
        )
    } else {
        (
            input.stage_phys_x,
            input.stage_phys_y,
            input.stage_phys_w,
            input.stage_phys_h,
        )
    };

    let outer_tol = DOCK_OUTER_TOLERANCE_PX * input.main_scale;
    if input.cursor_x < win_x - outer_tol
        || input.cursor_x > win_x + win_w + outer_tol
        || input.cursor_y < win_y - outer_tol
        || input.cursor_y > win_y + win_h + outer_tol
    {
        return StudioDockPreviewPayload::empty();
    }

    let edge_w =
        (input.stage_phys_w * 0.25).clamp(140.0 * input.main_scale, 320.0 * input.main_scale);
    let top_h = (input.stage_phys_h * 0.10).clamp(48.0 * input.main_scale, 72.0 * input.main_scale);

    let zone = if input.cursor_x <= input.stage_phys_x + edge_w {
        StudioDockZone::Left
    } else if input.cursor_x >= input.stage_phys_x + input.stage_phys_w - edge_w {
        StudioDockZone::Right
    } else if input.cursor_y <= input.stage_phys_y + top_h {
        StudioDockZone::Top
    } else {
        return StudioDockPreviewPayload::empty();
    };

    if matches!(zone, StudioDockZone::Left | StudioDockZone::Right)
        && input.stage_logical_w < STUDIO_DOCK_MIN_STAGE_WIDTH
    {
        if !input.sidebar_collapsed
            && input.stage_logical_w + SIDEBAR_EXPANDED_EXTRA_WIDTH >= STUDIO_DOCK_MIN_STAGE_WIDTH
        {
            return StudioDockPreviewPayload {
                zone: Some(zone),
                blocked: false,
                reason: None,
                auto_collapse_sidebar: true,
            };
        }
        return StudioDockPreviewPayload {
            zone: Some(zone),
            blocked: true,
            reason: Some("窗口较窄，无法停靠分屏".to_string()),
            auto_collapse_sidebar: false,
        };
    }

    StudioDockPreviewPayload {
        zone: Some(zone),
        blocked: false,
        reason: None,
        auto_collapse_sidebar: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_input() -> DockHitTestInput {
        DockHitTestInput {
            cursor_x: 700.0,
            cursor_y: 400.0,
            window_phys_x: 0.0,
            window_phys_y: 44.0,
            window_phys_w: 1248.0,
            window_phys_h: 800.0,
            stage_phys_x: 248.0,
            stage_phys_y: 100.0,
            stage_phys_w: 1000.0,
            stage_phys_h: 700.0,
            stage_logical_w: 1000.0,
            main_scale: 1.0,
            sidebar_collapsed: false,
        }
    }

    #[test]
    fn dock_hit_test_matches_full_window_left_right_top_and_safe_center() {
        // 左侧舞台内缘
        let left = hit_test_dock_zone(DockHitTestInput {
            cursor_x: 320.0,
            cursor_y: 400.0,
            ..base_input()
        });
        assert_eq!(left.zone, Some(StudioDockZone::Left));
        assert!(!left.blocked);

        // 左上角（覆盖左侧目录区 + 顶栏高度）应命中 Left
        let top_left_sidebar = hit_test_dock_zone(DockHitTestInput {
            cursor_x: 100.0,
            cursor_y: 60.0,
            ..base_input()
        });
        assert_eq!(top_left_sidebar.zone, Some(StudioDockZone::Left));
        assert!(!top_left_sidebar.blocked);

        // 右边缘 + 右上角顶栏应命中 Right
        let right = hit_test_dock_zone(DockHitTestInput {
            cursor_x: 1080.0,
            cursor_y: 400.0,
            ..base_input()
        });
        assert_eq!(right.zone, Some(StudioDockZone::Right));
        assert!(!right.blocked);

        let top_right_bar = hit_test_dock_zone(DockHitTestInput {
            cursor_x: 1180.0,
            cursor_y: 60.0,
            ..base_input()
        });
        assert_eq!(top_right_bar.zone, Some(StudioDockZone::Right));
        assert!(!top_right_bar.blocked);

        // 最大化贴边外缘 16px 容差内应命中 Right
        let edge_tol = hit_test_dock_zone(DockHitTestInput {
            cursor_x: 1258.0,
            cursor_y: 320.0,
            ..base_input()
        });
        assert_eq!(edge_tol.zone, Some(StudioDockZone::Right));

        // 顶部中央（含顶栏中央及舞台顶 10%）应命中 Top
        let top = hit_test_dock_zone(DockHitTestInput {
            cursor_x: 700.0,
            cursor_y: 70.0,
            ..base_input()
        });
        assert_eq!(top.zone, Some(StudioDockZone::Top));
        assert!(!top.blocked);

        // 中间安全区
        let center = hit_test_dock_zone(base_input());
        assert_eq!(center.zone, None);

        // 彻底超出窗口外缘容差
        let outside = hit_test_dock_zone(DockHitTestInput {
            cursor_x: -40.0,
            cursor_y: 400.0,
            ..base_input()
        });
        assert_eq!(outside.zone, None);
    }

    #[test]
    fn dock_hit_test_handles_hidpi_and_narrow_stage_guard() {
        let scale = 1.5;
        let narrow = DockHitTestInput {
            cursor_x: 300.0,
            cursor_y: 500.0,
            window_phys_x: 0.0,
            window_phys_y: 16.0,
            window_phys_w: 808.0 * scale,
            window_phys_h: 700.0 * scale,
            stage_phys_x: 200.0,
            stage_phys_y: 100.0,
            stage_phys_w: 560.0 * scale,
            stage_phys_h: 600.0 * scale,
            stage_logical_w: 560.0,
            main_scale: scale,
            sidebar_collapsed: false,
        };

        let auto_collapse = hit_test_dock_zone(narrow);
        assert_eq!(auto_collapse.zone, Some(StudioDockZone::Left));
        assert!(!auto_collapse.blocked);
        assert!(auto_collapse.auto_collapse_sidebar);

        let blocked = hit_test_dock_zone(DockHitTestInput {
            sidebar_collapsed: true,
            ..narrow
        });
        assert_eq!(blocked.zone, Some(StudioDockZone::Left));
        assert!(blocked.blocked);
        assert!(blocked.reason.is_some());

        let top_still_ok = hit_test_dock_zone(DockHitTestInput {
            cursor_x: 200.0 + 280.0 * scale,
            cursor_y: 100.0 + 30.0 * scale,
            sidebar_collapsed: true,
            ..narrow
        });
        assert_eq!(top_still_ok.zone, Some(StudioDockZone::Top));
        assert!(!top_still_ok.blocked);
    }
}
