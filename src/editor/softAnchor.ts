import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';

import { serializeDocToPlainText } from '@/editor/serializer';
import type { TextAnchor } from '@/types/ipc';

/**
 * 通用正文软锚定引擎（V2-S2-FR-8.1）：
 *
 * 1. 所有锚点以「纯文本（`\n` 分隔）UTF-16 偏移 `[start, end)`」持久化存储，
 *    绝不向底层 `.txt` 写入任何标记，且天然跨编辑器实例/双栏通用；
 * 2. 编辑态随 ProseMirror `Transaction` 实时映射偏移；
 * 3. 章节载入或外部改写后依次执行「精确区间校对 → 前后文指纹模糊重吸附」；
 * 4. 当被锚定原文被整段删除时，置 `orphaned = true` 并保留原 `quote / prefix / suffix` 快照，
 *    绝不静默丢弃；若后续通过 Undo 或重编辑找回原文可自动重新吸附。
 */

const FINGERPRINT_RADIUS = 24;
const FUZZY_MATCH_THRESHOLD = 0.55;

const paragraphSpansCache = new WeakMap<ProseMirrorNode, ParagraphSpan[]>();

export interface ParagraphSpan {
  index: number;
  isDivider: boolean;
  /** 纯文本中的起止偏移 `[textStart, textEnd)`（不含末尾 `\n`）。 */
  textStart: number;
  textEnd: number;
  /** ProseMirror 文档中的节点起止偏移 `[pmPos, pmPos + nodeSize)`。 */
  pmPos: number;
  pmSize: number;
  text: string;
}

/** 提取文档中所有顶层块（段落 / 场景分割线）在纯文本与 ProseMirror 中的双重坐标表（按文档节点引用 `WeakMap` 缓存）。 */
export function buildParagraphSpans(doc: ProseMirrorNode): ParagraphSpan[] {
  const cached = paragraphSpansCache.get(doc);
  if (cached) return cached;

  const spans: ParagraphSpan[] = [];
  let textOffset = 0;
  let index = 0;

  doc.forEach((node, pmPos) => {
    const isDivider = node.type.name === 'sceneDivider';
    const text = isDivider ? '---' : node.textContent;
    const textStart = textOffset;
    const textEnd = textStart + text.length;
    spans.push({
      index,
      isDivider,
      textStart,
      textEnd,
      pmPos,
      pmSize: node.nodeSize,
      text,
    });
    textOffset = textEnd + 1;
    index += 1;
  });

  paragraphSpansCache.set(doc, spans);
  return spans;
}

/** 把纯文本 UTF-16 偏移转换为 ProseMirror 位置。 */
export function plainOffsetToPmPos(spans: ParagraphSpan[], plainOffset: number): number | null {
  if (spans.length === 0) return null;
  const clamped = Math.max(0, plainOffset);

  for (const span of spans) {
    if (clamped <= span.textEnd || span === spans[spans.length - 1]) {
      if (span.isDivider) {
        return clamped <= span.textStart ? span.pmPos : span.pmPos + span.pmSize;
      }
      const local = Math.max(0, Math.min(span.text.length, clamped - span.textStart));
      return span.pmPos + 1 + local;
    }
  }
  return null;
}

/** 把 ProseMirror 位置转换为纯文本 UTF-16 偏移。 */
export function pmPosToPlainOffset(spans: ParagraphSpan[], pmPos: number): number {
  if (spans.length === 0) return 0;

  for (let i = 0; i < spans.length; i++) {
    const span = spans[i]!;
    const nodeEnd = span.pmPos + span.pmSize;
    if (pmPos < nodeEnd || i === spans.length - 1) {
      if (span.isDivider) {
        return pmPos <= span.pmPos ? span.textStart : span.textEnd;
      }
      const contentStart = span.pmPos + 1;
      const contentEnd = nodeEnd - 1;
      if (pmPos <= contentStart) return span.textStart;
      if (pmPos >= contentEnd) return span.textEnd;
      return span.textStart + (pmPos - contentStart);
    }
  }
  return 0;
}

/** 从纯文本位置区间构建标准 `TextAnchor`（自动采样前后 24 字上下文指纹）。 */
export function createAnchorFromPlainRange(
  docId: string,
  plainText: string,
  kind: 'range' | 'paragraph',
  start: number,
  end: number,
): TextAnchor {
  const safeStart = Math.max(0, Math.min(plainText.length, start));
  const safeEnd = Math.max(safeStart, Math.min(plainText.length, end));
  const quote = plainText.slice(safeStart, safeEnd);
  const prefix = plainText.slice(Math.max(0, safeStart - FINGERPRINT_RADIUS), safeStart);
  const suffix = plainText.slice(safeEnd, Math.min(plainText.length, safeEnd + FINGERPRINT_RADIUS));
  return {
    docId,
    kind,
    quote,
    prefix,
    suffix,
    start: safeStart,
    end: safeEnd,
    orphaned: false,
  };
}

/** 从 ProseMirror 文档选区（或所在段落）生成 `TextAnchor`。 */
export function createAnchorFromEditorSelection(
  docId: string,
  doc: ProseMirrorNode,
  from: number,
  to: number,
  kind: 'range' | 'paragraph',
): TextAnchor {
  const spans = buildParagraphSpans(doc);
  const plainText = serializeDocToPlainText(doc);

  if (kind === 'paragraph') {
    const targetSpan =
      spans.find((s) => !s.isDivider && from >= s.pmPos && from <= s.pmPos + s.pmSize) ??
      spans.find((s) => !s.isDivider);
    if (!targetSpan) {
      return createAnchorFromPlainRange(docId, plainText, 'paragraph', 0, 0);
    }
    return createAnchorFromPlainRange(
      docId,
      plainText,
      'paragraph',
      targetSpan.textStart,
      targetSpan.textEnd,
    );
  }

  const start = pmPosToPlainOffset(spans, Math.min(from, to));
  const end = pmPosToPlainOffset(spans, Math.max(from, to));
  return createAnchorFromPlainRange(docId, plainText, 'range', start, end);
}

/** 把 `TextAnchor` 解析为 ProseMirror 文档内可视坐标（段落跳转或装饰用）。 */
export function resolveAnchorInDoc(
  doc: ProseMirrorNode,
  anchor: TextAnchor,
): { pmFrom: number; pmTo: number; paragraphPos: number; paragraphSize: number; paragraphIndex: number } | null {
  if (anchor.orphaned) return null;
  const spans = buildParagraphSpans(doc);
  if (spans.length === 0) return null;

  if (anchor.kind === 'paragraph') {
    const mid = Math.floor((anchor.start + anchor.end) / 2);
    const span =
      spans.find((s) => !s.isDivider && mid >= s.textStart && mid <= s.textEnd) ??
      spans.find((s) => !s.isDivider && anchor.start <= s.textEnd && anchor.end >= s.textStart);
    if (!span || span.isDivider) return null;
    return {
      pmFrom: span.pmPos + 1,
      pmTo: span.pmPos + 1 + span.text.length,
      paragraphPos: span.pmPos,
      paragraphSize: span.pmSize,
      paragraphIndex: span.index,
    };
  }

  if (anchor.end <= anchor.start) return null;
  const pmFrom = plainOffsetToPmPos(spans, anchor.start);
  const pmTo = plainOffsetToPmPos(spans, anchor.end);
  if (pmFrom === null || pmTo === null || pmTo <= pmFrom) return null;

  const span =
    spans.find((s) => !s.isDivider && anchor.start >= s.textStart && anchor.start <= s.textEnd) ??
    spans.find((s) => !s.isDivider);
  return {
    pmFrom,
    pmTo,
    paragraphPos: span?.pmPos ?? 0,
    paragraphSize: span?.pmSize ?? 0,
    paragraphIndex: span?.index ?? 0,
  };
}

/**
 * 根据 `plainText` 与 `TextAnchor` 计算用于 `jumpToParagraphMatch` 的 `(paragraphIndex, utf16Offset, utf16Len)`。
 */
export function anchorToJumpMatch(
  plainText: string,
  anchor: TextAnchor,
): { paragraphIndex: number; utf16Offset: number; utf16Len: number } | null {
  if (anchor.orphaned) return null;
  const lines = plainText.split('\n');
  let cursor = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const lineStart = cursor;
    const lineEnd = lineStart + line.length;
    if (anchor.start >= lineStart && anchor.start <= lineEnd) {
      const localStart = Math.max(0, anchor.start - lineStart);
      const localEnd = Math.min(line.length, Math.max(localStart, anchor.end - lineStart));
      return {
        paragraphIndex: i,
        utf16Offset: localStart,
        utf16Len: Math.max(0, localEnd - localStart),
      };
    }
    cursor = lineEnd + 1;
  }
  return null;
}

/** 字符串 bigram 集合（用于轻量模糊重吸附，无第三方依赖）。 */
function bigrams(str: string): Map<string, number> {
  const map = new Map<string, number>();
  if (str.length <= 1) {
    if (str.length === 1) map.set(str, 1);
    return map;
  }
  for (let i = 0; i < str.length - 1; i++) {
    const bg = str.slice(i, i + 2);
    map.set(bg, (map.get(bg) ?? 0) + 1);
  }
  return map;
}

function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) {
    return a === b ? 1 : 0;
  }
  const mapA = bigrams(a);
  const mapB = bigrams(b);
  let overlap = 0;
  let totalA = 0;
  let totalB = 0;
  for (const v of mapA.values()) totalA += v;
  for (const v of mapB.values()) totalB += v;
  for (const [k, countA] of mapA.entries()) {
    const countB = mapB.get(k) ?? 0;
    overlap += Math.min(countA, countB);
  }
  return totalA + totalB === 0 ? 0 : (2 * overlap) / (totalA + totalB);
}

function commonSuffixLength(a: string, b: string): number {
  let len = 0;
  const max = Math.min(a.length, b.length);
  while (len < max && a[a.length - 1 - len] === b[b.length - 1 - len]) {
    len += 1;
  }
  return len;
}

function commonPrefixLength(a: string, b: string): number {
  let len = 0;
  const max = Math.min(a.length, b.length);
  while (len < max && a[len] === b[len]) {
    len += 1;
  }
  return len;
}

function contextScore(plainText: string, start: number, end: number, anchor: TextAnchor): number {
  const actualPrefix = plainText.slice(Math.max(0, start - FINGERPRINT_RADIUS), start);
  const actualSuffix = plainText.slice(end, Math.min(plainText.length, end + FINGERPRINT_RADIUS));
  const preScore = anchor.prefix
    ? commonSuffixLength(actualPrefix, anchor.prefix) / Math.max(1, anchor.prefix.length)
    : 0.25;
  const sufScore = anchor.suffix
    ? commonPrefixLength(actualSuffix, anchor.suffix) / Math.max(1, anchor.suffix.length)
    : 0.25;
  const distPenalty = Math.min(0.2, Math.abs(start - anchor.start) / 5000);
  return preScore * 0.5 + sufScore * 0.5 - distPenalty;
}

function findFuzzyRangeInParagraph(
  line: string,
  quote: string,
): { localStart: number; localEnd: number; score: number } | null {
  if (!quote || !line) return null;
  const exact = line.indexOf(quote);
  if (exact !== -1) {
    return { localStart: exact, localEnd: exact + quote.length, score: 1 };
  }
  // 短文本且精确子串缺失：用首尾锚点片段或整段滑动窗口计算 Dice 相似度
  if (quote.length <= 2) return null;
  const head = quote.slice(0, Math.min(4, Math.floor(quote.length / 2)));
  const tail = quote.slice(-Math.min(4, Math.floor(quote.length / 2)));
  const hIdx = line.indexOf(head);
  const tIdx = tail ? line.indexOf(tail, Math.max(0, hIdx)) : -1;
  if (hIdx !== -1 && tIdx !== -1 && tIdx >= hIdx) {
    const candidateEnd = tIdx + tail.length;
    const candidate = line.slice(hIdx, candidateEnd);
    const sim = diceSimilarity(candidate, quote);
    if (sim >= FUZZY_MATCH_THRESHOLD) {
      return { localStart: hIdx, localEnd: candidateEnd, score: sim };
    }
  }

  // 滑窗近似匹配：长度以 quote.length 为中心采样
  const winLen = Math.min(line.length, quote.length);
  const step = Math.max(1, Math.floor(winLen / 4));
  let best: { localStart: number; localEnd: number; score: number } | null = null;
  for (let i = 0; i <= line.length - winLen; i += step) {
    const sub = line.slice(i, i + winLen);
    const score = diceSimilarity(sub, quote);
    if (score >= FUZZY_MATCH_THRESHOLD && (!best || score > best.score)) {
      best = { localStart: i, localEnd: i + winLen, score };
    }
  }
  if (line.length - winLen > 0) {
    const tailStart = line.length - winLen;
    const score = diceSimilarity(line.slice(tailStart), quote);
    if (score >= FUZZY_MATCH_THRESHOLD && (!best || score > best.score)) {
      best = { localStart: tailStart, localEnd: line.length, score };
    }
  }
  return best;
}

/**
 * 章节载入或外部修改 `.txt` 后的三步重吸附校验：
 * 1. 精确区间匹配；
 * 2. 全局精确摘录 + 前后文指纹评分重定位；
 * 3. 段落级模糊匹配；
 * 4. 无法匹配则置 `orphaned = true` 并保留原始 `quote / prefix / suffix` 快照。
 */
export function reconcileTextAnchor(plainText: string, anchor: TextAnchor): TextAnchor {
  // 0. 空章节兜底
  if (!plainText) {
    if (anchor.quote === '' && anchor.kind === 'paragraph') {
      return { ...anchor, start: 0, end: 0, orphaned: false };
    }
    return { ...anchor, orphaned: true };
  }

  // 1. 精确区间验证（仅非游离且范围合法时）
  if (!anchor.orphaned && anchor.start >= 0 && anchor.end <= plainText.length) {
    if (anchor.kind === 'range' && anchor.end > anchor.start) {
      if (plainText.slice(anchor.start, anchor.end) === anchor.quote) {
        return createAnchorFromPlainRange(
          anchor.docId,
          plainText,
          'range',
          anchor.start,
          anchor.end,
        );
      }
    } else if (anchor.kind === 'paragraph') {
      const currentSlice = plainText.slice(anchor.start, anchor.end);
      const startsAtLineBoundary = anchor.start === 0 || plainText[anchor.start - 1] === '\n';
      const endsAtLineBoundary =
        anchor.end === plainText.length || plainText[anchor.end] === '\n';
      if (
        startsAtLineBoundary &&
        endsAtLineBoundary &&
        currentSlice.length > 0 &&
        (currentSlice === anchor.quote || diceSimilarity(currentSlice, anchor.quote) >= 0.72)
      ) {
        return createAnchorFromPlainRange(
          anchor.docId,
          plainText,
          'paragraph',
          anchor.start,
          anchor.end,
        );
      }
    }
  }

  // 2. 段落级遍历：按精确摘录 + 上下文指纹寻找最佳候选
  if (anchor.quote) {
    // 2a. 全文精确子串搜索（支持跨多段或单段）
    const exactHits: number[] = [];
    let searchFrom = 0;
    while (searchFrom <= plainText.length - anchor.quote.length) {
      const idx = plainText.indexOf(anchor.quote, searchFrom);
      if (idx === -1) break;
      exactHits.push(idx);
      searchFrom = idx + 1;
    }

    if (exactHits.length > 0) {
      let bestIdx = exactHits[0]!;
      let bestScore = -Infinity;
      for (const hitIdx of exactHits) {
        if (anchor.kind === 'paragraph') {
          const atStart = hitIdx === 0 || plainText[hitIdx - 1] === '\n';
          const atEnd =
            hitIdx + anchor.quote.length === plainText.length ||
            plainText[hitIdx + anchor.quote.length] === '\n';
          if (!atStart || !atEnd) continue;
        }
        const score = contextScore(plainText, hitIdx, hitIdx + anchor.quote.length, anchor);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = hitIdx;
        }
      }
      if (bestScore > -Infinity) {
        return createAnchorFromPlainRange(
          anchor.docId,
          plainText,
          anchor.kind,
          bestIdx,
          bestIdx + anchor.quote.length,
        );
      }
    }

    // 2b. 模糊匹配（局部改字、段落微调）
    const lines = plainText.split('\n');
    let lineOffset = 0;
    let bestFuzzy: { start: number; end: number; score: number } | null = null;
    for (const line of lines) {
      const lineStart = lineOffset;
      const lineEnd = lineStart + line.length;
      lineOffset = lineEnd + 1;
      if (line === '---' || !line) continue;

      if (anchor.kind === 'paragraph') {
        const sim = diceSimilarity(line, anchor.quote);
        const ctx = contextScore(plainText, lineStart, lineEnd, anchor);
        const total = sim * 0.8 + Math.max(0, ctx) * 0.2;
        if (sim >= FUZZY_MATCH_THRESHOLD && (!bestFuzzy || total > bestFuzzy.score)) {
          bestFuzzy = { start: lineStart, end: lineEnd, score: total };
        }
      } else {
        const hit = findFuzzyRangeInParagraph(line, anchor.quote);
        if (hit) {
          const absStart = lineStart + hit.localStart;
          const absEnd = lineStart + hit.localEnd;
          const ctx = contextScore(plainText, absStart, absEnd, anchor);
          const total = hit.score * 0.8 + Math.max(0, ctx) * 0.2;
          if (!bestFuzzy || total > bestFuzzy.score) {
            bestFuzzy = { start: absStart, end: absEnd, score: total };
          }
        }
      }
    }

    if (bestFuzzy) {
      return createAnchorFromPlainRange(
        anchor.docId,
        plainText,
        anchor.kind,
        bestFuzzy.start,
        bestFuzzy.end,
      );
    }
  }

  // 3. 游离态兜底：保留原始 quote / prefix / suffix，绝不静默丢弃
  return {
    ...anchor,
    orphaned: true,
  };
}

/**
 * 编辑态实时跟随：把编辑器的一次 ProseMirror `Transaction` 映射至给定 `TextAnchor`。
 *
 * - 前文增删：区间顺滑平移，`quote` 不变；
 * - 锚定片段内部微调：同步更新 `quote` 与指纹；
 * - 锚定选区或所在段落被整段删除：置 `orphaned = true` 并保留删除前的 `quote` 快照；
 * - 若原本为游离态且这次编辑（例如 Ctrl+Z 撤销删除）使原文重新出现，自动重吸附恢复。
 */
export function mapAnchorThroughTransaction(
  anchor: TextAnchor,
  tr: Transaction,
  oldDoc: ProseMirrorNode,
  newDoc: ProseMirrorNode,
  newPlainText?: string,
): TextAnchor {
  if (!tr.docChanged) return anchor;
  const plainAfter = newPlainText ?? serializeDocToPlainText(newDoc);

  // 如果当前已游离，尝试看这次变更（如撤销删除）是否让原文本重新恢复
  if (anchor.orphaned) {
    const recovered = reconcileTextAnchor(plainAfter, anchor);
    return recovered.orphaned ? anchor : recovered;
  }

  const oldSpans = buildParagraphSpans(oldDoc);
  const newSpans = buildParagraphSpans(newDoc);

  if (anchor.kind === 'paragraph') {
    const oldResolved = resolveAnchorInDoc(oldDoc, anchor);
    if (!oldResolved) {
      return reconcileTextAnchor(plainAfter, anchor);
    }
    const mappedStart = tr.mapping.mapResult(oldResolved.pmFrom, 1);
    const mappedEnd = tr.mapping.mapResult(oldResolved.pmTo, -1);

    // 整段节点被完全删除（起止都在被删空区间且跨越段落边界）
    const targetSpan = newSpans.find(
      (s) =>
        !s.isDivider &&
        mappedStart.pos >= s.pmPos &&
        mappedStart.pos <= s.pmPos + s.pmSize &&
        mappedEnd.pos >= s.pmPos &&
        mappedEnd.pos <= s.pmPos + s.pmSize,
    );

    if (!targetSpan || (mappedStart.deleted && mappedEnd.deleted && mappedStart.pos >= mappedEnd.pos && !targetSpan.text)) {
      return { ...anchor, orphaned: true };
    }
    if (mappedStart.deleted && mappedEnd.deleted && targetSpan.text !== anchor.quote) {
      // 检查是不是整段被删后光标落到了相邻下一段：用模糊匹配核对
      if (diceSimilarity(targetSpan.text, anchor.quote) < 0.35) {
        return { ...anchor, orphaned: true };
      }
    }

    return createAnchorFromPlainRange(
      anchor.docId,
      plainAfter,
      'paragraph',
      targetSpan.textStart,
      targetSpan.textEnd,
    );
  }

  // kind === 'range'
  const oldPmFrom = plainOffsetToPmPos(oldSpans, anchor.start);
  const oldPmTo = plainOffsetToPmPos(oldSpans, anchor.end);
  if (oldPmFrom === null || oldPmTo === null || oldPmTo <= oldPmFrom) {
    return reconcileTextAnchor(plainAfter, anchor);
  }

  const resFrom = tr.mapping.mapResult(oldPmFrom, 1);
  const resTo = tr.mapping.mapResult(oldPmTo, -1);

  // 整个锚定区间被删空（包括整段删空或划选整句按 Backspace）
  if (resFrom.pos >= resTo.pos) {
    return { ...anchor, orphaned: true };
  }

  const newStart = pmPosToPlainOffset(newSpans, resFrom.pos);
  const newEnd = pmPosToPlainOffset(newSpans, resTo.pos);
  if (newEnd <= newStart) {
    return { ...anchor, orphaned: true };
  }

  const newSlice = plainAfter.slice(newStart, newEnd);
  if (!newSlice.trim()) {
    return { ...anchor, orphaned: true };
  }

  // 若选区两端发生了跨段合并/覆盖，且新文本与原 quote 完全不相关时，也交给重吸附确认
  if (newSlice.includes('\n') && !anchor.quote.includes('\n')) {
    const recovered = reconcileTextAnchor(plainAfter, anchor);
    return recovered;
  }

  return createAnchorFromPlainRange(anchor.docId, plainAfter, 'range', newStart, newEnd);
}

/** 判断两个 `TextAnchor` 是否语义完全一致（避免无意义触发 store 更新与落盘）。 */
export function anchorsEqual(a: TextAnchor, b: TextAnchor): boolean {
  return (
    a.docId === b.docId &&
    a.kind === b.kind &&
    a.quote === b.quote &&
    a.prefix === b.prefix &&
    a.suffix === b.suffix &&
    a.start === b.start &&
    a.end === b.end &&
    a.orphaned === b.orphaned
  );
}
