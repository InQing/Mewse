import { CloudDownload, FolderOpen, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { FieldLabel, Input } from '@/components/ui/input';
import {
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from '@/components/ui/modal';
import { inspectCloudWorkspace, pickDirectory } from '@/services/ipc';
import { useAppStore } from '@/stores';
import type { CloudWorkspaceInspect } from '@/types/ipc';
import { describeError } from '@/types/ipc';

/**
 * 从云端备份目录导入整座书库到本地（需求 FR-1.1、功能设计 §2.4 场景 C）。
 *
 * - 选定源云备份目录后自动只读预检其中的规范作品、快照、回收站与码字记录；
 * - 选定本地存放目录后一键全量拉取至本地，建立 `sync_baseline.json` 并自动关联该云目录。
 */
export function ImportCloudWorkspaceModal({ onClose }: { onClose: () => void }) {
  const importFromCloud = useAppStore((state) => state.importFromCloud);
  const busy = useAppStore((state) => state.busy);

  const [cloudPath, setCloudPath] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [inspect, setInspect] = useState<CloudWorkspaceInspect | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = cloudPath.trim();
    if (!trimmed) {
      setInspect(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setInspecting(true);
      inspectCloudWorkspace(trimmed)
        .then((res) => {
          if (!cancelled) {
            setInspect(res);
            setError(null);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setInspect(null);
            setError(describeError(err));
          }
        })
        .finally(() => {
          if (!cancelled) setInspecting(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cloudPath]);

  const pickCloud = async () => {
    const selected = await pickDirectory({ title: '选择源云端备份目录' });
    if (selected) {
      setCloudPath(selected);
      setError(null);
    }
  };

  const pickLocal = async () => {
    const selected = await pickDirectory({ title: '选择本机书库存放目录' });
    if (selected) {
      setLocalPath(selected);
      setError(null);
    }
  };

  const submit = async () => {
    const src = cloudPath.trim();
    const dst = localPath.trim();
    if (!src || !dst) return;
    setError(null);
    try {
      await importFromCloud(src, dst);
      onClose();
    } catch (err) {
      setError(describeError(err));
    }
  };

  const canSubmit = Boolean(
    cloudPath.trim() && localPath.trim() && inspect?.valid && !inspecting && !busy,
  );

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="md">
        <ModalHeader>
          <ModalTitle>从云端备份目录导入书库</ModalTitle>
          <ModalDescription>
            选定云盘同步目录与本机存放路径后，将只读拉取全部作品与结构到本地，并自动建立双向同步基线。
          </ModalDescription>
        </ModalHeader>

        <div className="space-y-4">
          <div>
            <FieldLabel htmlFor="cloud-import-src">源云备份目录（只读复制）</FieldLabel>
            <div className="flex gap-2">
              <Input
                id="cloud-import-src"
                value={cloudPath}
                autoFocus
                autoComplete="off"
                placeholder="例如：C:\Users\...\WPS云盘\MewseSync"
                onChange={(event) => {
                  setCloudPath(event.target.value);
                  setError(null);
                }}
              />
              <Button variant="secondary" onClick={() => void pickCloud()} disabled={busy}>
                <FolderOpen className="size-4" aria-hidden />
                浏览
              </Button>
            </div>
          </div>

          {inspecting ? (
            <div className="flex items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--sidebar)] px-3 py-3 text-[12px] text-[var(--muted)]">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              正在只读检查云端目录结构…
            </div>
          ) : inspect ? (
            <div className="rounded-lg border border-[var(--line)] bg-[var(--sidebar)] px-3.5 py-3 text-[12px] leading-relaxed">
              <strong
                className={
                  inspect.valid ? 'block text-[var(--p-action)]' : 'block text-[var(--danger)]'
                }
              >
                {inspect.valid ? '云端目录检查结果：结构合规' : '云端目录检查未通过'}
              </strong>
              <p className="mb-0 mt-1 text-[var(--muted)]">{inspect.message}</p>
            </div>
          ) : null}

          <div>
            <FieldLabel htmlFor="cloud-import-dest">本机书库存放目录</FieldLabel>
            <div className="flex gap-2">
              <Input
                id="cloud-import-dest"
                value={localPath}
                autoComplete="off"
                placeholder="建议选择空白本地文件夹"
                onChange={(event) => {
                  setLocalPath(event.target.value);
                  setError(null);
                }}
              />
              <Button variant="secondary" onClick={() => void pickLocal()} disabled={busy}>
                <FolderOpen className="size-4" aria-hidden />
                浏览
              </Button>
            </div>
          </div>

          {error ? (
            <p role="alert" className="m-0 text-[12.5px] text-[var(--danger)]">
              {error}
            </p>
          ) : null}
        </div>

        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!canSubmit}>
            {busy ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : (
              <CloudDownload className="size-4" aria-hidden />
            )}
            {busy ? '正在拉取…' : '拉取到本地并进入书架'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
