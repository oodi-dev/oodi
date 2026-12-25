import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLevel } from '../../hooks/useLevel';
import type { NewRequest } from '../../lib/newItem';
import { epicPath, workspacePath } from '../../lib/views';
import type { ControlRequest } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { NewDialog } from '../tasks/NewDialog';
import { useLeave } from './usePageActions';

/** New task, over any place of a phone. Kept as a phone turns, so its forms are too. */
export function PhoneNew({ phone, request }: { phone: boolean; request: ControlRequest }) {
  const navigate = useNavigate();
  const [creating, setCreating] = useState<NewRequest | null>(null);
  const [used, setUsed] = useState(false);
  const close = useCallback(() => setCreating(null), []);
  useLevel('new', close, !!creating);
  const requested = useStore((s) => s.newRequested);
  useEffect(() => {
    if (!phone || !requested) return;
    useStore.getState().setNewRequested(null);
    setCreating(requested);
    setUsed(true);
  }, [phone, requested]);
  // To the overview from More, which lists it.
  const leave = useLeave('/');
  if (!used) return null;
  return (
    <NewDialog
      opened={creating}
      onClose={close}
      request={request}
      onTaskCreated={leave}
      onEpicCreated={(id) => navigate(epicPath(id))}
      onWorkspaceCreated={(id) => navigate(workspacePath(id))}
    />
  );
}
