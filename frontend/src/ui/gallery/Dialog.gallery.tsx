import { useState } from 'react';
import type { DialogSize } from '../../lib/dialogSize';
import { Button } from '../Button';
import { ConfirmDialog, Dialog } from '../Dialog';
import { TextInput } from '../Field';
import { InfoTip } from '../InfoTip';
import { Menu, MenuItem } from '../Menu';
import { Popover } from '../Popover';
import { Selector } from '../Selector';
import { Heading, Text } from '../Text';

const SIZES: DialogSize[] = ['S', 'M', 'L', 'XL'];
const BRANCHES = ['main', 'design-system', 'release'].map((value) => ({ value, label: value }));

export default function Dialogs() {
  const [size, setSize] = useState<DialogSize | null>(null);
  return (
    <>
      <Text as="p">
        Sizes come from `lib/dialogSize.ts`. L and XL are a phone&apos;s place, with Back at the bottom.
      </Text>
      <div className="flex flex-wrap gap-2">
        {SIZES.map((value) => (
          <Button key={value} onClick={() => setSize(value)}>
            {`Size ${value}`}
          </Button>
        ))}
      </div>
      {size && (
        <Dialog
          open
          size={size}
          onClose={() => setSize(null)}
          title={`A dialog in size ${size}`}
          subtitle="A press outside closes it"
          footer={<Button onClick={() => setSize(null)}>Done</Button>}
        >
          Its height is that of its content, unless it is fixed.
        </Dialog>
      )}
      <Preview />
      <Heading level={3}>A form with popups, and a dialog over it</Heading>
      <Form />
    </>
  );
}

function Form() {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [name, setName] = useState('');
  const [branch, setBranch] = useState('main');
  const close = () => (name ? setAsking(true) : setOpen(false));
  return (
    <div>
      <Button onClick={() => setOpen(true)}>New task</Button>
      <Dialog
        open={open}
        onClose={close}
        closedBy="closerequest"
        title="New task"
        actions={<InfoTip label="About tasks">A task runs in a worktree of its own.</InfoTip>}
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" onClick={() => setOpen(false)}>
              Create
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <TextInput
            label="Name"
            value={name}
            onChange={setName}
            autoFocus
            description="With one, closing asks first."
          />
          <Selector label="Base branch" options={BRANCHES} value={branch} onChange={setBranch} />
          <div className="flex gap-2">
            <Menu label="Templates" trigger={<Button>Templates</Button>}>
              <MenuItem onClick={() => setName('Fix a bug')}>Fix a bug</MenuItem>
              <MenuItem destructive onClick={() => setAsking(true)}>
                Discard…
              </MenuItem>
            </Menu>
            <Popover label="Limits" trigger={<Button>Limits</Button>}>
              <Text>Two of five agents run.</Text>
            </Popover>
          </div>
        </div>
      </Dialog>
      <ConfirmDialog
        open={asking}
        title="Discard task?"
        description="Its text is lost."
        action="Discard task"
        onClose={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          setOpen(false);
          setName('');
        }}
      />
    </div>
  );
}

function Preview() {
  const [open, setOpen] = useState(false);
  const [large, setLarge] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Preview</Button>
      <Dialog
        open={open}
        title="Preview"
        clearBackdrop
        fullscreen={large ? 'always' : false}
        onClose={() => (large ? setLarge(false) : setOpen(false))}
        onCloseButton={() => setOpen(false)}
      >
        <Button onClick={() => setLarge(!large)}>{large ? 'Shrink' : 'Fill screen'}</Button>
      </Dialog>
    </>
  );
}
