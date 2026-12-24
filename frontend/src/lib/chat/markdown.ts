import type { Nodes, Root } from 'mdast';
import type {} from 'remark-parse';
import remarkMath from 'remark-math';
import type { Processor } from 'unified';

const digit = (code: number | null) => code !== null && code >= 48 && code <= 57;

function enableMath(processor: Processor) {
  remarkMath.call(processor);
  const extensions = processor.data().micromarkExtensions!;
  const math = extensions[extensions.length - 1];
  // The text tokenizer pairs both $ and $$, including multi-line TeX.
  // The flow tokenizer consumes everything to EOF on an unfinished display.
  delete math.flow;
  const dollars = math.text!['$'.charCodeAt(0)]!;
  if (Array.isArray(dollars)) throw new Error('Expected one math tokenizer');
  const tokenize = dollars.tokenize;
  dollars.tokenize = function (effects, ok, reject) {
    const start = this.now();
    const before = this.previous;
    // Reject before committing the tokens. Markdown can then see emphasis
    // between prices, or the start of the next formula in "$5 and $x$".
    return tokenize.call(
      this,
      effects,
      (after) => {
        const source = this.sliceSerialize({ start, end: this.now() });
        if (source.startsWith('$$')) return ok(after);
        return digit(before) || digit(after) || /^\$\s|[\s\\]\$$|[\n\r]/.test(source) ? reject(after) : ok(after);
      },
      reject,
    );
  };
}

export function chatMarkdown(this: Processor, { math }: { math: boolean }) {
  if (math) enableMath(this);
  return (root: Root, file: { value: unknown }) => {
    const text = String(file.value);
    const source = (node: Nodes) => text.slice(node.position!.start.offset!, node.position!.end.offset!);
    function visit(node: Nodes) {
      // Keep paragraphs around blocks in tight items and around each task's own label.
      if (node.type === 'list' && node.children.some((item) => item.checked != null || item.children.length > 1))
        node.spread = true;
      if (node.type === 'inlineMath') {
        const raw = source(node);
        node.data = {
          hName: 'span',
          hProperties: { 'data-tex': node.value, 'data-display': raw.startsWith('$$') ? 'block' : 'inline' },
          hChildren: [{ type: 'text', value: raw }],
        };
      }
      if (!('children' in node)) return;
      node.children.forEach((child, index) => {
        // GFM's IDs and back links belong to a whole document, not one message.
        if (child.type === 'footnoteReference') node.children[index] = { type: 'text', value: source(child) };
        else if (child.type === 'footnoteDefinition')
          node.children[index] = { type: 'paragraph', children: [{ type: 'text', value: source(child) }] };
        else visit(child);
      });
    }
    visit(root);
  };
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|');

/** Stabilize only the unfinished end. The final message always uses the original source. */
export function streamingMarkdown(text: string) {
  const lines = text.split('\n');
  const last = lines.length - 1;
  const line = lines[last];
  const prefix = text.slice(0, text.length - line.length);

  let fence = '';
  for (const match of text.matchAll(/^[ \t]*(`{3,}|~{3,})(.*)$/gm)) {
    if (!fence) fence = match[1];
    else if (match[1].startsWith(fence) && !match[2].trim()) fence = '';
  }
  if (/^\s*`{1,2}\s*$/.test(line)) return prefix;
  if (fence || /^\s*(`{3,}|~{3,})/.test(line)) return text;
  const previous = lines[last - 1] ?? '';
  const header = (row: string) => /(?:^|\s)\|(?!\|)/.test(row) && !row.includes('`');
  if (header(previous) && !lines[last - 2]?.includes('|') && /^[ |:\t-]*$/.test(line)) {
    const columns = cells(line);
    if (columns.length !== cells(previous).length || !columns.every((cell) => /^:?-+:?$/.test(cell.trim())))
      return prefix.slice(0, -previous.length - 1);
  } else if (header(line) && !previous.includes('|')) return prefix;

  // A bare dash would turn the previous paragraph into a setext heading.
  if (/^\s*(?:-+|=+|[+*]|\d+[.)])\s*$/.test(line)) return prefix;

  // Suppress a partial destination, including the GFM autolink it could become.
  const tail = line.replace(/!?\[[^\[\]`]*(?:\](?:\([^)]*)?)?$/, '');
  const open: string[] = [];
  let code = '';
  for (const match of tail.matchAll(/\\.|`+|\*{1,3}|_{1,3}|~~/g)) {
    const marker = match[0];
    if (marker.startsWith('\\')) continue;
    if (marker[0] === '`') {
      if (!code) code = marker;
      else if (marker === code) code = '';
      continue;
    }
    if (code) continue;
    const before = tail[match.index - 1] ?? '';
    const after = tail[match.index + marker.length] ?? '';
    const top = open[open.length - 1];
    if (top === marker && /\S/.test(before)) open.pop();
    else if (!after) {
      if (top?.startsWith(marker)) return prefix + tail + top.slice(marker.length);
      return prefix + tail.slice(0, match.index);
    } else if (/\S/.test(after) && !(marker[0] === '_' && /\w/.test(before))) open.push(marker);
  }
  if (!code && !open.length) return prefix + tail;
  return prefix + tail.trimEnd() + code + open.reverse().join('');
}
