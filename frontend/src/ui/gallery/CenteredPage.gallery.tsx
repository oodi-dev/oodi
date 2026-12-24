import { Button } from '../Button';
import { CenteredPage } from '../CenteredPage';
import { Heading, Text } from '../Text';

export default function CenteredPages() {
  return (
    <div className="h-80">
      <CenteredPage>
        <div className="flex flex-col gap-4">
          <Heading level={3}>Connect to oodi</Heading>
          <Text>Fills its container, and scrolls where there is no room.</Text>
          <Button variant="primary">Connect</Button>
        </div>
      </CenteredPage>
    </div>
  );
}
