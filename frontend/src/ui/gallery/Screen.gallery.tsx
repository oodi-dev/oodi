import { useState } from 'react';
import { Button } from '../Button';
import { Heading, Text } from '../Text';
import { BackButton, DoneButton, KeyRow, Place, Screen, ScreenBar } from '../Screen';

export default function Screens() {
  const [ctrl, setCtrl] = useState(false);
  const [last, setLast] = useState('None yet');
  return (
    <>
      <div className="h-120 max-w-sm overflow-hidden rounded-lg border border-border">
        <Screen
          place={
            <Place
              id="T462"
              context="in E44 oodi - design system (replace Astryx)"
              title="Check the design system’s colors in every theme that oodi ships with"
              state={{ shape: 'attention', label: 'Needs you', detail: '4m' }}
            />
          }
          bar={
            <ScreenBar>
              <BackButton to="E44" onClick={() => {}} />
              <Button size="lg" className="min-h-11">
                Open chat
              </Button>
            </ScreenBar>
          }
        >
          <Text as="p" className="p-4">
            The content scrolls between the two.
          </Text>
        </Screen>
      </div>
      <Heading level={3}>A session without a task</Heading>
      <div className="max-w-sm">
        <Place
          context="Not part of a task"
          title="Session homelab, window main"
          state={{ shape: 'done', label: 'Shell' }}
        />
      </div>
      <Heading level={3}>While typing in a terminal</Heading>
      <div className="max-w-sm rounded-lg border border-border">
        <KeyRow
          ctrl={ctrl}
          onCtrlChange={setCtrl}
          onKey={(key) => {
            setLast(ctrl ? `Ctrl+${key.toUpperCase()}` : key);
            setCtrl(false);
          }}
        />
      </div>
      <Text variant="supporting">Last key: {last}</Text>
      <Heading level={3}>While typing in a field</Heading>
      <DoneButton />
    </>
  );
}
