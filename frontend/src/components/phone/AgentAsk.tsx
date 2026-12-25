import { useEffect, useState } from 'react';
import type { PaneSnapshot } from '../../generated/protocol';
import { cliLabel } from '../../lib/agents';
import { chatConnection, type ChatConnectionState } from '../../lib/chat/connection';
import { useStore } from '../../state/store';
import { ProblemCard, RequestPage } from '../../ui/RequestPage';

/** Another request in a card's place takes no presses at first, which were meant for the one before. */
const SETTLE_MS = 500;
/** An answer that got lost can be given again. */
const RESEND_MS = 5000;

function useSettled(key: string | null) {
  const [shown, setShown] = useState(key);
  if (shown === null && key !== null) setShown(key);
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
  const [sent, setSent] = useState<string | null>(null);
  useEffect(() => {
    if (sent === null) return;
    const timer = window.setTimeout(() => setSent(null), RESEND_MS);
    return () => window.clearTimeout(timer);
  }, [sent]);
  const { agent, message } = pane.agent_status;
  const more = (view && pane.chat ? Math.max(0, view.pending.length - 1) : 0) + others;
  const from = [`${role}${agent ? `, ${cliLabel(agent)}` : ''}`, more && `${more} more after this`]
    .filter(Boolean)
    .join(' · ');
  if (row)
    return (
      <RequestPage
        key={key}
        from={from}
        request={row}
        disabled={!connected || !view!.live || !settled || sent === key}
        canExplainDenial={view!.agent === 'claude'}
        onAnswer={(answer) => {
          if (!chatConnection(pane.id).send({ type: 'answer', request_id: row.requestId, ...answer })) return;
          setSent(key);
          onAnswered();
        }}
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
