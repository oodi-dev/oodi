import { memo } from 'react';
import { editDiff, editStats, MAX_ROWS, toolTarget, type ChatView, type RequestRow, type Row } from '../lib/chat/model';
import { CodeBlock } from '../ui/Code';
import { Collapsible } from '../ui/Collapsible';
import { ActionLink } from '../ui/Link';
import { LoadingText } from '../ui/LoadingText';
import { Message, MessageNotice } from '../ui/Message';
import { MessageList } from '../ui/MessageList';
import { Text } from '../ui/Text';
import { ToolCalls, type ToolCall } from '../ui/ToolCalls';
import { AgentMarkdown } from './AgentMarkdown';

type ToolRow = Extract<Row, { kind: 'tool' }>;
type OpenPath = (path: string, line: number | null) => void;

export function ChatRows({
  view,
  loaded,
  reveal,
  math,
  openPath,
}: {
  view: ChatView | null;
  loaded: boolean;
  reveal?: (key: string) => void;
  math: boolean;
  openPath?: OpenPath;
}) {
  const rows = view?.rows ?? [];
  const hidden = view?.hidden ?? 0;
  const messages = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.kind !== 'tool') {
      messages.push(<RowView key={row.key} row={row} rev={row.rev} math={math} reveal={reveal} />);
      continue;
    }
    const group = [row];
    while (rows[i + 1]?.kind === 'tool') group.push(rows[++i] as ToolRow);
    const waits = group.map((call) =>
      view!.pending.some((request) => request.kind === 'permission' && request.toolCallId === call.id),
    );
    messages.push(
      <ToolGroup
        key={row.key}
        rows={group}
        waits={waits}
        revisions={group.map((call) => call.rev)}
        openPath={openPath}
      />,
    );
  }
  return (
    <MessageList
      busy={!!view?.running}
      empty={
        !rows.length &&
        (loaded ? (
          view?.live && (
            <Text color="secondary" className="p-4">
              Send a message to start.
            </Text>
          )
        ) : (
          <LoadingText size="md" announce={false} className="p-4">
            Loading…
          </LoadingText>
        ))
      }
    >
      {hidden > 0 && (
        <MessageNotice divider>
          {hidden} earlier {hidden === 1 ? 'entry' : 'entries'} not shown (at most {MAX_ROWS})
        </MessageNotice>
      )}
      {messages}
    </MessageList>
  );
}

const RowView = memo(function RowView({
  row,
  math,
  reveal,
}: {
  row: Row;
  rev: number;
  math: boolean;
  reveal?: (key: string) => void;
}) {
  switch (row.kind) {
    case 'user':
      return (
        <Message
          kind="user"
          metadata={[
            row.queued && 'Sent during a turn',
            row.now && 'Sent now',
            row.images && `${row.images} image${row.images > 1 ? 's' : ''}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        >
          {row.text}
        </Message>
      );
    case 'assistant':
      return (
        <Message kind="assistant">
          <AgentMarkdown text={row.text} math={math} streaming={row.streaming} />
        </Message>
      );
    case 'thinking':
      return (
        <Message kind="thinking">
          <Collapsible label={<Text variant="supporting">{row.streaming ? 'Thinking…' : 'Thought'}</Text>}>
            <Text variant="supporting" className="whitespace-pre-wrap">
              {row.text}
            </Text>
          </Collapsible>
        </Message>
      );
    case 'permission':
    case 'question': {
      const title = requestTitle(row);
      if (row.done)
        return (
          <MessageNotice kind={`${row.kind}-done`}>
            {title}
            {row.outcome ? ` · ${row.outcome}` : ''}
          </MessageNotice>
        );
      if (!reveal) return null;
      return (
        <ActionLink
          data-chat-marker={row.kind}
          className="max-w-full truncate pointer-coarse:min-h-11"
          onClick={() => reveal(row.key)}
        >
          <Text variant="supporting" color="primary" underline>
            {row.kind === 'question' ? 'Question' : 'Permission'} · {title}
          </Text>
        </ActionLink>
      );
    }
    case 'turn':
      if (row.reason === 'done') return null;
      return (
        <MessageNotice
          kind="turn"
          shape={
            row.reason === 'usage_limit'
              ? 'info'
              : row.reason === 'error' || row.reason === 'limit'
                ? 'error'
                : undefined
          }
        >
          {row.reason === 'interrupted'
            ? 'Interrupted'
            : row.reason === 'superseded'
              ? 'Stopped for the next message'
              : row.reason === 'limit'
                ? `Stopped at a limit${row.message ? `: ${row.message}` : ''}`
                : row.reason === 'usage_limit'
                  ? `Stopped at a usage limit${row.message ? `: ${row.message}` : ''}`
                  : `The turn failed${row.message ? `: ${row.message}` : ''}`}
        </MessageNotice>
      );
    case 'error':
      return (
        <MessageNotice kind="error" shape="error">
          {row.message}
        </MessageNotice>
      );
    case 'reset':
      return (
        <MessageNotice divider kind="reset">
          {row.reset === 'cleared'
            ? 'Context cleared'
            : row.trigger === 'auto'
              ? 'Context compacted automatically'
              : 'Context compacted'}
        </MessageNotice>
      );
    default:
      return null;
  }
});

// Revisions are snapshots. The model mutates a row in place.
const ToolGroup = memo(
  function ToolGroup({
    rows,
    waits,
    openPath,
  }: {
    rows: ToolRow[];
    waits: boolean[];
    revisions: number[];
    openPath?: OpenPath;
  }) {
    const calls = rows.map((row, index): ToolCall => {
      const paths = [...new Set([...row.edits, ...row.locations].map((item) => item.path))].slice(0, 3);
      const target = paths.length ? undefined : toolTarget(row);
      return {
        key: row.key,
        name: row.title,
        target: target === row.title ? undefined : target,
        status:
          row.status === 'completed'
            ? 'done'
            : row.status === 'failed'
              ? 'error'
              : waits[index]
                ? 'pending'
                : row.status,
        error: row.status === 'failed' ? (row.output ?? undefined) : undefined,
        ...editStats(row.edits),
        paths: paths.map((path) => ({
          path,
          line: row.locations.find((location) => location.path === path)?.line ?? null,
        })),
        detail: <ToolDetail row={row} />,
      };
    });
    return (
      <Message kind="tools">
        <ToolCalls calls={calls} openPath={openPath} />
      </Message>
    );
  },
  (a, b) =>
    a.openPath === b.openPath &&
    a.rows.length === b.rows.length &&
    a.rows.every((row, i) => row === b.rows[i] && a.revisions[i] === b.revisions[i] && a.waits[i] === b.waits[i]),
);

function ToolDetail({ row }: { row: ToolRow }) {
  if (row.edits.length)
    return (
      <div className="flex flex-col gap-1">
        {row.edits.map((edit, i) => (
          <CodeBlock
            key={i}
            title={edit.path}
            code={editDiff(edit)}
            diff
            size="sm"
            className="max-h-80"
            copyLabel="Copy code"
          />
        ))}
      </div>
    );
  const input = toolTarget(row);
  const output = row.output?.trim();
  if (!output && !input) return null;
  return (
    <div className="flex flex-col gap-1">
      {input && <CodeBlock code={input} size="sm" wrap copy={false} />}
      {output && <CodeBlock code={output} size="sm" className="max-h-80" />}
    </div>
  );
}

export function requestTitle(row: RequestRow) {
  return row.kind === 'permission' ? row.title : row.questions.map((q) => q.question).join(' ');
}
