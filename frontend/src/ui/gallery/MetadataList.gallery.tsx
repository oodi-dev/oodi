import { InfoTip } from '../InfoTip';
import { MetadataItem, MetadataList } from '../MetadataList';
import { StateDot } from '../StateDot';
import { Heading, Text } from '../Text';

const Facts = ({ id, dense }: { id: string; dense?: boolean }) => (
  <MetadataList dense={dense} aria-labelledby={id}>
    <MetadataItem label="Address">
      <Text variant="code">https://studio.example.net</Text>
    </MetadataItem>
    <MetadataItem label="Tunnel">
      <span className="flex items-center gap-2">
        <StateDot shape="success" />
        Connected through relay.example.net
      </span>
      <Text as="div" color="secondary">
        Since this morning
      </Text>
    </MetadataItem>
    <MetadataItem label="Usage" controls>
      <span className="flex items-center gap-1">
        1.2M in / 84K out
        <InfoTip label="About usage">Tokens in and out.</InfoTip>
      </span>
    </MetadataItem>
    <MetadataItem label="Disk (/System/Volumes/Data)">412 GiB of 926 GiB</MetadataItem>
  </MetadataList>
);

export default function MetadataLists() {
  return (
    <>
      <Heading level={3} id="machine">
        This machine
      </Heading>
      <Facts id="machine" />
      <Heading level={3} id="narrow">
        In a narrow panel
      </Heading>
      <div className="max-w-xs">
        <Facts id="narrow" />
      </div>
      <Heading level={3} id="dense">
        Dense
      </Heading>
      <Facts id="dense" dense />
    </>
  );
}
