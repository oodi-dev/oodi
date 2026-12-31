import { useState } from 'react';
import { AlertSign } from '../Badge';
import { Button } from '../Button';
import { InfoTip } from '../InfoTip';
import { Text } from '../Text';
import { UsageBar } from '../UsageBar';

const cores = (value: number) => value.toFixed(1);

export default function UsageBars() {
  const [selected, setSelected] = useState(3.4);
  return (
    <div className="grid gap-6">
      <UsageBar
        title="CPU"
        used={cores(selected + 2.1 + 0.8)}
        of="16 cores"
        total={16}
        parts={[
          { kind: 'selected', label: 'build', value: selected },
          { kind: 'other', label: 'Other panes', value: 2.1 },
          { kind: 'outside', label: 'Outside panes', value: 0.8 },
        ]}
        format={cores}
        aside={<Text variant="supporting">Aside</Text>}
        note={
          <Text variant="supporting" color="warning" className="flex items-center gap-1">
            <AlertSign alert="warning" />
            Note
          </Text>
        }
        tip={<InfoTip label="About CPU">Dots that change turn over.</InfoTip>}
      />
      <Button className="w-fit" onClick={() => setSelected((was) => (was === 3.4 ? 7.2 : 3.4))}>
        Change the reading
      </Button>
      <UsageBar
        title="Nothing selected"
        used="0.1"
        of="16 cores"
        total={16}
        parts={[
          { kind: 'other', label: 'Panes', value: 0.1 },
          { kind: 'outside', label: 'Outside panes', value: 0 },
        ]}
        format={cores}
      />
      <UsageBar
        title="More than there is"
        used="20.0"
        of="16 cores"
        total={16}
        parts={[
          { kind: 'selected', label: 'a-session-with-a-very-long-name', value: 6 },
          { kind: 'other', label: 'Other panes', value: 6 },
          { kind: 'outside', label: 'Outside panes', value: 8 },
        ]}
        format={cores}
      />
    </div>
  );
}
