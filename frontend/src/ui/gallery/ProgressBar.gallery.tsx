import { ProgressBar } from '../ProgressBar';
import { Text } from '../Text';

export default function ProgressBars() {
  return (
    <div className="grid max-w-md gap-5">
      <ProgressBar label="Uploading" value={0} />
      <ProgressBar label="Five hours" value={24.5} formatValue={(value) => `${value}% used`} />
      <ProgressBar label="CPU" value={12} variant="success" />
      <ProgressBar label="Memory" value={75} variant="warning" />
      <ProgressBar label="Disk" value={100} variant="error" />
      <div className="grid max-w-36 gap-3">
        <ProgressBar label="Starting" value={0.1} />
        <ProgressBar label="Finishing" value={99.99} />
      </div>
      <div className="grid gap-1">
        <Text>Indexing · 3 of 4 files</Text>
        <ProgressBar label="Indexing" hideLabel value={75} />
      </div>
    </div>
  );
}
