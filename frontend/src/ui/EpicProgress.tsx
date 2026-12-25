export interface EpicProgressProps {
  total: number;
  finished: number;
  running: number;
  needs: number;
}

/** The task counts in the accompanying text, as parts of a whole. */
export function EpicProgress({ total, finished, running, needs }: EpicProgressProps) {
  return (
    <span aria-hidden className="flex h-2 gap-px overflow-hidden rounded-full border border-border-strong bg-body">
      {finished > 0 && <span className="bg-current text-secondary" style={{ flexGrow: finished }} />}
      {running > 0 && <span className="bg-current text-disabled" style={{ flexGrow: running }} />}
      {needs > 0 && <span className="bg-current text-warning" style={{ flexGrow: needs }} />}
      {total > finished + running + needs && <span style={{ flexGrow: total - finished - running - needs }} />}
    </span>
  );
}
