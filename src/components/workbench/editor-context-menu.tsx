import {
  BookOpen,
  Check,
  CheckSquare,
  Clipboard,
  Compass,
  Copy,
  Diamond,
  FilePenLine,
  MessageSquare,
  MessageSquarePlus,
  Minus,
  RotateCcw,
  Scissors,
  Users,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { cn } from '@/lib/utils';
import type { EntityDictionaryItem } from '@/stores/studio';
import type { AnnotationItem, ForeshadowItem } from '@/types/ipc';
import { formatShortcut, isMacPlatform } from '@/utils/shortcuts';

export interface EditorContextMenuState {
  x: number;
  y: number;
  hasSelection: boolean;
  selectedText: string;
  selectionFrom: number;
  selectionTo: number;
  isChapter: boolean;
  hasAuthorNote: boolean;
  focusMode: boolean;
  hitEntity: EntityDictionaryItem | null;
  hitAnnotation: AnnotationItem | null;
  hitForeshadow: { item: ForeshadowItem; anchorId: string | null } | null;
}

export interface EditorContextMenuProps {
  menu: EditorContextMenuState | null;
  onClose: () => void;
  onViewEntity: (entity: EntityDictionaryItem) => void;
  onViewAnnotation: (ann: AnnotationItem) => void;
  onToggleAnnotationResolved: (ann: AnnotationItem) => void;
  onViewForeshadow: (item: ForeshadowItem, anchorId: string | null) => void;
  onAddAnnotation: () => void;
  onAddForeshadow: () => void;
  onAddToWorld: (term: string) => void;
  onAddCharacter: (term: string) => void;
  onInsertAuthorNote: () => void;
  onInsertDivider: () => void;
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onSelectAll: () => void;
}

interface MenuItemSpec {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  shortcut?: string;
  disabled?: boolean;
  priority?: boolean;
  action: () => void;
}

interface MenuSectionSpec {
  key: string;
  label?: string;
  items: MenuItemSpec[];
}

/**
 * 专属主题右键菜单（V2-S2-FR-1.1 / 1.2 / 1.3）：
 * - 全面接管浏览器/WebView2 原生白色菜单，所有色彩使用 `var(--*)` Token 适配 6 套护眼主题；
 * - 命中批注、伏笔或设定词时顶部优先露出对应快捷操作；
 * - 支持有选区 / 无选区光标处 / 专注模式动态语境呈现。
 */
export function EditorContextMenu({
  menu,
  onClose,
  onViewEntity,
  onViewAnnotation,
  onToggleAnnotationResolved,
  onViewForeshadow,
  onAddAnnotation,
  onAddForeshadow,
  onAddToWorld,
  onAddCharacter,
  onInsertAuthorNote,
  onInsertDivider,
  onCut,
  onCopy,
  onPaste,
  onSelectAll,
}: EditorContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const isMac = isMacPlatform();

  const mod = isMac ? '⌘' : 'Ctrl+';

  const sections = useMemo<MenuSectionSpec[]>(() => {
    if (!menu) return [];
    const list: MenuSectionSpec[] = [];

    if (!menu.focusMode) {
      const hitItems: MenuItemSpec[] = [];
      if (menu.hitAnnotation) {
        const ann = menu.hitAnnotation;
        hitItems.push({
          id: 'ctx-view-ann',
          label: '查看 / 编辑此批注',
          icon: MessageSquare,
          priority: true,
          action: () => onViewAnnotation(ann),
        });
        if (ann.type !== 'note') {
          hitItems.push({
            id: 'ctx-toggle-ann',
            label: ann.resolved ? '重新打开此批注' : '标记此批注已解决',
            icon: ann.resolved ? RotateCcw : Check,
            priority: true,
            action: () => onToggleAnnotationResolved(ann),
          });
        }
      }
      if (menu.hitForeshadow) {
        const { item, anchorId } = menu.hitForeshadow;
        const shortTitle = item.title.length > 10 ? `${item.title.slice(0, 10)}…` : item.title;
        hitItems.push({
          id: 'ctx-view-fs',
          label: `查看伏笔：${shortTitle}`,
          icon: Diamond,
          priority: true,
          action: () => onViewForeshadow(item, anchorId),
        });
      }
      if (menu.hitEntity) {
        const entity = menu.hitEntity;
        hitItems.push({
          id: 'ctx-view-entity',
          label: `在设定台查看：${entity.title}`,
          icon: Compass,
          priority: true,
          action: () => onViewEntity(entity),
        });
      }
      if (hitItems.length > 0) {
        list.push({
          key: 'hit',
          label: '命中标记',
          items: hitItems,
        });
      }
    }

    if (!menu.focusMode) {
      if (menu.hasSelection) {
        const cleanTerm = menu.selectedText.replace(/\s+/g, '');
        const termTooLong = cleanTerm.length === 0 || cleanTerm.length > 24;
        list.push({
          key: 'create-selection',
          label: '创作操作',
          items: [
            {
              id: 'ctx-add-ann',
              label: '添加批注',
              icon: MessageSquarePlus,
              shortcut: formatShortcut('addAnnotation', isMac).replace(/ \+ /g, '+'),
              action: onAddAnnotation,
            },
            {
              id: 'ctx-add-fs',
              label: '埋为伏笔',
              icon: Diamond,
              shortcut: formatShortcut('addForeshadow', isMac).replace(/ \+ /g, '+'),
              action: onAddForeshadow,
            },
            {
              id: 'ctx-add-world',
              label: '收录至世界书',
              icon: BookOpen,
              disabled: termTooLong,
              action: () => onAddToWorld(cleanTerm),
            },
            {
              id: 'ctx-add-char',
              label: '新建人物卡',
              icon: Users,
              disabled: termTooLong,
              action: () => onAddCharacter(cleanTerm),
            },
          ],
        });
      } else {
        const items: MenuItemSpec[] = [
          {
            id: 'ctx-add-para-ann',
            label: '给本段添加批注',
            icon: MessageSquarePlus,
            shortcut: formatShortcut('addAnnotation', isMac).replace(/ \+ /g, '+'),
            action: onAddAnnotation,
          },
        ];
        if (menu.isChapter && !menu.hasAuthorNote) {
          items.push({
            id: 'ctx-insert-author-note',
            label: '插入「作者的话」',
            icon: FilePenLine,
            action: onInsertAuthorNote,
          });
        }
        items.push({
          id: 'ctx-insert-divider',
          label: '插入场景分割线',
          icon: Minus,
          action: onInsertDivider,
        });
        list.push({
          key: 'create-caret',
          label: '创作操作',
          items,
        });
      }
    }

    const editItems: MenuItemSpec[] = [];
    if (menu.hasSelection) {
      editItems.push(
        { id: 'ctx-cut', label: '剪切', icon: Scissors, shortcut: `${mod}X`, action: onCut },
        { id: 'ctx-copy', label: '复制', icon: Copy, shortcut: `${mod}C`, action: onCopy },
      );
    }
    editItems.push(
      { id: 'ctx-paste', label: '粘贴', icon: Clipboard, shortcut: `${mod}V`, action: onPaste },
      { id: 'ctx-select-all', label: '全选', icon: CheckSquare, shortcut: `${mod}A`, action: onSelectAll },
    );
    list.push({ key: 'edit', items: editItems });

    return list;
  }, [
    isMac,
    menu,
    mod,
    onAddAnnotation,
    onAddCharacter,
    onAddForeshadow,
    onAddToWorld,
    onCopy,
    onCut,
    onInsertAuthorNote,
    onInsertDivider,
    onPaste,
    onSelectAll,
    onToggleAnnotationResolved,
    onViewAnnotation,
    onViewEntity,
    onViewForeshadow,
  ]);

  const flatEnabled = useMemo(
    () => sections.flatMap((s) => s.items).filter((item) => !item.disabled),
    [sections],
  );

  useLayoutEffect(() => {
    if (!menu) return;
    setActiveIndex(-1);
    const el = menuRef.current;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const w = el?.offsetWidth || 236;
    const h = el?.offsetHeight || 280;
    const left = Math.max(8, Math.min(menu.x, vw - w - 8));
    const top = Math.max(8, Math.min(menu.y, vh - h - 8));
    setCoords({ left, top });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const handlePointerDown = (ev: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(ev.target as Node)) return;
      onClose();
    };
    const handleWheel = () => onClose();
    const handleBlur = () => onClose();
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
        return;
      }
      if (flatEnabled.length === 0) return;
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        setActiveIndex((prev) => (prev + 1) % flatEnabled.length);
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        setActiveIndex((prev) => (prev <= 0 ? flatEnabled.length - 1 : prev - 1));
      } else if (ev.key === 'Enter' && activeIndex >= 0) {
        ev.preventDefault();
        const item = flatEnabled[activeIndex];
        if (item) {
          onClose();
          item.action();
        }
      }
    };

    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('wheel', handleWheel, { capture: true, passive: true });
    window.addEventListener('blur', handleBlur);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('wheel', handleWheel, true);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [menu, flatEnabled, activeIndex, onClose]);

  if (!menu || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="编辑器操作菜单"
      data-editor-context-menu="true"
      style={{ left: coords.left, top: coords.top }}
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => {
        // 保持编辑器当前选区不被按钮抢夺焦点丢失
        e.preventDefault();
      }}
      className="fixed z-[70] min-w-[236px] overflow-hidden rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--card)] p-1.5 shadow-[var(--shadow)]"
    >
      {sections.map((section, sIdx) => (
        <div key={section.key}>
          {sIdx > 0 ? <div role="separator" className="my-1 h-px bg-[var(--line)]" /> : null}
          {section.label ? (
            <div className="px-2.5 pb-1 pt-1 text-[10.5px] font-medium tracking-[0.06em] text-[var(--muted)]">
              {section.label}
            </div>
          ) : null}
          {section.items.map((item) => {
            const Icon = item.icon;
            const enabledIdx = flatEnabled.findIndex((x) => x.id === item.id);
            const isHighlighted = enabledIdx >= 0 && enabledIdx === activeIndex;
            return (
              <button
                key={item.id}
                id={item.id}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onMouseEnter={() => {
                  if (enabledIdx >= 0) setActiveIndex(enabledIdx);
                }}
                onClick={() => {
                  if (item.disabled) return;
                  onClose();
                  item.action();
                }}
                className={cn(
                  'flex w-full items-center justify-between gap-4 rounded-[var(--r-sm)] px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
                  item.disabled
                    ? 'cursor-not-allowed opacity-45 text-[var(--muted)]'
                    : item.priority
                      ? 'font-medium text-[var(--p-action)] hover:bg-[var(--hover)]'
                      : 'text-[var(--ink)] hover:bg-[var(--hover)]',
                  isHighlighted && !item.disabled && 'bg-[var(--hover)]',
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Icon className="size-3.5 shrink-0 opacity-80" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.shortcut ? (
                  <span className="shrink-0 font-mono text-[10.5px] text-[var(--muted)]">
                    {item.shortcut}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ))}
    </div>,
    document.body,
  );
}
