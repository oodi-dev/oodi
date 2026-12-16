import { findUrls } from './urlDetect';

interface Part {
  text: string;
  url?: string;
}

// Require word boundaries outside emphasis, and leave path separators and globs alone.
function prose(text: string) {
  return text
    .replace(/^[ \t]*(?:#{1,6}|[-+*]|\d+[.)])[ \t]+/gm, '')
    .replace(/(?<![\w/\\*])(\*{1,3}|_{1,3})(?=[^\s*_/.])([^\n*/]*?[^\s*/])\1(?![\w/\\*]|\.\w)/g, '$2');
}

function destination(text: string, start: number) {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '\n') return { end: i };
    if (text[i] === '(') depth++;
    if (text[i] === ')' && --depth === 0) {
      const url = text.slice(start, i);
      const valid = /^https?:\/\/[^\s]+$/i.test(url) && URL.canParse(url);
      return { end: i + 1, url: valid ? url : undefined };
    }
  }
  // The server caps the first line, possibly in the middle of the destination.
  return { end: text.length };
}

export function notificationParts(source: string): Part[] {
  const parts: Part[] = [];
  function append(text: string) {
    let at = 0;
    for (const { url, start, end } of findUrls(text)) {
      if (at < start) parts.push({ text: text.slice(at, start) });
      parts.push({ text: url, url });
      at = end;
    }
    if (at < text.length) parts.push({ text: text.slice(at) });
  }

  // The ellipsis can also land before the destination starts.
  source = source.replace(/(?<![\w/\\])\[([^\[\]\n]*)\]?…$/, '$1…');
  const inline = /`([^`\n]+)`|\[([^\[\]\n]+)\]\(/g;
  let at = 0;
  for (let match; (match = inline.exec(source));) {
    append(prose(source.slice(at, match.index)));
    if (match[1]) {
      append(match[1]);
    } else {
      const { url, end } = destination(source, inline.lastIndex);
      const text = prose(match[2]).replace(/`([^`]+)`/g, '$1');
      parts.push(url ? { text, url } : { text });
      inline.lastIndex = end;
    }
    at = inline.lastIndex;
  }
  append(prose(source.slice(at)));
  return parts;
}

export function plainNotification(source: string) {
  return notificationParts(source)
    .map((part) => part.text)
    .join('');
}
