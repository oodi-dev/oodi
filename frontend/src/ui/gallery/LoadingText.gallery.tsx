import { Card } from '../Card';
import { LoadingText } from '../LoadingText';

export default function LoadingTexts() {
  return (
    <>
      <div>
        <LoadingText>Reconnecting…</LoadingText>
      </div>
      <LoadingText truncate className="w-20">
        Reconnecting…
      </LoadingText>
      <div>
        <LoadingText size="md">Collecting host information…</LoadingText>
      </div>
      <div>
        <LoadingText size="md" reserveSpinner loading={false}>
          Checking this browser…
        </LoadingText>
      </div>
      <div>
        <LoadingText size="md" compact>
          Reconnecting, on a narrow rail
        </LoadingText>
      </div>
      <div>
        <LoadingText loading={false}>Could not connect</LoadingText>
      </div>
      <Card className="flex h-48 items-center justify-center">
        <LoadingText size="lg">Starting the browser…</LoadingText>
      </Card>
    </>
  );
}
