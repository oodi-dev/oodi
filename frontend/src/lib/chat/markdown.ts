import type { Nodes, Root } from 'mdast';
import type {} from 'remark-parse';
import remarkMath from 'remark-math';
import type { Processor } from 'unified';

const digit = (code: number | null) => code !== null && code >= 48 && code <= 57;

// Only a paired, standalone $$ fence takes precedence over Markdown blocks.
// Otherwise remark-math can consume the rest of a reply, even after a blank line.
function pairedDisplay(lines: string[], line: number, column: number) {
  const opener = lines[line - 1];
  if (opener.slice(column - 1).trimEnd() !== '$$') return false;
  // The continuation of a list item has spaces in place of its marker.
  const prefix = opener.slice(0, column - 1).replace(/(?:[-+*]|\d+[.)])(?=\s)/g, (m) => ' '.repeat(m.length));
  for (let i = line; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (!lines[i].startsWith(prefix)) return false;
    const next = lines[i].slice(prefix.length);
    if (/^ {0,3}\$\$[ \t]*$/.test(next)) return true;
    if (/^\s*(?:>|```|~~~)/.test(next) || next.includes('$$')) return false;
  }
  return false;
}

function enableMath(processor: Processor, source: string) {
  remarkMath.call(processor);
  const extensions = processor.data().micromarkExtensions!;
  const math = extensions[extensions.length - 1];
  const dollar = '$'.charCodeAt(0);
  const block = math.flow![dollar]!;
  const dollars = math.text![dollar]!;
  if (Array.isArray(dollars) || Array.isArray(block)) throw new Error('Expected one math tokenizer per context');
  const lines = source.split(/\r\n?|\n/);
  // remark-math shares its block construct between processors.
  math.flow![dollar] = {
    ...block,
    tokenize(effects, ok, reject) {
      const { line, column } = this.now();
      return pairedDisplay(lines, line, column) ? block.tokenize.call(this, effects, ok, reject) : reject;
    },
  };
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

export function chatMarkdown(this: Processor, { math, source: text }: { math: boolean; source: string }) {
  if (math) enableMath(this, text);
  return (root: Root) => {
    const source = (node: Nodes) => text.slice(node.position!.start.offset!, node.position!.end.offset!);
    function visit(node: Nodes) {
      // Keep paragraphs around blocks in tight items and around each task's own label.
      if (node.type === 'list' && node.children.some((item) => item.checked != null || item.children.length > 1))
        node.spread = true;
      if (node.type === 'inlineMath' || node.type === 'math') {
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
  // A header without a leading pipe has already shown its first cell.
  const firstCell = (row: string) => row.slice(0, row.indexOf('|'));
  if (header(previous) && !lines[last - 2]?.includes('|') && /^[ |:\t-]*$/.test(line)) {
    const columns = cells(line);
    if (columns.length !== cells(previous).length || !columns.every((cell) => /^:?-+:?$/.test(cell.trim())))
      return prefix.slice(0, -previous.length - 1) + firstCell(previous);
  } else if (header(line) && !previous.includes('|')) return prefix + firstCell(line);

  // A bare dash would turn the previous paragraph into a setext heading.
  if (/^\s*(?:-+|=+|[+*]|\d+[.)])\s*$/.test(line)) return prefix;

  // Suppress a partial destination, including the GFM autolink it could become.
  const tail = line.replace(/!?\[[^\[\]`]*(?:\](?:\([^)]*)?)?$/, '');
  const open: string[] = [];
  let code = '';
  // Link destinations, formulas and escapes have their own punctuation.
  for (const match of tail.matchAll(/\\.|\]\([^)`]*\)|\$\$?[^$`]+\$\$?|(`+|\*{1,3}|_{1,3}|~~)/g)) {
    const marker = match[1];
    if (!marker) continue;
    if (marker[0] === '`') {
      if (!code && match.index + marker.length === tail.length) return prefix + tail.slice(0, match.index);
      if (!code) code = marker;
      else if (marker === code) code = '';
      continue;
    }
    if (code) continue;
    const before = tail[match.index - 1] ?? '';
    const after = tail[match.index + marker.length] ?? '';
    if (marker[0] === '_' && /\w/.test(before) && /\w/.test(after)) continue;
    if (marker === '*' && /\d/.test(before) && /\d/.test(after)) continue;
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
