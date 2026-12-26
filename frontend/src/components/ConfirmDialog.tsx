import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RunningProgram } from '../generated/protocol';
import { confirmKeys } from '../lib/confirmKeys';
import type { ConfirmSpec } from '../lib/pageKeys';
import { describeProgram } from '../lib/workspaces';
import { Checkbox } from '../ui/Checkbox';
import { ConfirmDialog as Dialog } from '../ui/Dialog';
import { KeyHint } from '../ui/KeyHint';
import { Text } from '../ui/Text';

/**
 * The pages' confirmation: `y` confirms, `n` and `esc` refuse, and
 * focus starts on refusing, so Enter is safe. `option` adds a checkbox, whose
 * value `onConfirm` gets; `lookup` holds confirming until the programs it found
 * are shown, which `onConfirm` gets too.
 */
export function ConfirmDialog({
  spec,
  children,
  onConfirm,
  onClose,
}: {
  children?: React.ReactNode;
  /** Open while set. */
  spec: Omit<ConfirmSpec, 'subject'> | null;
  onConfirm: (option: boolean, programs?: RunningProgram[]) => void;
  onClose: () => void;
}) {
  const [on, setOn] = useState(false);
  const isOpen = spec !== null;
  const title = spec?.title;
  const lookup = spec?.lookup;
  const load = useRef(lookup?.load);
  load.current = lookup?.load;
  const [found, setFound] = useState<{ items: RunningProgram[] } | { error: string } | null>(null);
  const items = found && 'items' in found ? found.items : null;
  const waiting = (!!lookup && !items) || (!!spec?.option?.required && !on);
  const confirm = () => {
    if (spec && !waiting) onConfirm(on, items ?? undefined);
  };
  useEffect(() => {
    if (!isOpen || !load.current) return;
    let current = true;
    load.current().then(
      (items) => current && setFound({ items }),
      (error: unknown) => current && setFound({ error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      current = false;
      setFound(null);
    };
  }, [isOpen, title]);
  // Before it shows: the last consent must not count for a moment.
  useLayoutEffect(() => {
    if (isOpen) setOn(false);
  }, [isOpen, title]);
  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      onConfirm={confirm}
      title={title ?? ''}
      description={spec?.description}
      action={spec?.actionLabel ?? ''}
      cancel="Back"
      harmless={spec?.actionVariant === 'primary'}
      disabled={waiting}
      dismissible
      hints={
        <>
          {!waiting && <KeyHint keys={['y']} label="confirm" />}
          <KeyHint keys={['n']} label="back" />
        </>
      }
      onKeyDown={(e) => confirmKeys(e, confirm, onClose)}
    >
      {lookup && (
        <div role="status" data-confirm-lookup>
          {!found && <Text variant="supporting">{lookup.pending}</Text>}
          {found && 'error' in found && <Text>Can&apos;t check what it stops: {found.error}</Text>}
          {!!items?.length && (
            <>
              <Text variant="label">{lookup.label}</Text>
              <ul className="list-disc pl-5">
                {items.map((item, i) => (
                  <li key={i}>
                    <Text mono>{describeProgram(item)}</Text>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {children}
      {spec?.option && <Checkbox label={spec.option.label} tip={spec.option.tip} checked={on} onChange={setOn} />}
    </Dialog>
  );
}
