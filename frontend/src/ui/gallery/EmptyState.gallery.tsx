import { Layers, Plus } from 'lucide-react';
import { Button } from '../Button';
import { Card } from '../Card';
import { Code } from '../Code';
import { EmptyState } from '../EmptyState';

export default function EmptyStates() {
  return (
    <>
      <Card className="flex h-80 flex-col overflow-auto">
        <EmptyState
          className="flex-1"
          title="No usage received yet"
          description={
            <>
              To track usage in a pane, run <Code>oodi claude</Code> or <Code>oodi codex</Code>.
            </>
          }
        />
      </Card>
      <Card>
        <EmptyState
          icon={<Layers />}
          title="No epics yet"
          description="An epic groups tasks toward one goal."
          actions={
            <Button variant="primary" icon={<Plus aria-hidden />}>
              New epic
            </Button>
          }
        />
      </Card>
      <Card>
        <EmptyState title="Nothing recent" description="Find any task, epic, or session." />
      </Card>
      <Card>
        <EmptyState compact title="No tasks match" actions={<Button>Clear filter</Button>} />
      </Card>
      <Card>
        <EmptyState compact title="No passkeys yet" description="Add one to sign in to this machine from anywhere." />
      </Card>
    </>
  );
}
