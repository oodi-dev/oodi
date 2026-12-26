import { Spinner } from '../Spinner';
import { Text } from '../Text';

export default function Spinners() {
  return (
    <>
      <div className="flex items-center gap-6">
        <Spinner size="sm" label="Reading plan limits" />
        <Spinner label="Checking the server" />
        <Spinner size="lg" label="Connecting to oodi" />
      </div>
      <div className="flex items-center gap-1.5" role="status">
        <Spinner size="sm" />
        <Text variant="supporting">The text beside it says what is loading</Text>
      </div>
      <div className="flex items-center gap-1.5 self-start rounded-md bg-accent-bg p-3 text-on-accent">
        <Spinner size="sm" color="inherit" />
        <Text color="inherit">In the ink of its fill</Text>
      </div>
    </>
  );
}
