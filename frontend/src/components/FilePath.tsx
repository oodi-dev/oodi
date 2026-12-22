/** Let the directory shrink first. Keep both ends of an oversized filename. */
export function FilePath({ path }: { path: string }) {
  const split = path.lastIndexOf('/') + 1;
  const name = path.slice(split);
  const chars = Array.from(name);
  const tail = chars.length > 16 ? chars.slice(-8).join('') : '';
  return (
    <span title={path} data-file-path className="btm-mono flex min-w-0 whitespace-pre">
      <span dir="rtl" className="truncate">
        <bdi dir="ltr">{path.slice(0, split)}</bdi>
      </span>
      <span data-basename className="flex max-w-full flex-none">
        <span className="truncate">{name.slice(0, name.length - tail.length)}</span>
        {tail && (
          <span className="max-w-[50%] shrink-0 truncate" dir="rtl">
            <bdi dir="ltr">{tail}</bdi>
          </span>
        )}
      </span>
    </span>
  );
}
