import { HStack, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { ChevronRight } from 'lucide-react';
import type { blockedAgentRows } from '../../lib/needsYou';
import { shapeDot } from '../../lib/stateShapes';
import { getAnimations } from '../../state/configDefaults';
import { useStore } from '../../state/store';

export function BlockedAgents({
  rows,
  onOpen,
}: {
  rows: ReturnType<typeof blockedAgentRows>;
  onOpen: (id: string) => void;
}) {
  const animate = useStore((s) => getAnimations(s.config));
  return (
    <List
      density="compact"
      header={
        <HStack gap={2} vAlign="center">
          <StatusDot {...shapeDot('attention')} label="Blocked" isPulsing={animate} />
          <Text type="label">Blocked agents outside tasks</Text>
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {rows.length}
          </Text>
        </HStack>
      }
    >
      {rows.map(({ pane, owner, title, location, context, question }, index) => (
        <ListItem
          key={pane.id}
          data-blocked-agent={pane.id}
          data-page-action="agent-open"
          data-page-section-focus={index === 0 || undefined}
          label={
            <Text maxLines={2} className="[overflow-wrap:anywhere]">
              {owner ? (
                <>
                  <span className="btm-mono">{owner}</span> {title}
                </>
              ) : (
                <span className="btm-mono">{location}</span>
              )}
            </Text>
          }
          description={
            <VStack gap={0.5}>
              <Text type="supporting" maxLines={3} className="[overflow-wrap:anywhere]">
                {question}
              </Text>
              {(owner || context) && (
                <Text type="supporting" color="secondary" maxLines={2} className="[overflow-wrap:anywhere]">
                  {context}
                  {owner && context && ' · '}
                  {owner && <span className="btm-mono">{location}</span>}
                </Text>
              )}
            </VStack>
          }
          endContent={<ChevronRight className="size-4" aria-hidden />}
          onClick={() => onOpen(pane.id)}
        />
      ))}
    </List>
  );
}
