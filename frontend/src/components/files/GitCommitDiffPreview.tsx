import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { ScrollableArea } from '@astryxdesign/core/ScrollableArea';
import { useFileStore } from '@/state/fileStore';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { List, ListItem } from '@astryxdesign/core/List';
import { filterGitLog } from '@/lib/gitGraph';
import { FileConnectionError, useFileSocket } from '@/hooks/useFileSocket';
import type { CommitFileDiff, GitComparison, StepRange } from '@/protocol/file-messages';
import { chunkDiffs, DiffRows } from './DiffRows';
import { Placeholder } from './Placeholder';

function formatDate(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp * 1000));
}

function fileLabel(file: CommitFileDiff) {
  return file.old_path ? `${file.old_path} → ${file.path}` : file.path;
}

/** Holds `section` at the viewport's top as lazy rows above it draw and wrap, until anything else scrolls. */
function pinToTop(viewport: HTMLElement, content: HTMLElement, section: HTMLElement) {
  let aligned = 0;
  const align = () => {
    viewport.scrollTop += section.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    aligned = viewport.scrollTop;
  };
  const observer = new ResizeObserver(align);
  const onScroll = () => {
    if (Math.abs(viewport.scrollTop - aligned) > 1) release();
  };
  const release = () => {
    observer.disconnect();
    viewport.removeEventListener('scroll', onScroll);
    viewport.style.overflowAnchor = '';
  };
  // Scroll anchoring would look like someone else scrolling.
  viewport.style.overflowAnchor = 'none';
  viewport.addEventListener('scroll', onScroll, { passive: true });
  observer.observe(content);
  align();
  return release;
}

const ChangedFiles = memo(function ChangedFiles({
  files,
  onJump,
}: {
  files: CommitFileDiff[];
  onJump: (path: string) => void;
}) {
  return (
    <List density="compact" aria-label="Changed files" className="gap-0">
      {files.map((file) => (
        <ListItem
          key={`${file.old_path ?? ''}:${file.path}`}
          className="py-0"
          onClick={() => onJump(file.path)}
          label={
            <Text type="code" size="sm" maxLines={1}>
              {file.uncommitted && (
                <Text size="sm" color="secondary">
                  Uncommitted ·{' '}
                </Text>
              )}
              {fileLabel(file)}
            </Text>
          }
          endContent={
            file.is_binary ? (
              <Text size="sm" color="secondary">
                Binary
              </Text>
            ) : (
              <HStack gap={2} vAlign="center" className="flex-none">
                <Text size="sm" hasTabularNumbers className="text-green-vivid">
                  +{file.additions}
                </Text>
                <Text size="sm" hasTabularNumbers className="text-red-vivid">
                  −{file.deletions}
                </Text>
              </HStack>
            )
          }
        />
      ))}
    </List>
  );
});

const FilePatches = memo(function FilePatches({
  files,
  sections,
}: {
  files: CommitFileDiff[];
  sections: Map<string, HTMLElement>;
}) {
  const chunks = useMemo(() => chunkDiffs(files.map((file) => file.hunks)), [files]);

  return (
    <VStack gap={5}>
      {files.map((file, fileIndex) => (
        <VStack
          as="section"
          key={`${file.old_path ?? ''}:${file.path}`}
          ref={(section) => {
            if (section) sections.set(file.path, section);
            else sections.delete(file.path);
          }}
          gap={2}
        >
          <Text type="code" size="sm" weight="medium" maxLines={1}>
            {file.uncommitted && (
              <Text size="sm" color="secondary">
                Uncommitted ·{' '}
              </Text>
            )}
            {fileLabel(file)}
          </Text>

          {file.is_binary ? (
            <Text size="sm" color="secondary">
              Binary file differs
            </Text>
          ) : file.hunks.length === 0 && !file.truncated ? (
            <Text size="sm" color="secondary">
              No textual changes
            </Text>
          ) : (
            <DiffRows chunks={chunks[fileIndex]} />
          )}
          {file.truncated && (
            <Text size="sm" color="secondary">
              Diff truncated
            </Text>
          )}
        </VStack>
      ))}
    </VStack>
  );
});

function StepHeading({ step }: { step: StepRange }) {
  return (
    <>
      <Text type="large" weight="medium">
        {step.label}
      </Text>
      <Text size="sm" color="secondary">
        {step.from.slice(0, 7)} → {step.to.slice(0, 7)}
      </Text>
    </>
  );
}

export function BranchChanges({
  cwd,
  context,
  step,
  onMissingDefault,
}: {
  onMissingDefault: (missing: boolean) => void;
  cwd: string;
  context: number;
  step?: StepRange;
}) {
  // Time out stalled comparisons independently of longer Git operations.
  const { send } = useFileSocket({ stallMs: 60_000 });
  const fingerprint = useRef<string | undefined>(undefined);
  const [diff, setDiff] = useState<GitComparison>();
  const [error, setError] = useState('');
  const [missing, setMissing] = useState<string | null>();
  useEffect(() => {
    onMissingDefault(missing !== undefined);
    return () => onMissingDefault(false);
  }, [missing, onMissingDefault]);
  useEffect(() => {
    let stopped = false;
    let pending = false;
    let timer: number | undefined;
    const refresh = async () => {
      if (pending || stopped || document.hidden) return;
      clearTimeout(timer);
      pending = true;
      let retry = !step;
      try {
        const response = await send('git_compare', {
          cwd,
          from: step?.from ?? 'branch_base',
          to: step?.to ?? 'worktree',
          step: !!step,
          step_base: step?.base,
          context_lines: context,
          fingerprint: fingerprint.current,
        });
        if (stopped) return;
        if (response.payload.missing_default) {
          fingerprint.current = undefined;
          setDiff(undefined);
          setMissing(response.payload.remote as string | null);
        } else if (!response.payload.unchanged) {
          setMissing(undefined);
          const next = response.payload as unknown as GitComparison;
          fingerprint.current = next.fingerprint;
          setDiff(next);
        }
        setError('');
      } catch (e) {
        retry = !step || e instanceof FileConnectionError;
        if (!stopped && !retry) {
          fingerprint.current = undefined;
          setDiff(undefined);
        }
        if (!stopped) setError(e instanceof Error ? e.message : String(e));
      } finally {
        pending = false;
        if (!retry) document.removeEventListener('visibilitychange', refresh);
        if (!stopped && retry) timer = window.setTimeout(refresh, import.meta.env.VITE_OODI_TEST ? 1000 : 5000);
      }
    };
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [cwd, context, send, step]);

  if (missing !== undefined && !error)
    return (
      <Placeholder>
        No base branch for comparison.
        <br />
        {missing ? (
          <>
            The default branch for <bdi className="btm-mono [overflow-wrap:anywhere]">{missing}</bdi> is unknown.{' '}
            {missing === 'origin' ? (
              <>
                After fetching, you can refresh <code>origin/HEAD</code> with{' '}
                <code>git remote set-head origin --auto</code>.
              </>
            ) : (
              <>Check the remote’s default branch and refresh its local HEAD reference.</>
            )}
          </>
        ) : (
          <>This repository has no remote default to compare against.</>
        )}
        <br />
        Choose Status to see local changes.
      </Placeholder>
    );
  if (!diff && error)
    return (
      <VStack className="min-h-0 flex-1" padding={3}>
        {step && <StepHeading step={step} />}
        <Placeholder isError>{error}</Placeholder>
      </VStack>
    );
  if (!diff) return <Placeholder isLoading>{step ? 'Loading step changes…' : 'Loading branch changes…'}</Placeholder>;
  return (
    <VStack className="min-h-0 flex-1">
      <GitCommitDiffPreview branch={diff} step={step} />
      {error && (
        <Text role="status" size="sm" className="flex-none border-t border-border px-3 py-1 [overflow-wrap:anywhere]">
          Changes may be out of date. Retrying… {error}
        </Text>
      )}
    </VStack>
  );
}

export function GitCommitDiffPreview({
  branch,
  step,
  isListShown = false,
}: {
  branch?: GitComparison;
  step?: StepRange;
  /** Whether the history shows beside it, with the spinner while it loads. */
  isListShown?: boolean;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const releasePin = useRef<(() => void) | null>(null);
  const fileSections = useRef(new Map<string, HTMLElement>());
  const [isScrolled, setIsScrolled] = useState(false);
  const gitLog = useFileStore((s) => s.gitLog);
  const gitLogFocusedIndex = useFileStore((s) => s.gitLogFocusedIndex);
  const gitCommitDiff = useFileStore((s) => branch ?? s.gitCommitDiff);
  const filterQuery = useFileStore((s) => s.filterQuery);
  const isFilterActive = useFileStore((s) => s.isFilterActive);
  const commit = filterGitLog(gitLog?.commits ?? [], isFilterActive ? filterQuery : '')[gitLogFocusedIndex];

  useEffect(() => {
    setIsScrolled(false);
    return () => releasePin.current?.();
  }, [gitCommitDiff?.commit_id]);

  const jumpToFile = useCallback((path: string) => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    const section = fileSections.current.get(path);
    if (!viewport || !content || !section) return;
    releasePin.current?.();
    releasePin.current = pinToTop(viewport, content, section);
    viewport.parentElement?.closest<HTMLElement>('[tabindex="-1"]')?.focus({ preventScroll: true });
  }, []);

  if (!branch && !gitLog) return isListShown ? null : <Placeholder isLoading>Loading history…</Placeholder>;
  if (!branch && !commit) {
    return <Placeholder>Select a commit</Placeholder>;
  }

  if (!gitCommitDiff || (!branch && gitCommitDiff.commit_id !== commit?.id)) {
    return <Placeholder isLoading>Loading commit diff…</Placeholder>;
  }

  const { files, total_files: totalFiles, additions, deletions } = gitCommitDiff;

  return (
    <VStack className="relative h-full min-h-0">
      <ScrollableArea
        ref={viewportRef}
        label={step?.label ?? (branch ? 'Branch changes' : 'Commit diff')}
        axis="block"
        data-preview-viewport
        className="min-h-0 flex-1 overflow-auto"
        onScroll={(event) => setIsScrolled(event.currentTarget.scrollTop > 0)}
      >
        <VStack ref={contentRef} padding={3} gap={3} className="leading-5">
          <VStack gap={1} className="border-b border-border pb-3">
            {branch ? (
              <>
                {step ? (
                  <StepHeading step={step} />
                ) : (
                  <>
                    <Text type="large" weight="medium">
                      Branch changes
                    </Text>
                    <Text size="sm" color="secondary" className="[overflow-wrap:anywhere]">
                      Since the merge base with {branch.base} ({branch.from.slice(0, 7)})
                    </Text>
                  </>
                )}
                {branch.includes_base && (
                  <Text role="status" size="sm">
                    {step?.base
                      ? 'This diff includes changes from the merged base.'
                      : 'Git could not identify a single merge base. This diff may include upstream changes.'}
                  </Text>
                )}
              </>
            ) : (
              commit && (
                <>
                  <Text type="large" weight="medium">
                    {commit.summary}
                  </Text>
                  <HStack gap={2} wrap="wrap" vAlign="center">
                    <Text size="sm" color="secondary">
                      {commit.author}
                    </Text>
                    <Text size="sm" color="secondary" aria-hidden="true">
                      ·
                    </Text>
                    <Text size="sm" color="secondary">
                      <time dateTime={new Date(commit.timestamp * 1000).toISOString()}>
                        {formatDate(commit.timestamp)}
                      </time>
                    </Text>
                    <Text size="sm" color="secondary" aria-hidden="true">
                      ·
                    </Text>
                    <Text type="code" size="sm" color="secondary">
                      {commit.short_id}
                    </Text>
                  </HStack>
                </>
              )
            )}
          </VStack>

          <VStack
            gap={0}
            role="region"
            aria-label={branch ? 'Branch change summary' : 'Commit change summary'}
            className="border-b border-border pb-3"
          >
            {files.length > 0 && <ChangedFiles files={files} onJump={jumpToFile} />}
            <Text size="sm" color="secondary" role="status">
              {totalFiles} {totalFiles === 1 ? 'file' : 'files'} changed, {additions}{' '}
              {additions === 1 ? 'insertion' : 'insertions'}(+), {deletions}{' '}
              {deletions === 1 ? 'deletion' : 'deletions'}
              (−)
            </Text>
            {(files.length < totalFiles || files.some((file) => file.truncated)) && (
              <Text size="sm" color="secondary">
                Too large to show in full.{' '}
                {branch
                  ? 'Totals include all changes.'
                  : commit && (
                      <>
                        For all of it, run{' '}
                        <Text type="code" size="sm">
                          {/* The preview diffs against the first parent; `git show` combines a merge's. */}
                          {commit.parents.length > 1
                            ? `git diff ${commit.short_id}^ ${commit.short_id}`
                            : `git show ${commit.short_id}`}
                        </Text>
                      </>
                    )}
              </Text>
            )}
          </VStack>

          {!files.length && <Text color="secondary">No changes</Text>}
          <FilePatches files={files} sections={fileSections.current} />
        </VStack>
      </ScrollableArea>
      {isScrolled && (
        <Button
          label="Back to top"
          size="sm"
          elevation="low"
          className="absolute top-3 left-1/2 -translate-x-1/2 bg-popover"
          onClick={() => {
            const viewport = viewportRef.current;
            if (!viewport) return;
            viewport.scrollTop = 0;
            viewport.parentElement?.closest<HTMLElement>('[tabindex="-1"]')?.focus({ preventScroll: true });
            setIsScrolled(false);
          }}
        />
      )}
    </VStack>
  );
}
