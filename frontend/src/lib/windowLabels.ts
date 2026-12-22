/** Longest shared prefix to shorten for each window, leaving its distinct ending. */
export function sharedWindowPrefixes(names: string[]) {
  // Each name shares its longest prefix with a neighbor in sorted order.
  const sorted = [...new Set(names)].sort();
  const prefixes = new Map<string, string>();
  for (let i = 1; i < sorted.length; i++) {
    const left = sorted[i - 1];
    const right = sorted[i];
    let prefix = '';
    for (const char of left) {
      if (!right.startsWith(char, prefix.length)) break;
      prefix += char;
    }
    for (const name of [left, right]) {
      if (prefix !== name && prefix.length > (prefixes.get(name)?.length ?? 5)) prefixes.set(name, prefix);
    }
  }
  return prefixes;
}
