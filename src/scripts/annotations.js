const blockSelector = '[data-block-id]';
const excludedSelector = [
  '[hidden]',
  '[aria-hidden="true"]',
  '[data-highlight-ignore]',
  'button',
  'input',
  'select',
  'textarea',
  'script',
  'style',
  'template',
].join(',');
const markSelector = 'mark[data-study-highlight]';
const colors = ['yellow', 'green', 'blue', 'pink'];
const contextSize = 32;
const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('bn', { granularity: 'grapheme' })
  : null;

function graphemeBoundaries(text) {
  const boundaries = [0];
  let previous = '';
  let position = 0;
  const units = segmenter
    ? Array.from(segmenter.segment(text), ({ segment }) => segment)
    : text;

  for (const unit of units) {
    const followsBengaliVirama = /\u09cd\u200d?$/u.test(text.slice(Math.max(0, position - 2), position));
    const joinsBengaliLetter = followsBengaliVirama && /^[\u0995-\u09b9\u09dc-\u09df]/u.test(unit);
    const joinsPrevious = !segmenter && (
      /^[\p{Mark}\u200d\u{1f3fb}-\u{1f3ff}]/u.test(unit) || previous === '\u200d'
    );

    if (position > 0 && !joinsBengaliLetter && !joinsPrevious) boundaries.push(position);
    previous = unit;
    position += unit.length;
  }

  if (text.length) boundaries.push(text.length);
  return boundaries;
}

function aliases(text = '') {
  return text.split(/[\s,]+/u).filter(Boolean);
}

function mapBlocks(article) {
  const blocks = [];
  const document = article.ownerDocument;
  const view = document.defaultView;
  const { NodeFilter } = view;

  for (const element of article.querySelectorAll(blockSelector)) {
    const section = element.closest('[data-section-id]');
    if (!section || !article.contains(section) || element.closest(excludedSelector)) continue;

    const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === 3) {
          return node.length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        }
        if (node.matches(`${excludedSelector},${blockSelector}`)) return NodeFilter.FILTER_REJECT;
        const style = view.getComputedStyle(node);
        return style.display === 'none' || style.visibility === 'hidden'
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_SKIP;
      },
    });

    const nodes = [];
    let text = '';
    while (walker.nextNode()) {
      const node = walker.currentNode;
      nodes.push({ node, start: text.length, end: text.length + node.length });
      text += node.data;
    }

    const boundaries = graphemeBoundaries(text);
    blocks.push({
      blockId: element.dataset.blockId,
      sectionId: section.dataset.sectionId,
      blockAliases: aliases(element.dataset.blockAliases),
      sectionAliases: aliases(section.dataset.sectionAliases),
      text,
      nodes,
      boundaries,
      boundarySet: new Set(boundaries),
    });
  }

  return blocks;
}

export function captureSelection(article, selection = article.ownerDocument.getSelection()) {
  if (!selection?.rangeCount || selection.isCollapsed) return null;

  const range = selection.getRangeAt(0);
  if (!article.contains(range.startContainer) || !article.contains(range.endContainer)) return null;

  const segments = [];
  for (const block of mapBlocks(article)) {
    let start = null;
    let end = null;

    for (const part of block.nodes) {
      if (!range.intersectsNode(part.node)) continue;
      const localStart = range.startContainer === part.node ? range.startOffset : 0;
      const localEnd = range.endContainer === part.node ? range.endOffset : part.node.length;
      if (localStart === localEnd) continue;

      start ??= part.start + localStart;
      end = part.start + localEnd;
    }

    if (start === null || end === null) continue;
    start = block.boundaries.findLast((boundary) => boundary <= start);
    end = block.boundaries.find((boundary) => boundary >= end);
    const exact = block.text.slice(start, end);
    if (!exact.trim()) continue;

    segments.push({
      sectionId: block.sectionId,
      blockId: block.blockId,
      start,
      end,
      exact,
      prefix: block.text.slice(Math.max(0, start - contextSize), start),
      suffix: block.text.slice(end, end + contextSize),
    });
  }

  return segments.length
    ? { segments, excerpt: segments.map(({ exact }) => exact.trim()).join('\n\n') }
    : null;
}

function matchingPrefix(left, right) {
  const length = Math.min(left.length, right.length);
  let count = 0;
  while (count < length && left[count] === right[count]) count += 1;
  return count;
}

function matchingSuffix(left, right) {
  const length = Math.min(left.length, right.length);
  let count = 0;
  while (count < length && left[left.length - count - 1] === right[right.length - count - 1]) {
    count += 1;
  }
  return count;
}

function resolveSegment(blocks, segment, sameRevision) {
  if (!segment.exact) return null;

  if (sameRevision) {
    const block = blocks.find(({ blockId }) => blockId === segment.blockId);
    if (block?.boundarySet.has(segment.start) && block.boundarySet.has(segment.end)
      && block.text.slice(segment.start, segment.end) === segment.exact) {
      return { block, start: segment.start, end: segment.end };
    }
  }

  const candidates = [];
  for (const block of blocks) {
    if (block.blockId !== segment.blockId && !block.blockAliases.includes(segment.blockId)
      && block.sectionId !== segment.sectionId && !block.sectionAliases.includes(segment.sectionId)) {
      continue;
    }

    let start = block.text.indexOf(segment.exact);
    while (start !== -1) {
      const end = start + segment.exact.length;
      if (block.boundarySet.has(start) && block.boundarySet.has(end)) {
        const before = block.text.slice(Math.max(0, start - contextSize), start);
        const after = block.text.slice(end, end + contextSize);
        const score = matchingSuffix(before, segment.prefix) + matchingPrefix(after, segment.suffix);
        candidates.push({ block, start, end, score });
      }
      start = block.text.indexOf(segment.exact, start + 1);
    }
  }

  candidates.sort((first, second) => second.score - first.score);
  const [best, next] = candidates;
  return best && best.score !== next?.score ? best : null;
}

function resolveIntervals(blocks, highlight, currentRevision) {
  const sameRevision = highlight.contentRevision === currentRevision;
  return highlight.segments
    .map((segment) => resolveSegment(blocks, segment, sameRevision))
    .filter(Boolean);
}

function rangeForInterval(document, { block, start, end }) {
  const first = block.nodes.find((part) => part.end > start);
  const last = block.nodes.find((part) => part.end >= end);
  const range = document.createRange();
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}

function makeResolution(document, intervals, segmentCount) {
  let status = 'missing';
  if (intervals.length) status = intervals.length === segmentCount ? 'matched' : 'partial';
  return { ranges: intervals.map((interval) => rangeForInterval(document, interval)), status };
}

export function resolveHighlight(article, highlight, currentRevision) {
  return makeResolution(
    article.ownerDocument,
    resolveIntervals(mapBlocks(article), highlight, currentRevision),
    highlight.segments.length,
  );
}

function clearFallbackMarks(article) {
  const parents = new Set();
  for (const mark of article.querySelectorAll(markSelector)) {
    parents.add(mark.parentNode);
    mark.replaceWith(...mark.childNodes);
  }
  for (const parent of parents) parent.normalize();
}

function visibleIntervals(intervals) {
  const breakpoints = [...new Set(intervals.flatMap(({ start, end }) => [start, end]))]
    .sort((first, second) => first - second);
  const result = [];

  for (let index = 1; index < breakpoints.length; index += 1) {
    const start = breakpoints[index - 1];
    const end = breakpoints[index];
    const winner = intervals.findLast((interval) => interval.start <= start && interval.end >= end);
    if (!winner) continue;

    const previous = result.at(-1);
    if (previous?.end === start && previous.color === winner.color) {
      previous.end = end;
    } else {
      result.push({ start, end, color: winner.color });
    }
  }

  return result;
}

function paintSlices(intervalsByBlock) {
  const slices = [];

  for (const [block, intervals] of intervalsByBlock) {
    for (const interval of visibleIntervals(intervals)) {
      for (const part of block.nodes) {
        const start = Math.max(part.start, interval.start);
        const end = Math.min(part.end, interval.end);
        if (start < end) {
          slices.push({ node: part.node, start: start - part.start, end: end - part.start, color: interval.color });
        }
      }
    }
  }

  return slices;
}

function paintCustomHighlights(document, registry, constructor, slices) {
  const rangesByColor = new Map(colors.map((color) => [color, []]));
  for (const { node, start, end, color } of slices) {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    rangesByColor.get(color).push(range);
  }

  for (const [color, ranges] of rangesByColor) {
    if (!ranges.length) continue;
    const highlight = new constructor();
    for (const range of ranges) highlight.add(range);
    registry.set(`ibn-${color}`, highlight);
  }
}

function paintFallback(document, slices) {
  for (const { node, start, end, color } of slices.reverse()) {
    // Split right to left so preceding slices retain their original offsets.
    if (end < node.length) node.splitText(end);
    const text = start ? node.splitText(start) : node;
    const mark = document.createElement('mark');
    mark.dataset.studyHighlight = '';
    mark.dataset.color = color;
    text.before(mark);
    mark.append(text);
  }
}

export function paintHighlights(article, highlights, currentRevision) {
  const document = article.ownerDocument;
  const { CSS, Highlight } = document.defaultView;
  const registry = CSS?.highlights;
  for (const color of colors) registry?.delete(`ibn-${color}`);
  clearFallbackMarks(article);

  let blocks = mapBlocks(article);
  const intervalsByBlock = new Map();
  const ordered = [...highlights].sort((first, second) => (
    first.createdAt.localeCompare(second.createdAt) || first.id.localeCompare(second.id)
  ));
  const resolutions = new Map();
  for (const highlight of ordered) {
    const intervals = resolveIntervals(blocks, highlight, currentRevision);
    resolutions.set(highlight.id, intervals);
    if (!colors.includes(highlight.color)) continue;
    for (const { block, start, end } of intervals) {
      if (!intervalsByBlock.has(block)) intervalsByBlock.set(block, []);
      intervalsByBlock.get(block).push({ start, end, color: highlight.color });
    }
  }

  const slices = paintSlices(intervalsByBlock);
  if (registry && typeof Highlight === 'function') {
    paintCustomHighlights(document, registry, Highlight, slices);
  } else if (slices.length) {
    paintFallback(document, slices);
    blocks = mapBlocks(article);
    for (const highlight of highlights) {
      resolutions.set(highlight.id, resolveIntervals(blocks, highlight, currentRevision));
    }
  }

  return new Map(highlights.map((highlight) => [
    highlight.id,
    makeResolution(document, resolutions.get(highlight.id), highlight.segments.length),
  ]));
}
