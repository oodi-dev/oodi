import { useEffect, useMemo, useState } from 'react';
import type { RunAction } from './EpicPage';
import { List, ListRow } from '../../ui/ListRow';
import { Card } from '../../ui/Card';
import { Button } from '../../ui/Button';
import { Text } from '../../ui/Text';
import { Badge } from '../../ui/Badge';
import { Banner } from '../../ui/Banner';
import { InfoTip } from '../../ui/InfoTip';
import { SegmentedControl } from '../../ui/SegmentedControl';
import type { Compaction, EpicView, Resolution } from '../../generated/protocol';
import type { GitCommitDiffResult } from '../../protocol/file-messages';
import { COMPACTION_PHASE_LABELS, compactionTotals, formatTokens } from '../../lib/epics';
import { matchesKey } from '../../lib/pageKeys';
import { chunkDiffs, DiffRows } from '../files/DiffRows';

/** `GET /api/epics/{id}/compaction`. */
interface CompactionReview {
  compaction: Compaction;
  diff: GitCommitDiffResult | null;
  meanwhile: GitCommitDiffResult | null;
}

export async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error((await response.text()) || response.statusText);
  return (await response.json()) as T;
}

const count = (tokens: number | null) => (tokens == null ? 'none' : formatTokens(tokens));

/** A diff's files, each with its line counts and rows. */
export function DiffFiles({ diff, label }: { diff: GitCommitDiffResult; label: string }) {
  const chunks = useMemo(() => chunkDiffs(diff.files.map((file) => file.hunks)), [diff]);
  return (
    <Card data-epic-diff={label} className="flex flex-col gap-3 p-3">
      {diff.files.map((file, index) => (
        <div key={file.path} className="flex flex-col gap-1">
          <div className="flex gap-2 items-center">
            <Text mono weight="medium" className="wrap-anywhere">
              {file.old_path ? `${file.old_path} → ${file.path}` : file.path}
            </Text>
            <Text variant="supporting" tabular color="green">
              +{file.additions}
            </Text>
            <Text variant="supporting" tabular color="red">
              −{file.deletions}
            </Text>
          </div>
          {file.is_binary ? (
            <Text variant="supporting">Binary</Text>
          ) : (
            <Text as="div" variant="supporting" color="primary" mono>
              <DiffRows chunks={chunks[index]} />
            </Text>
          )}
          {file.truncated && <Text variant="supporting">Cut short.</Text>}
        </div>
      ))}
      {diff.total_files > diff.files.length && (
        <Text variant="supporting">{diff.total_files - diff.files.length} more files changed.</Text>
      )}
    </Card>
  );
}

/** What Accept sends: the compaction and commit shown, and sides chosen for the folder as shown. */
export interface Acceptance {
  number: number;
  head: string;
  current?: string;
  resolutions: Record<string, Resolution>;
}

/**
 * The review of the epic's compaction: its diff, fetched again with each head
 * and refusal so it's what Accept merges, the sides chosen for conflicting
 * docs, the selected conflict, and why Accept is refused, if it is.
 */
export function useCompactionReview(epic: EpicView | undefined) {
  const id = epic?.id;
  const compaction = epic?.compaction ?? null;
  const number = compaction?.number;
  const review = compaction?.phase === 'review';
  const [fetched, setFetched] = useState<{ epic: number; result: CompactionReview } | null>(null);
  const [error, setError] = useState<{ epic: number; message: string } | null>(null);
  // Sides chosen for the folder's commit the conflicts were found at.
  const [chosen, setChosen] = useState<{
    epic: number | undefined;
    number: number | undefined;
    at: string | null;
    sides: Record<string, Resolution>;
  }>({ epic: undefined, number: undefined, at: null, sides: {} });
  const [selected, setSelected] = useState<{ epic: number | undefined; doc: string | null }>({
    epic: undefined,
    doc: null,
  });
  const conflicts = useMemo(() => (review ? (compaction?.conflicts ?? []) : []), [review, compaction?.conflicts]);
  const conflictsAt = compaction?.conflicts_at ?? null;
  const sides =
    chosen.epic === id && chosen.number === number && chosen.at === conflictsAt ? chosen.sides : ({} as const);
  // The review fetched is of this compaction as it is now.
  const result = fetched && fetched.epic === id ? fetched.result : null;
  const shown =
    result &&
    compaction &&
    result.compaction.number === compaction.number &&
    result.compaction.head === compaction.head &&
    (result.compaction.conflicts_at ?? null) === conflictsAt
      ? result
      : null;
  const head = compaction?.head;
  useEffect(() => {
    if (!review || id === undefined) return;
    let current = true;
    fetchJson<CompactionReview>(`/api/epics/${id}/compaction`)
      .then((result) => {
        if (!current) return;
        setFetched({ epic: id, result });
        setError(null);
      })
      .catch((failure: Error) => current && setError({ epic: id, message: failure.message }));
    return () => {
      current = false;
    };
  }, [id, review, number, head, conflictsAt]);
  const unresolved = conflicts.some((doc) => !sides[doc]);
  const refusal = !shown
    ? 'Loading the diff'
    : !shown.compaction.head
      ? 'It has no commit to accept'
      : (compaction?.unexpected.length ?? 0) > 0
        ? 'It changed files it wasn’t asked to'
        : unresolved
          ? 'Choose a side for each conflicting doc first'
          : undefined;
  const conflict = conflicts.find((doc) => selected.epic === id && doc === selected.doc) ?? conflicts[0];
  return {
    review,
    closing: compaction?.phase === 'closing',
    shown,
    error: error && error.epic === id ? error.message : null,
    conflicts,
    /** The selected conflict. */
    conflict,
    selectConflict: (doc: string) => setSelected({ epic: id, doc }),
    sides,
    /** Takes a side for a conflicting doc, selecting it. */
    choose: (doc: string, side: Resolution) => {
      setChosen({ epic: id, number, at: conflictsAt, sides: { ...sides, [doc]: side } });
      setSelected({ epic: id, doc });
    },
    /** Why Accept is refused, if it is. */
    refusal,
    /** What Accept sends, once there's a commit to accept. */
    acceptance: (): Acceptance | null =>
      shown?.compaction.head
        ? {
            number: shown.compaction.number,
            head: shown.compaction.head,
            current: shown.compaction.conflicts_at ?? undefined,
            resolutions: Object.fromEntries(conflicts.map((doc) => [doc, sides[doc]])),
          }
        : null,
  };
}

export type CompactionReviewState = ReturnType<typeof useCompactionReview> & {
  busy: boolean;
};

interface Props {
  compaction: Compaction;
  review: CompactionReviewState;
  /** The section has focus: its selected conflict shows. */
  focused: boolean;
  /** Runs an action of the Epics page's key table, as its key does. */
  run: RunAction;
}

/** The epic's compaction: its agent while it works, then its diff and counts, to accept or discard. */
export function CompactionCard({ compaction, review: state, focused, run }: Props) {
  const { review, closing, shown, error, conflicts, sides, refusal, busy } = state;
  const unexpected = compaction.unexpected;
  const totals = compactionTotals(compaction.counts);
  const branch = `compact-${compaction.number}`;
  const what = compaction.all ? 'every included doc' : compaction.docs[0];

  return (
    <Card
      data-epic-compaction={compaction.number}
      data-compaction-phase={compaction.phase}
      className="flex flex-col gap-3 p-3 wrap-anywhere"
    >
      <div className="flex flex-wrap items-center gap-2 pointer-coarse:gap-y-4">
        <div className="flex items-center gap-1 pointer-coarse:min-h-11">
          <Text weight="medium">Compaction</Text>
          <InfoTip label="About compaction">{`An agent rewrites ${what} shorter in a Git worktree of the folder, keeping decisions, interfaces, and open questions. Nothing reaches a prompt until you accept: Accept merges it as one commit, keeping edits made meanwhile, and Revert in the history undoes it.`}</InfoTip>
        </div>
        <Text variant="supporting" mono>
          {branch}
        </Text>
        {review ? (
          <Badge variant="warning">{COMPACTION_PHASE_LABELS.review}</Badge>
        ) : (
          <Text variant="supporting">{COMPACTION_PHASE_LABELS[compaction.phase]}</Text>
        )}
        <div className="ml-auto flex flex-wrap gap-2 pointer-coarse:gap-y-4">
          {compaction.pane && (
            <Button
              size="sm"
              variant="secondary"
              tooltip="Watch the agent, or ask it for more"
              data-page-action="epic-compaction-pane"
              onClick={() => run('epic-compaction-pane', { section: 'compaction' })}
            >
              Open window
            </Button>
          )}
          {review && (
            <Button
              size="sm"
              variant="primary"
              disabled={busy || refusal !== undefined}
              tooltip={refusal}
              data-page-action="epic-compaction-accept"
              onClick={() => run('epic-compaction-accept', { section: 'compaction' })}
            >
              Accept
            </Button>
          )}
          {!closing && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              data-page-action="epic-compaction-discard"
              onClick={() => run('epic-compaction-discard', { section: 'compaction' })}
            >
              Discard
            </Button>
          )}
        </div>
      </div>
      {!review && !closing && (
        <Text variant="supporting">
          {compaction.agent} is compacting {compaction.docs.join(', ')}. Its diff shows here once it's done.
        </Text>
      )}
      {closing && (
        <Text variant="supporting">
          {compaction.accepted ? 'Accepted' : 'Discarded'}: closing its window and removing its worktree and branch.
        </Text>
      )}
      {compaction.error && (
        <Banner
          status="warning"
          title={closing ? 'Cleaning up failed, and oodi keeps trying' : 'The compaction stopped short'}
        >
          {compaction.error}
        </Banner>
      )}
      {review && unexpected.length > 0 && (
        <Banner
          status="error"
          title="It changed files it wasn’t asked to"
          data-compaction-unexpected
        >{`${unexpected.join(', ')}. Ask its agent to undo that in its window, then review it again, or discard it.`}</Banner>
      )}
      {review && compaction.counts.length > 0 && (
        <div data-compaction-counts>
          <div className="flex gap-2 items-center">
            <Text variant="label">Tokens</Text>
            <Text
              variant="supporting"
              tabular
              data-compaction-total-before={totals.before}
              data-compaction-total-after={totals.after}
            >
              {formatTokens(totals.before)} → {formatTokens(totals.after)}
            </Text>
          </div>
          <List aria-label="Tokens">
            {compaction.counts.map((doc) => (
              <ListRow
                key={doc.path}
                data-compaction-doc={doc.path}
                wrap
                title={
                  <Text mono className="wrap-anywhere">
                    {doc.path}
                  </Text>
                }
                actions={
                  <Text variant="supporting" tabular>
                    {doc.before === doc.after
                      ? `${count(doc.before)}, unchanged`
                      : `${count(doc.before)} → ${count(doc.after)}`}
                  </Text>
                }
              />
            ))}
          </List>
        </div>
      )}
      {review && conflicts.length > 0 && (
        <div data-compaction-conflicts className="flex flex-col gap-2">
          <Banner status="error" title="Edits made meanwhile conflict with it">
            Choose for each doc: keep the folder's, with those edits, or take the compacted one, dropping them. Or
            discard the compaction and compact again.
          </Banner>
          <List divided aria-label="Conflicting docs">
            {conflicts.map((doc) => (
              <ListRow
                key={doc}
                data-compaction-conflict={doc}
                data-compaction-side={sides[doc]}
                className="-mx-2 px-2"
                selected={focused && doc === state.conflict}
                wrap
                title={
                  <Text mono className="wrap-anywhere">
                    {doc}
                  </Text>
                }
                actions={
                  <SegmentedControl
                    label={`Side for ${doc}`}
                    size="sm"
                    hideLabel
                    value={sides[doc] ?? null}
                    options={[
                      { value: 'current', label: 'Keep current' },
                      { value: 'compacted', label: 'Use compacted' },
                    ]}
                    data-page-action="epic-conflict-side"
                    onKeyDown={(event) => {
                      // Up and Down select a conflict on the page. Don't also change its side.
                      if (matchesKey(event, 'up') || matchesKey(event, 'down')) event.preventDefault();
                    }}
                    onChange={(value) =>
                      run('epic-conflict-side', {
                        section: 'compaction',
                        sideTo: { doc, side: value as Resolution },
                      })
                    }
                  />
                }
              />
            ))}
          </List>
          {shown?.meanwhile && shown.meanwhile.files.length > 0 && (
            <div className="flex flex-col gap-1">
              <Text variant="label">Edits made meanwhile</Text>
              <DiffFiles diff={shown.meanwhile} label="meanwhile" />
            </div>
          )}
        </div>
      )}
      {review && error && (
        <Banner status="error" title="Can't read the compaction's diff">
          {error}
        </Banner>
      )}
      {review && shown && !shown.diff && <Text variant="supporting">It changed nothing.</Text>}
      {review && shown?.diff && (
        <div className="flex flex-col gap-1">
          {conflicts.length > 0 && <Text variant="label">The compaction</Text>}
          <DiffFiles diff={shown.diff} label={branch} />
        </div>
      )}
    </Card>
  );
}
