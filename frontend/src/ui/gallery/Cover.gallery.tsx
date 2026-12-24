import { Button } from '../Button';
import { Card } from '../Card';
import { Cover } from '../Cover';
import { LoadingText } from '../LoadingText';
import { Text } from '../Text';

export default function Covers() {
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <div className="relative h-44 overflow-hidden">
        <Text variant="code">What the pane showed last</Text>
        <Cover className="flex items-center justify-center">
          <LoadingText size="lg">Reconnecting…</LoadingText>
        </Cover>
      </div>
      <div className="relative h-44 overflow-hidden">
        <Text variant="code">What the pane showed last</Text>
        <Cover className="flex items-center justify-center p-2">
          <Card elevation="lg" className="flex flex-col items-start gap-3 p-4">
            <Text weight="semibold">The browser disconnected</Text>
            <Button variant="primary">Retry</Button>
          </Card>
        </Cover>
      </div>
    </div>
  );
}
