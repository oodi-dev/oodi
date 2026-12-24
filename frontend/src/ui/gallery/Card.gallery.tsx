import { Card } from '../Card';
import { List, ListRow } from '../ListRow';
import { Heading } from '../Text';

export default function Cards() {
  return (
    <>
      <div className="grid gap-6 sm:grid-cols-3">
        <Card className="p-3">Groups content in a page</Card>
        <Card elevation="md" className="p-3">
          Over a terminal, such as a widget
        </Card>
        <Card elevation="lg" className="p-3">
          Over it and in the way, such as a question
        </Card>
      </div>
      <Heading level={3}>Around a list</Heading>
      <Card className="px-3">
        <List divided aria-label="Tasks">
          <ListRow title="Core components" description="Merged" />
          <ListRow title="Remaining display components" description="Draft" />
        </List>
      </Card>
    </>
  );
}
