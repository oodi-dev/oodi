import { CopyButton } from '../CopyButton';
import { Text } from '../Text';

export default function CopyButtons() {
  return (
    <>
      <div className="flex items-center gap-1">
        <Text variant="code" className="wrap-anywhere">
          https://studio.example.net
        </Text>
        <CopyButton text="https://studio.example.net" label="Copy address" size="sm" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <CopyButton text="oodi connect-enroll" label="Copy command" showLabel />
        <CopyButton text="" disabled label="Copy preview" />
        <CopyButton text="oodi connect-enroll" label="Copy link" showLabel variant="primary" />
        <CopyButton text={() => Promise.resolve('One-time code')} label="Copy new code" showLabel />
      </div>
    </>
  );
}
