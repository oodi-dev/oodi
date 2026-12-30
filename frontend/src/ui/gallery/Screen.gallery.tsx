import { Ellipsis, Plus } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from '../Button';
import { Dialog, DialogBody } from '../Dialog';
import { PaneMap } from '../PaneMap';
import { Heading, Text } from '../Text';
import {
  BackButton,
  DoneButton,
  GoToButton,
  KeyRow,
  Place,
  Screen,
  ScreenBar,
  ScreenTabs,
  PaneLayout,
  type ScreenTab,
} from '../Screen';

function Split({ small = false, header = false }: { small?: boolean; header?: boolean }) {
  const [active, setActive] = useState('1');
  return (
    <PaneMap
      name={small ? 'Narrow panes' : 'Development'}
      header={header}
      layout={{
        type: 'v_split',
        id: 'b',
        ratio: small ? 0.05 : 0.5,
        left: { type: 'leaf', pane_id: '1' },
        right: {
          type: 'h_split',
          id: 'c',
          ratio: 0.5,
          top: { type: 'leaf', pane_id: '2' },
          bottom: { type: 'leaf', pane_id: '3' },
        },
      }}
      panes={[
        { id: '1', title: 'server', shape: 'done', label: 'Shell' },
        { id: '2', title: 'tests', shape: 'working', label: 'Codex working' },
        { id: '3', title: 'A long pane title that does not fit', shape: 'attention', label: 'Needs you' },
      ]}
      active={active}
      onSelect={setActive}
    />
  );
}

function Tabs({ start, needs }: { start: ScreenTab; needs: number }) {
  const [current, setCurrent] = useState(start);
  return <ScreenTabs current={current} needs={needs} onChoose={setCurrent} />;
}

export default function Screens() {
  const [goTo, setGoTo] = useState(false);
  const [ctrl, setCtrl] = useState(false);
  const [last, setLast] = useState('None yet');
  return (
    <>
      <Heading level={3}>Root pages at 320px</Heading>
      {(['Now', 'Agents', 'Work', 'Terminals', 'Find'] as const).map((start) => (
        <div key={start} className="w-80 max-w-full divide-y divide-border rounded-lg border border-border bg-surface">
          <Tabs start={start} needs={0} />
          <Tabs start={start} needs={12} />
        </div>
      ))}
      <Heading level={3}>On its side</Heading>
      <div data-preview="sideways" className="max-w-full overflow-x-auto">
        <div className="h-64 w-160 overflow-hidden rounded-lg border border-border">
          <Screen
            place={
              <Place
                title="3 things need you"
                actions={
                  <>
                    <IconButton label="New" icon={<Plus />} className="min-h-11 min-w-11" />
                    <IconButton label="More" icon={<Ellipsis />} className="min-h-11 min-w-11" />
                  </>
                }
              >
                <Text variant="supporting">2 tasks running</Text>
              </Place>
            }
            bar={<Tabs start="Now" needs={3} />}
          >
            <Heading level={4} className="p-4">
              Needs you
            </Heading>
          </Screen>
        </div>
      </div>
      <Heading level={3}>Split windows</Heading>
      <div className="flex gap-4">
        <PaneLayout
          layout={{
            type: 'h_split',
            id: 'a',
            ratio: 0.65,
            top: { type: 'leaf', pane_id: '1' },
            bottom: { type: 'leaf', pane_id: '2' },
          }}
          active="2"
        />
        <Split />
        <Split header />
        <Split small header />
      </div>
      <Heading level={3}>Inside a place</Heading>
      <div className="h-120 max-w-sm overflow-hidden rounded-lg border border-border">
        <Screen
          place={
            <Place
              id="T462"
              context="in E44 oodi - design system (shared styles)"
              title="Check the design system’s colors in every theme that oodi ships with"
              state={{ shape: 'attention', label: 'Needs you', detail: '4m' }}
            />
          }
          bar={
            <ScreenBar>
              <BackButton compact to="E44" onClick={() => {}} />
              <GoToButton quiet onClick={() => setGoTo(true)} />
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
      <Dialog title="Go to" sheet open={goTo} onClose={() => setGoTo(false)} flush>
        <DialogBody className="flex flex-col gap-3 px-3 py-3">
          <Heading level={3}>Above this</Heading>
          <Button variant="ghost" className="min-h-11" onClick={() => setGoTo(false)}>
            E44 oodi - design system
          </Button>
          <Heading level={3}>Also in this epic</Heading>
          <Button variant="ghost" className="min-h-11" onClick={() => setGoTo(false)}>
            T465 Check the new colors
          </Button>
        </DialogBody>
        <ScreenTabs needs={3} onChoose={() => setGoTo(false)} />
      </Dialog>
      <Heading level={3}>A session without a task</Heading>
      <div className="max-w-sm">
        <Place
          context="Not part of a task"
          title="Session homelab, window main"
          state={{ shape: 'done', label: 'Shell' }}
        />
        <ScreenBar>
          <BackButton compact to="settings-notification-delivery-investigation" onClick={() => {}} />
          <GoToButton quiet onClick={() => setGoTo(true)} />
          <Button size="lg" className="min-h-11 min-w-20">
            Type
          </Button>
        </ScreenBar>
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
