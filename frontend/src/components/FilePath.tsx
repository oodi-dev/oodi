const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Let the directory shrink first. Keep both ends of an oversized filename. */
export function FilePath({ path }: { path: string }) {
  const split = path.lastIndexOf('/') + 1;
  const name = path.slice(split);
  const chars = Array.from(graphemes.segment(name), (part) => part.segment);
  const suffix = chars.length > 8 ? Math.min(8, Math.floor(chars.length / 2)) : 0;
  const tail = chars.slice(chars.length - suffix).join('');
  return (
    <span title={path} data-file-path className="btm-mono flex min-w-0 whitespace-pre">
      <span dir="rtl" className="truncate">
        <bdi dir="ltr">{path.slice(0, split)}</bdi>
      </span>
      <span data-basename className="flex max-w-full flex-none">
        <span className="min-w-[min(50%,4ch)] flex-1 truncate">{name.slice(0, name.length - tail.length)}</span>
        {tail && (
          <span className="truncate" dir="rtl">
            <bdi dir="ltr">{tail}</bdi>
          </span>
        )}
      </span>
    </span>
  );
}
