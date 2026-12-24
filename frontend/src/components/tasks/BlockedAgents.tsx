import { useId } from 'react';
import { ChevronRight } from 'lucide-react';
import type { blockedAgentRows } from '../../lib/needsYou';
import { List, ListRow } from '../../ui/ListRow';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';

export function BlockedAgents({
  rows,
  onOpen,
}: {
  rows: ReturnType<typeof blockedAgentRows>;
  onOpen: (id: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2 px-2">
        <StateDot shape="attention" label="Blocked" pulse />
        <Text variant="label" id={id}>
          Blocked agents outside tasks
        </Text>
        <Text variant="supporting" tabular>
          {rows.length}
        </Text>
      </div>
      <List aria-labelledby={id}>
        {rows.map(({ pane, owner, title, location, context, question }, index) => (
          <ListRow
            key={pane.id}
            data-blocked-agent={pane.id}
            data-page-action="agent-open"
            data-page-section-focus={index === 0 || undefined}
            align="start"
            title={
              <Text lines={2} className="wrap-anywhere">
                {owner ? (
                  <>
                    <Text variant="inherit" mono>
                      {owner}
                    </Text>{' '}
                    {title}
                  </>
                ) : (
                  <Text variant="inherit" mono>
                    {location}
                  </Text>
                )}
              </Text>
            }
            description={
              <span className="flex flex-col gap-0.5">
                <Text variant="supporting" lines={3} className="wrap-anywhere">
                  {question}
                </Text>
                {(owner || context) && (
                  <Text variant="supporting" lines={2} className="wrap-anywhere">
                    {context}
                    {owner && context && ' · '}
                    {owner && (
                      <Text variant="inherit" mono>
                        {location}
                      </Text>
                    )}
                  </Text>
                )}
              </span>
            }
            meta={<ChevronRight className="size-4" aria-hidden />}
            onClick={() => onOpen(pane.id)}
          />
        ))}
      </List>
    </div>
  );
}
