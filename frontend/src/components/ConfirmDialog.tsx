import { useEffect, useId, useRef, useState } from 'react';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { CheckboxField } from './FormFields';
import { KeyHint } from './KeyHint';
import { dialogSize } from '../lib/dialogSize';
import { layerTakesEscape } from '../lib/layerEscape';
import type { ConfirmSpec } from '../lib/pageKeys';
import { describeProgram } from '../lib/workspaces';
import type { RunningProgram } from '../generated/protocol';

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
  const refuse = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();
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
  useEffect(() => {
    if (!isOpen) return;
    setOn(false);
    // After the dialog takes focus itself.
    const id = requestAnimationFrame(() => refuse.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [isOpen, title]);
  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
      role="alertdialog"
      aria-describedby={descriptionId}
      {...dialogSize('S')}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (layerTakesEscape(e)) return;
        // React bubbles portal events to the pages' handler.
        e.stopPropagation();
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key === 'Escape' || e.key === 'n') {
          e.preventDefault();
          onClose();
        } else if (e.key === 'y') {
          e.preventDefault();
          confirm();
        }
      }}
      data-page-confirm
    >
      <Layout
        header={<DialogHeader title={spec?.title ?? ''} onOpenChange={(value) => !value && onClose()} />}
        content={
          <LayoutContent padding={4}>
            <VStack gap={3} data-epic-confirm>
              <Text id={descriptionId} className="[overflow-wrap:anywhere]">
                {spec?.description}
              </Text>
              {lookup && (
                <div role="status" className="[overflow-wrap:anywhere]" data-confirm-lookup>
                  {!found && (
                    <Text type="supporting" color="secondary">
                      {lookup.pending}
                    </Text>
                  )}
                  {found && 'error' in found && <Text>Can&apos;t check what it stops: {found.error}</Text>}
                  {!!items?.length && (
                    <>
                      <Text type="label">{lookup.label}</Text>
                      <ul className="list-disc pl-5">
                        {items.map((item, i) => (
                          <li className="btm-mono" key={i}>
                            {describeProgram(item)}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              )}
              {children}
              {spec?.option && (
                <CheckboxField
                  label={spec.option.label}
                  labelTooltip={spec.option.tip}
                  size="sm"
                  value={on}
                  onChange={setOn}
                />
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider>
            <HStack gap={2} hAlign="end" vAlign="center" wrap="wrap">
              <HStack gap={3} vAlign="center" className="mr-auto max-sm:hidden">
                {!waiting && <KeyHint keys={['y']} label="confirm" />}
                <KeyHint keys={['n']} label="back" />
              </HStack>
              <Button ref={refuse} label="Back" variant="secondary" onClick={onClose} />
              <Button
                label={spec?.actionLabel ?? ''}
                variant={spec?.actionVariant ?? 'destructive'}
                isDisabled={waiting}
                onClick={confirm}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
