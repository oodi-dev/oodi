import { Button } from '../Button';
import { Spinner } from '../Spinner';
import { Text } from '../Text';

export default function SpinnerGallery() {
  return (
    <>
      <div className="flex flex-wrap items-center gap-5">
        <Spinner size="sm" label="Reading plan limits" />
        <Spinner label="Checking the server" />
        <Spinner size="lg" label="Connecting to oodi" />
        <Button variant="primary" aria-busy icon={<Spinner size="sm" color="inherit" />}>
          Syncing
        </Button>
      </div>
      <div className="flex items-center gap-1.5" role="status">
        <Spinner size="sm" />
        <Text variant="supporting">The text beside it says what is loading</Text>
      </div>
    </>
  );
}
