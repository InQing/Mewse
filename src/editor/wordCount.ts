import type { Node as ProseMirrorNode } from '@tiptap/pm/model';

/**
 * 精准字数统计与段落级 O(1) 增量计算引擎。
 *
 * 口径与 Rust 端 `mewse_core::stats` 100% 一致：
 * - 有效字数（effective）：汉字 + 中英文标点 + 英文字母/数字等所有非空白可见字符；
 *   严格剔除全部空白字符（含 `\u3000`、` `、`\t`、换行符）及独占一行的场景分割线 `---`。
 * - 纯汉字数（cjk）：仅统计 CJK 统一汉字与扩展区字符。
 */

export interface WordStats {
  effective: number;
  cjk: number;
}

/** 判断 Unicode 码点是否为纯汉字（CJK 统一汉字及扩展区）。 */
export function isCjkHanCode(code: number): boolean {
  return (
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x20000 && code <= 0x2fa1f)
  );
}

/** 统计单段纯文本字数；独占行 `---` 计为 0。 */
export function countParagraphWords(line: string): WordStats {
  if (line === '---') {
    return { effective: 0, cjk: 0 };
  }
  let effective = 0;
  let cjk = 0;
  for (const ch of line) {
    if (/\s/u.test(ch)) continue;
    effective += 1;
    const code = ch.codePointAt(0);
    if (code !== undefined && isCjkHanCode(code)) {
      cjk += 1;
    }
  }
  return { effective, cjk };
}

/** 统计整篇纯文本字数（与 Rust `count_text_words` 100% 等价）。 */
export function countTextWords(text: string): WordStats {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let effective = 0;
  let cjk = 0;
  for (const line of normalized.split('\n')) {
    const row = countParagraphWords(line);
    effective += row.effective;
    cjk += row.cjk;
  }
  return { effective, cjk };
}

/** 快捷返回有效字数。 */
export function countWords(text: string): number {
  return countTextWords(text).effective;
}

/**
 * 段落级 O(1) 增量字数计算器：
 * 利用 ProseMirror 不可变段落节点的结构共享特性，以 `WeakMap<ProseMirrorNode, WordStats>`
 * 缓存未修改段落的计算结果；在 1.5 万字长章中按键输入时，仅对受影响的 1 个段落重算字符，
 * 其余段落直接 O(1) 读取缓存并累加整数。
 */
export class IncrementalWordCounter {
  private readonly cache = new WeakMap<ProseMirrorNode, WordStats>();

  countDoc(doc: ProseMirrorNode): WordStats {
    let effective = 0;
    let cjk = 0;
    doc.forEach((node) => {
      if (node.type.name === 'sceneDivider') {
        return;
      }
      let stats = this.cache.get(node);
      if (!stats) {
        stats = countParagraphWords(node.textContent);
        this.cache.set(node, stats);
      }
      effective += stats.effective;
      cjk += stats.cjk;
    });
    return { effective, cjk };
  }
}
