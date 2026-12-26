import { GraphSurface, ViewerPanel, ViewerRow } from '@/ui/Viewer';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { GitBranch, GitCommitHorizontal } from 'lucide-react';
import { Token } from '@/ui/Token';
import { Text } from '@/ui/Text';
import { ScrollArea } from '@/ui/ScrollArea';
import { filterGitLog, layoutGitGraph, type GitGraphTransition } from '@/lib/gitGraph';
import { useFileStore } from '@/state/fileStore';
import { useSelectedRowInView } from '@/hooks/useSelectedRowInView';
import type { GitLogCommit, GitLogRef } from '@/protocol/file-messages';
import { Placeholder } from './Placeholder';

const ROW_HEIGHT = 52;
const ROW_IN_VIEW = { row: (index: number) => `[data-git-log-index="${index}"]`, header: null };
const LANE_GAP = 18;
const GRAPH_LEFT = 18;
const GRAPH_RIGHT = 16;
const GRAPH_COLORS = [
  'var(--color-text-secondary)',
  'var(--color-text-cyan)',
  'var(--color-text-purple)',
  'var(--color-text-green)',
  'var(--color-text-orange)',
  'var(--color-text-red)',
  'var(--color-text-yellow)',
  'var(--color-text-gray)',
];

function graphColor(colorIndex: number): string {
  return GRAPH_COLORS[colorIndex % GRAPH_COLORS.length];
}

function laneX(lane: number): number {
  return GRAPH_LEFT + lane * LANE_GAP;
}

function transitionPath(transition: GitGraphTransition, fromY: number, toY: number): string {
  const fromX = laneX(transition.fromLane);
  const toX = laneX(transition.toLane);
  if (fromX === toX) return `M ${fromX} ${fromY} V ${toY}`;

  const bendY = fromY + (toY - fromY) * 0.46;
  return `M ${fromX} ${fromY} C ${fromX} ${bendY}, ${toX} ${bendY}, ${toX} ${toY}`;
}

function formatDate(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  const now = new Date();
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  }).format(date);
}

function RefLabel({ ref }: { ref: GitLogRef }) {
  return (
    <Token color={ref.kind === 'tag' ? 'yellow' : ref.kind === 'remote' ? 'cyan' : 'green'}>
      {ref.kind === 'tag' ? `tag: ${ref.name}` : ref.name}
    </Token>
  );
}

/** `onPreview`: a commit was tapped or clicked. */
export function GitHistory({ onPreview }: { onPreview?: () => void } = {}) {
  const gitStatus = useFileStore((s) => s.gitStatus);
  const gitLog = useFileStore((s) => s.gitLog);
  const gitLogFocusedIndex = useFileStore((s) => s.gitLogFocusedIndex);
  const rowReveal = useFileStore((s) => s.rowReveal);
  const filterQuery = useFileStore((s) => s.filterQuery);
  const isFilterActive = useFileStore((s) => s.isFilterActive);
  const listRef = useRef<HTMLDivElement>(null);
  const query = isFilterActive ? filterQuery : '';
  const commits = useMemo(() => filterGitLog(gitLog?.commits ?? [], query), [gitLog, query]);
  const layout = useMemo(() => layoutGitGraph<GitLogCommit>(commits), [commits]);
  // A filtered list has missing parents, so the graph would be misleading.
  const showGraph = !query.trim();
  const graphWidth = showGraph ? GRAPH_LEFT + Math.max(layout.maxLanes - 1, 0) * LANE_GAP + GRAPH_RIGHT : 0;
  const [rowHeights, setRowHeights] = useState<number[]>([]);
  const rowCenters: number[] = [];
  let graphHeight = 0;
  for (let rowIndex = 0; rowIndex < layout.rows.length; rowIndex += 1) {
    const height = Math.max(ROW_HEIGHT, rowHeights[rowIndex] ?? ROW_HEIGHT);
    rowCenters.push(graphHeight + height / 2);
    graphHeight += height;
  }

  const { viewportRef, select, reveal } = useSelectedRowInView(ROW_IN_VIEW);
  // Every render can replace or move the row. Unchanged, it stays put unless it was in view.
  useLayoutEffect(() => select(gitLogFocusedIndex));
  useEffect(() => {
    if (rowReveal) reveal();
  }, [rowReveal, reveal]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;

    const rows = Array.from(list.querySelectorAll<HTMLDivElement>('[data-git-log-index]'));
    const heights = new Map<Element, number>();
    const observer = new ResizeObserver((entries) => {
      // Border-box sizes exclude the dialog's animated transform.
      for (const entry of entries) heights.set(entry.target, entry.borderBoxSize[0].blockSize);
      const nextHeights = rows.map((row) => heights.get(row) ?? ROW_HEIGHT);
      setRowHeights((current) =>
        current.length === nextHeights.length && current.every((height, index) => height === nextHeights[index])
          ? current
          : nextHeights,
      );
    });
    rows.forEach((row) => observer.observe(row, { box: 'border-box' }));
    return () => observer.disconnect();
  }, [layout.rows]);

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ViewerPanel className="flex gap-2 items-center flex-none px-3 py-1.5" edge="bottom">
        <Text variant="inherit" color="secondary">
          <GitBranch aria-hidden className="size-4" />
        </Text>
        <Text variant="supporting" weight="medium" color="secondary">
          History
        </Text>
        {gitLog && (
          <Text variant="supporting" tabular className="ml-auto">
            {query.trim() ? `${commits.length}/${gitLog.commits.length}` : gitLog.commits.length}
            {gitLog.truncated ? '+' : ''}
          </Text>
        )}
      </ViewerPanel>

      {!gitLog ? (
        <Placeholder isLoading>Loading history…</Placeholder>
      ) : gitStatus && !gitStatus.is_repo ? (
        <Placeholder>Not a Git repository. Open Git mode from a pane inside one.</Placeholder>
      ) : gitLog.commits.length === 0 ? (
        <Placeholder>No commits yet</Placeholder>
      ) : commits.length === 0 ? (
        <Placeholder>No commits match “{query.trim()}”.</Placeholder>
      ) : (
        <ScrollArea ref={viewportRef} label="Commit history" axis="y" data-preview-viewport className="min-h-0 flex-1">
          <div ref={listRef} className="relative min-w-0 py-1" role="list" aria-label="Git commit history">
            {showGraph && (
              <GraphSurface
                className="pointer-events-none absolute left-0 top-1"
                width={graphWidth}
                height={graphHeight}
                viewBox={`0 0 ${graphWidth} ${graphHeight}`}
              >
                {layout.rows.flatMap((row, rowIndex) =>
                  row.transitions.map((transition, transitionIndex) => (
                    <path
                      key={`${row.commit.id}-${transitionIndex}`}
                      d={transitionPath(transition, rowCenters[rowIndex], rowCenters[rowIndex + 1] ?? graphHeight)}
                      fill="none"
                      stroke={graphColor(transition.colorIndex)}
                      strokeLinecap="round"
                      strokeWidth="2"
                    />
                  )),
                )}
                {layout.rows.map((row, rowIndex) => {
                  const color = graphColor(row.laneColors[row.lane] ?? 0);
                  const x = laneX(row.lane);
                  const y = rowCenters[rowIndex];
                  return (
                    <g key={row.commit.id}>
                      {row.commit.is_head && (
                        <circle cx={x} cy={y} r="8" fill="none" stroke="var(--color-text-yellow)" strokeWidth="1" />
                      )}
                      <circle
                        cx={x}
                        cy={y}
                        r="4.5"
                        fill="var(--color-background-body)"
                        stroke={color}
                        strokeWidth="2.5"
                      />
                    </g>
                  );
                })}
              </GraphSurface>
            )}

            {layout.rows.map((row, rowIndex) => {
              const commit = row.commit;
              const date = new Date(commit.timestamp * 1000);
              const selected = rowIndex === gitLogFocusedIndex;
              return (
                <ViewerRow
                  key={commit.id}
                  role="listitem"
                  data-git-log-index={rowIndex}
                  onClick={() => {
                    useFileStore.getState().setGitLogFocusedIndex(rowIndex);
                    onPreview?.();
                  }}
                  className="flex items-center gap-2 px-2"
                  selection={selected ? 'current' : 'none'}
                  style={{ minHeight: `${ROW_HEIGHT}px` }}
                  title={`${commit.id}\n${date.toLocaleString()}`}
                >
                  <div className="shrink-0" style={{ width: `${graphWidth}px` }} aria-hidden="true" />
                  <div className="min-w-0 flex-1 py-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Text variant="inherit" color={selected ? 'inherit' : commit.is_head ? 'yellow' : 'secondary'}>
                        <GitCommitHorizontal className="size-3.5 shrink-0" />
                      </Text>
                      <Text color="inherit" weight="medium" className="min-w-0 flex-1 truncate">
                        {commit.summary}
                      </Text>
                      {commit.is_head && <Token color="purple">HEAD</Token>}
                    </div>
                    <Text
                      as="div"
                      variant="supporting"
                      className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
                      color={selected ? 'inherit' : 'secondary'}
                    >
                      {commit.refs.map((ref) => (
                        <RefLabel key={`${ref.kind}-${ref.name}`} ref={ref} />
                      ))}
                      <Text variant="inherit" mono className="shrink-0">
                        {commit.short_id}
                      </Text>
                      <span className="truncate">{commit.author}</span>
                      <span className="shrink-0">·</span>
                      <time className="shrink-0" dateTime={date.toISOString()}>
                        {formatDate(commit.timestamp)}
                      </time>
                    </Text>
                  </div>
                </ViewerRow>
              );
            })}
          </div>
        </ScrollArea>
      )}
    </section>
  );
}
