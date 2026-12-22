/** Longest shared prefix to shorten for each window, leaving its distinct ending. */
export function sharedWindowPrefixes(names: string[]) {
  const sorted = [...new Set(names)].sort();
  const prefixes = new Map<string, string>();
  for (const [i, name] of sorted.entries()) {
    // Compare the nearest neighbors that leave an ending. Skip extensions
    // like dashboard-preview when looking for what to shorten in dashboard.
    let next = i + 1;
    while (sorted[next]?.startsWith(name)) next++;
    for (const other of [sorted[i - 1], sorted[next]]) {
      if (!other) continue;
      let prefix = '';
      for (const char of name) {
        if (!other.startsWith(char, prefix.length)) break;
        prefix += char;
      }
      if (prefix.length > (prefixes.get(name)?.length ?? 5)) prefixes.set(name, prefix);
    }
  }
  return prefixes;
}
