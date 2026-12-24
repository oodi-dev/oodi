import { Box, X } from 'lucide-react';
import { Bar, TitleBar } from '../Bar';
import { IconButton } from '../Button';
import { Heading, Text } from '../Text';

export default function Bars() {
  return (
    <>
      <div className="flex flex-col gap-10 bg-body">
        <Bar edge="top" className="flex items-center gap-2 px-2">
          <Text className="flex-1">Over the page</Text>
          <IconButton size="sm" label="Multipass" icon={<Box />} />
        </Bar>
        <Bar edge="bottom" className="px-2 py-1">
          <Text>Under the page</Text>
        </Bar>
      </div>
      <Heading level={3}>Over a pane</Heading>
      <div className="grid grid-cols-2">
        {[false, true].map((active) => (
          <TitleBar key={String(active)} active={active}>
            <Text lines={1} className="flex-1">
              {active ? '1 · claude' : '0 · fish'}
            </Text>
            <Text color="secondary" className="@max-3xs:hidden">
              ~/repos
            </Text>
            <IconButton size="sm" label={`Close pane ${active ? 1 : 0}`} icon={<X />} />
          </TitleBar>
        ))}
      </div>
    </>
  );
}
