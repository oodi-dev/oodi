import { useEffect, useState } from 'react';
import { Button } from '@/ui/Button';
import { Dialog } from '@/ui/Dialog';
import { TextInput } from '@/ui/Field';
import { Banner } from '@/ui/Banner';
import { isComposing } from '@/ui/keys';

interface CreateEntryModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (name: string) => Promise<void>;
}

export function CreateEntryModal({ open, onOpenChange, onCreate }: CreateEntryModalProps) {
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName('');
    setCreating(false);
    setError(null);
  }, [open]);

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    setError(null);
    try {
      await onCreate(trimmed);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Create failed');
    } finally {
      setCreating(false);
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!creating) onOpenChange(nextOpen);
  };

  return (
    <Dialog
      open={open}
      onClose={() => handleOpenChange(false)}
      closedBy="closerequest"
      size="S"
      title="New file or folder"
      footer={
        <>
          <Button onClick={() => handleOpenChange(false)} disabled={creating}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void create()} loading={creating} disabled={!name.trim()}>
            Create
          </Button>
        </>
      }
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="flex flex-col gap-3">
        <TextInput
          label="Name"
          description="Use / for nested paths. End with / for a folder."
          value={name}
          onChange={setName}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isComposing(event.nativeEvent)) {
              event.preventDefault();
              void create();
            }
          }}
          autoFocus
          disabled={creating}
        />
        {error && <Banner role="alert" status="error" title={error} />}
      </div>
    </Dialog>
  );
}
