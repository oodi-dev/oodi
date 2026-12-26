import { Text } from '../ui/Text';
import { Tooltip } from '../ui/Tooltip';
import type { ContextUsage } from '../generated/protocol';
import { contextDetail, contextFull, contextText } from '../lib/chat/context';

/** How full a chat's context window is: "42k / 1M · 4%", exact in a tooltip. */
export function ChatContext({
  context,
  supporting,
  className,
}: {
  context: ContextUsage;
  /** Supporting text, as on Live agents' tiles. */
  supporting?: boolean;
  className?: string;
}) {
  const full = contextFull(context);
  return (
    <Tooltip content={contextDetail(context)}>
      <Text
        variant={supporting ? 'supporting' : 'compact'}
        color={full ? 'warning' : 'secondary'}
        tabular
        className={`min-w-0 truncate ${className ?? ''}`}
        data-chat-context
      >
        {contextText(context)}
      </Text>
    </Tooltip>
  );
}
