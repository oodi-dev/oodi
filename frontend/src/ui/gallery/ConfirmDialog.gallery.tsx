import { useState } from 'react';
import { Button } from '../Button';
import { ConfirmDialog } from '../Dialog';
import { KeyHint } from '../KeyHint';
import { Text } from '../Text';

export default function ConfirmDialogs() {
  const [open, setOpen] = useState<'kill' | 'update' | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState('Nothing happened yet');
  const close = () => {
    setOpen(null);
    setLoading(false);
  };
  return (
    <>
      <Text as="p">Focus starts on Cancel, and a press outside doesn&apos;t close it, except for Update.</Text>
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" onClick={() => setOpen('kill')}>
          Kill pane
        </Button>
        <Button onClick={() => setOpen('update')}>Update</Button>
      </div>
      <Text as="p" role="status">
        {result}
      </Text>
      <ConfirmDialog
        open={open === 'kill'}
        title="Kill pane?"
        description="The program in it ends."
        action="Kill pane"
        hints={<KeyHint keys={['esc']} label="cancel" />}
        onClose={close}
        onConfirm={() => {
          setResult('Pane killed');
          close();
        }}
      />
      <ConfirmDialog
        open={open === 'update'}
        title="Update oodi?"
        description="It restarts, and your sessions stay."
        action="Update"
        harmless
        dismissible
        loading={loading}
        onClose={close}
        onConfirm={() => setLoading(true)}
      >
        <Text variant="supporting">Its button stays busy until you cancel.</Text>
      </ConfirmDialog>
    </>
  );
}
