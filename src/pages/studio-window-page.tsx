import { PanelWindowPage } from '@/pages/panel-window-page';

/** 兼容入口：设定台独立悬浮窗委托给统一的 `PanelWindowPage`。 */
export function StudioWindowPage() {
  return <PanelWindowPage panelId="studio" />;
}
