import { Card } from '../Card';
import { LoadingText } from '../LoadingText';

export default function LoadingTexts() {
  return (
    <>
      <LoadingText>Reconnecting…</LoadingText>
      <LoadingText truncate className="w-20">
        Reconnecting…
      </LoadingText>
      <LoadingText size="md">Collecting host information…</LoadingText>
      <div>
        <LoadingText size="md" compact>
          Reconnecting, on a narrow rail
        </LoadingText>
      </div>
      <LoadingText loading={false}>Could not connect</LoadingText>
      <Card className="flex h-48 items-center justify-center">
        <LoadingText size="lg">Starting the browser…</LoadingText>
      </Card>
    </>
  );
}
