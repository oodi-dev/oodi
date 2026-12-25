/** Markdown as a few words of plain text, for a preview. */
export const plain = (markdown: string) =>
  markdown
    // A title says less than what follows it.
    .replace(/^\s*# .*\n+(?=[^#\s])/, '')
    .replace(/^\s*\|.*$/gm, '')
    .replace(/^\s*(```|~~~).*$/gm, '')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|`)/g, '')
    .replace(/\s*\n\s*/g, ' ')
    .trim();
