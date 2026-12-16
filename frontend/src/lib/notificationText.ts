import { findUrls } from './urlDetect';

interface Part {
  text: string;
  url?: string;
}

function prose(text: string, truncated: boolean) {
  const plain = text
    .replace(/^[ \t]*(?:#{1,6}|[-+*]|\d+[.)])[ \t]+/gm, '')
    // Keep glob stars next to path separators and file extensions.
    .replace(/(?<![\w/\\*])(\*{1,3})(?![\s*./])([^*\n]+?)(?<![\s/])\1(?![\w/\\*]|\.[\w*])/g, '$2')
    // Preserve dunder names and separate identifiers like "_private and other_".
    .replace(/(?<![\w/\\])(_{1,2})(?![\s_/])([^_\n]+?)(?<![\s/])\1(?![\w/\\]|\.\w)/g, (match, marker, inner) =>
      (marker === '__' ? /\s/.test(inner) : !/\s/.test(inner)) ? inner : match,
    );
  return truncated ? plain.replace(/(?<![\w/\\*])(?:\*{1,3}|`)(?=[^\s*./])([^*`\n]+)$/, '$1') : plain;
}

function destination(text: string, start: number) {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '\n') return;
    // Parentheses in a quoted title aren't part of the destination.
    if ((text[i] === '"' || text[i] === "'") && /\s/.test(text[i - 1])) {
      const end = text.indexOf(text[i], i + 1);
      if (end < 0) break;
      if (text.slice(i, end).includes('\n')) return;
      i = end;
      continue;
    }
    if (text[i] === '(') depth++;
    if (text[i] === ')' && --depth === 0) {
      const url = text
        .slice(start, i)
        .trim()
        .replace(/\s+(?:"[^"]*"|'[^']*')$/, '')
        .replace(/^<(.+)>$/, '$1');
      const valid = /^https?:\/\/[^\s]+$/i.test(url) && URL.canParse(url);
      return { end: i + 1, cut: false, url: valid ? url : undefined };
    }
  }
  // Only an explicit truncation marker justifies dropping the rest of the line.
  if (text.endsWith('…')) return { end: text.length, cut: true, url: undefined };
}

function bareLinks(text: string): Part[] {
  const parts: Part[] = [];
  let offset = 0;
  for (const { url, start, end } of findUrls(text)) {
    if (offset < start) parts.push({ text: text.slice(offset, start) });
    parts.push({ text: url, url });
    offset = end;
  }
  if (offset < text.length) parts.push({ text: text.slice(offset) });
  return parts;
}

export function notificationParts(source: string, literal = false): Part[] {
  // Permission bodies can be shell commands. Even backticks are significant.
  if (literal) return bareLinks(source);

  // Hold code and links out of the prose so emphasis can span them.
  let code = 0xe000;
  while (source.includes(String.fromCodePoint(code))) code++;
  const marker = String.fromCodePoint(code);
  const held: Part[][] = [];
  let masked = '';
  // Mask bare URLs too. Emphasis inside a query or fragment changes where it points.
  const urls = new Map(findUrls(source).map((match) => [match.start, match]));
  const inline = /`([^`\n]+)`|\[([^\[\]\n]+)\]\(|\bhttps?:\/\//gi;
  let at = 0;
  for (let match; (match = inline.exec(source));) {
    let before = source.slice(at, match.index);
    if (match[1]) {
      held.push(bareLinks(match[1]));
    } else if (match[2]) {
      const link = destination(source, inline.lastIndex);
      if (!link) continue;
      // An indexed call like handlers[i](event) is ordinary text.
      if (
        !link.url &&
        /\w/.test(source[match.index - 1] ?? '') &&
        !(link.cut && /^<?https?:\/\//i.test(source.slice(inline.lastIndex)))
      )
        continue;
      if (link.cut && before.endsWith('(')) before = before.slice(0, -1);
      const text = plainNotification(match[2]);
      held.push([link.url ? { text, url: link.url } : { text }]);
      inline.lastIndex = link.end;
    } else {
      const bare = urls.get(match.index);
      if (!bare) continue;
      held.push([{ text: bare.url, url: bare.url }]);
      inline.lastIndex = bare.end;
    }
    masked += before + marker;
    at = inline.lastIndex;
  }

  const parts: Part[] = [];
  masked += source.slice(at);
  // The cap can fall in the label, before a destination starts.
  masked = masked.replace(/(?<![\w/\\])\(?\[([^\[\]\n]*)\]?…$/, '$1…');
  const chunks = prose(masked, source.endsWith('…')).split(marker);
  for (const [index, text] of chunks.entries()) {
    parts.push(...bareLinks(text));
    if (held[index]) parts.push(...held[index]);
  }
  return parts;
}

export function plainNotification(source: string, literal = false) {
  return notificationParts(source, literal)
    .map((part) => part.text)
    .join('');
}
