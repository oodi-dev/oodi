import type { Nodes, Root } from 'mdast';

// Use remark-math's unescaped TeX but keep prices and unfinished fences literal.
// Only these nodes can create spans. Raw HTML stays text.
export function chatMath() {
  return (root: Root, file: { value: unknown }) => {
    const text = String(file.value);
    function visit(node: Nodes) {
      if ('children' in node) node.children.forEach(visit);
      if (node.type !== 'inlineMath' && node.type !== 'math') return;
      const start = node.position!.start.offset!;
      const end = node.position!.end.offset!;
      const source = text.slice(start, end);
      const block = source.startsWith('$$');
      const literal = block
        ? !source.trimEnd().endsWith('$$') || !node.value.trim() || !!(node.type === 'math' && node.meta)
        : /\d/.test(text[start - 1] ?? '') || /\d/.test(text[end] ?? '') || /^\$\s|\s\$$|[\n\r]/.test(source);
      node.data = {
        hName: 'span',
        hProperties: literal ? {} : { 'data-tex': node.value, 'data-display': block ? 'block' : 'inline' },
        hChildren: [{ type: 'text', value: source }],
      };
    }
    visit(root);
  };
}
