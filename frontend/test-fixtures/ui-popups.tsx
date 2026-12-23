// Popups and dialogs of `src/ui/` and Astryx in each other, for `ui-popups-browser-test.ts`.
import { Button as AstryxButton } from '@astryxdesign/core/Button';
import { Dialog as AstryxDialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { InfoTip as AstryxInfoTip } from '@astryxdesign/core/InfoTip';
import { Popover as AstryxPopover } from '@astryxdesign/core/Popover';
import { Selector as AstryxSelector } from '@astryxdesign/core/Selector';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { OodiTheme } from '../src/components/OodiTheme';
import { Button } from '../src/ui/Button';
import { ConfirmDialog, Dialog } from '../src/ui/Dialog';
import { TextInput } from '../src/ui/Field';
import { InfoTip } from '../src/ui/InfoTip';
import { ContextMenu, Menu, MenuItem } from '../src/ui/Menu';
import { Popover } from '../src/ui/Popover';
import { Selector } from '../src/ui/Selector';

const LETTERS = ['Alpha', 'Beta', 'Gamma'].map((label) => ({ value: label, label }));
const MANY = Array.from({ length: 60 }, (_, i) => ({ value: `Row ${i + 1}`, label: `Row ${i + 1}` }));

type Lib = 'oodi' | 'Astryx';

/** What opens in any place: each kind of popup from both libraries, and a dialog of each. */
function Controls({ depth }: { depth: number }) {
  const [picked, setPicked] = useState('nothing');
  const [ours, setOurs] = useState('Alpha');
  const [found, setFound] = useState('Row 1');
  const [theirs, setTheirs] = useState('Alpha');
  const [text, setText] = useState('');
  const [open, setOpen] = useState<Lib | 'confirm' | null>(null);
  const close = () => setOpen(null);
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'end' }}>
      <output aria-label={`Picked ${depth}`}>{picked}</output>
      <Menu label="Menu" trigger={<Button tooltip="Opens a menu">Menu</Button>}>
        <MenuItem onClick={() => setPicked('Rename')}>Rename</MenuItem>
        <MenuItem onClick={() => setPicked('Remove')}>Remove</MenuItem>
        <MenuItem onClick={() => setOpen('oodi')}>Open oodi dialog</MenuItem>
        <MenuItem onClick={() => setOpen('Astryx')}>Open Astryx dialog</MenuItem>
        <MenuItem onClick={() => setOpen('confirm')}>Confirm</MenuItem>
      </Menu>
      <Selector label="Letter" options={LETTERS} value={ours} onChange={(v) => (setOurs(v), setPicked(v))} />
      <Selector label="Row" search options={MANY} value={found} onChange={(v) => (setFound(v), setPicked(v))} />
      <Popover label="Details" trigger={<Button>Details</Button>} className="w-80">
        <TextInput label="Name" value={text} onChange={setText} />
        <Selector label="Inner letter" options={LETTERS} value={ours} onChange={(v) => (setOurs(v), setPicked(v))} />
      </Popover>
      <InfoTip label="About letters">Letters are in order.</InfoTip>
      <ContextMenu
        label="Area"
        items={
          <>
            <MenuItem onClick={() => setPicked('Area')}>Pick area</MenuItem>
            <MenuItem onClick={() => setOpen('oodi')}>Open oodi dialog</MenuItem>
          </>
        }
      >
        <button type="button">Area</button>
      </ContextMenu>

      <DropdownMenu
        button={{ label: 'Astryx menu' }}
        items={[
          { label: 'Astryx rename', onClick: () => setPicked('Astryx rename') },
          { label: 'Open oodi dialog', onClick: () => setOpen('oodi') },
        ]}
      />
      <AstryxSelector
        label="Astryx letter"
        options={LETTERS}
        value={theirs}
        onChange={(v: string | null) => (setTheirs(v!), setPicked(`Astryx ${v}`))}
      />
      <AstryxPopover label="Astryx details" content={<TextInput label="Astryx name" value={text} onChange={setText} />}>
        <AstryxButton label="Astryx details" />
      </AstryxPopover>
      <AstryxInfoTip label="About Astryx" content="Astryx explains." />

      <Button onClick={() => setOpen('oodi')}>oodi dialog</Button>
      <Button onClick={() => setOpen('Astryx')}>Astryx dialog</Button>
      {depth < 2 && (
        <>
          <Dialog open={open === 'oodi'} onClose={close} title={`oodi ${depth + 1}`} size="S">
            <Controls depth={depth + 1} />
          </Dialog>
          <AstryxDialog isOpen={open === 'Astryx'} onOpenChange={close} width={420}>
            <DialogHeader title={`Astryx ${depth + 1}`} onOpenChange={close} />
            <Controls depth={depth + 1} />
          </AstryxDialog>
          <ConfirmDialog
            open={open === 'confirm'}
            title="Sure?"
            description="It is only a test."
            action="Do it"
            onClose={close}
            onConfirm={() => (setPicked('confirmed'), close())}
          />
        </>
      )}
    </div>
  );
}

/** A form that never closes when asked, as while its request runs. It keeps what is in it. */
function Stubborn() {
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(0);
  const [busy, setBusy] = useState(false);
  // For what happens while a popup has the pointer.
  Object.assign(window, { leave: () => setOpen(false), setBusy });
  return (
    <>
      <Button onClick={() => setOpen(true)}>Stubborn</Button>
      <Dialog
        open={open}
        onClose={() => setAsked((asked) => asked + 1)}
        title="Stubborn"
        closedBy="closerequest"
        fullscreen
        keepMounted
      >
        <output aria-label="Asked">{asked}</output>
        <Draft />
        <Selector label="Letter" options={LETTERS} value="Alpha" onChange={() => {}} />
        <Selector label="Row" search options={MANY} value="Row 1" onChange={() => {}} />
        <Menu label="Menu" trigger={<Button disabled={busy}>Menu</Button>}>
          {MANY.map(({ label }) => (
            <MenuItem key={label}>{label}</MenuItem>
          ))}
        </Menu>
        <Button onClick={() => setOpen(false)}>Leave</Button>
      </Dialog>
    </>
  );
}

function Draft() {
  const [text, setText] = useState('');
  return <TextInput label="Task" value={text} onChange={setText} autoFocus />;
}

/** A dialog that handles Escape itself, as the New dialog does. */
function OwnKeys() {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Own keys</Button>
      <Dialog
        open={open}
        onClose={close}
        title="Own keys"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          close();
        }}
      >
        <TextInput label="Title" value="" onChange={() => {}} autoFocus />
        <AstryxInfoTip label="About keys" content="Astryx explains." />
        <InfoTip label="About everything">{'A long explanation that has much to say. '.repeat(60)}</InfoTip>
        {/* Opens below, clear of Astryx's tip. */}
        <Menu label="Short" trigger={<Button>Short</Button>}>
          <MenuItem>One</MenuItem>
        </Menu>
      </Dialog>
    </>
  );
}

/** What a phone's notch could cover. */
function Edges() {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ marginLeft: 'var(--safe-left)' }}>
      <Popover label="Edge" trigger={<Button>Edge</Button>} className="w-80">
        <TextInput label="At the edge" value="" onChange={() => {}} />
      </Popover>
      <Button onClick={() => setOpen(true)}>Large</Button>
      <Dialog open={open} onClose={() => setOpen(false)} size="L" title="Large" footer={<Button>Done</Button>}>
        <div style={{ height: 2000 }} />
      </Dialog>
    </div>
  );
}

const host = document.createElement('div');
host.id = 'popups-fixture';
Object.assign(host.style, {
  position: 'fixed',
  inset: '60px 0 auto',
  padding: '8px',
  background: 'var(--color-background-body)',
  zIndex: '50',
});
document.body.append(host);
createRoot(host).render(
  <OodiTheme>
    <Controls depth={0} />
    <Stubborn />
    <OwnKeys />
    <Edges />
  </OodiTheme>,
);
