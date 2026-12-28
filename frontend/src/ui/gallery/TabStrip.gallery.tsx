import { useState } from 'react';
import { StateDot } from '../StateDot';
import { StripTab, TabStrip } from '../TabStrip';
import { Heading } from '../Text';
import { States } from './States';

const WINDOWS = ['server', 'logs', 'deploy', 'notes', 'editor', 'a longer window name', 'tests', 'shell'];

export default function TabStrips() {
  const [current, setCurrent] = useState('logs');
  return (
    <>
      {[false, true].map((soft) => (
        <States key={String(soft)} states={['rest', 'hover', 'focus', 'pressed']}>
          {(state) => (
            <TabStrip
              soft={soft}
              label={`Windows, ${soft ? 'fill' : 'line'}, ${state}`}
              value="other"
              onChange={() => {}}
            >
              <StripTab value="server" label="0 · server" />
              <StripTab value="other" label="1 · logs" />
            </TabStrip>
          )}
        </States>
      ))}
      <Heading level={3}>Soft fill with status indicators</Heading>
      <TabStrip label="Windows with states" soft value={current} onChange={setCurrent}>
        <StripTab value="server" label="0 · server" end={<StateDot shape="attention" label="blocked" />} />
        <StripTab value="logs" label="1 · logs" end={<StateDot shape="done" label="idle" />} />
      </TabStrip>
      <Heading level={3}>More than fit</Heading>
      <TabStrip label="Many windows" soft maxWidth={320} value={current} onChange={setCurrent}>
        {WINDOWS.map((name, i) => (
          <StripTab key={name} value={name} label={`${i} · ${name}`} />
        ))}
      </TabStrip>
    </>
  );
}
