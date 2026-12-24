import { useState } from 'react';
import { MetadataItem, MetadataList } from '../MetadataList';
import { Text } from '../Text';
import { Timestamp } from '../Timestamp';

const HOUR = 3600;

export default function Timestamps() {
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  return (
    <>
      <MetadataList aria-label="Times">
        <MetadataItem label="Now">
          <Timestamp value={now} />
        </MetadataItem>
        <MetadataItem label="This week">
          <Timestamp value={now - 3 * HOUR} />
        </MetadataItem>
        <MetadataItem label="Before">
          <Timestamp value={now - 400 * 24 * HOUR} />
        </MetadataItem>
        <MetadataItem label="Relative">
          <Timestamp value={now + HOUR} format="relative" />
        </MetadataItem>
        <MetadataItem label="Date">
          <Timestamp value={now - 40 * 24 * HOUR} format="date" />
        </MetadataItem>
      </MetadataList>
      <Text variant="supporting">
        Added <Timestamp value={now - 40 * 24 * HOUR} format="date" /> · last used <Timestamp value={now - 5 * HOUR} />
      </Text>
    </>
  );
}
