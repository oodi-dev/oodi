import { useEffect, useState } from 'react';
import type { PaneSnapshot } from '../../generated/protocol';
import { cliLabel } from '../../lib/agents';
import { chatConnection, type ChatConnectionState } from '../../lib/chat/connection';
import type { RequestRow } from '../../lib/chat/model';
import { useStore } from '../../state/store';
import { ProblemCard } from '../../ui/ProblemCard';
import { RequestCard } from '../../ui/RequestCard';

/** A request takes no presses at first, which were meant for what was in its place. */
const SETTLE_MS = 500;

export function useSettled(key: string | number | RequestRow | undefined) {
  const [shown, setShown] = useState<typeof key>();
  useEffect(() => {
    if (key === shown) return;
    const timer = window.setTimeout(() => setShown(key), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [key, shown]);
  return key === shown;
}

interface Props {
  pane: PaneSnapshot;
  /** Its chat, if it is one. */
  chat: ChatConnectionState;
  /** Such as `Implementer`. */
  role: string;
  /** How many other agents ask too. */
  others?: number;
  onAnswered: () => void;
}

/** What an agent asks, to answer here if its chat can take the answer. */
export function AgentAsk({ pane, chat: { view, connected }, role, others = 0, onAnswered }: Props) {
  const row = pane.chat ? view?.pending[0] : undefined;
  const key = `${pane.id}/${row?.key ?? ''}`;
  const settled = useSettled(key);
  const connection = chatConnection(pane.id);
  const { agent, message } = pane.agent_status;
  const more = (view && pane.chat ? Math.max(0, view.pending.length - 1) : 0) + others;
  const from = [`${role}${agent ? `, ${cliLabel(agent)}` : ''}`, more && `${more} more after this`]
    .filter(Boolean)
    .join(' · ');
  if (row)
    return (
      <RequestCard
        page
        key={key}
        from={from}
        request={row}
        disabled={!connected || !view!.live || !settled || connection.isAnswering(row)}
        canExplainDenial={view!.agent === 'claude'}
        onAnswer={(answer) => connection.answer(row, answer) && onAnswered()}
      />
    );
  return (
    <ProblemCard
      from={from}
      title={message?.trim() || 'Waiting for an answer'}
      choices={[
        {
          label: pane.chat ? 'Answer in the chat' : 'Answer in the terminal',
          variant: 'primary',
          onClick: () => useStore.getState().navigateToPane(pane.id),
        },
      ]}
    />
  );
}
