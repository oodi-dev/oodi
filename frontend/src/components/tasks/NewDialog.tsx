import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Layout, LayoutHeader, VStack } from '@astryxdesign/core/Layout';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { dialogSize, useAlertWidth } from '../../lib/dialogSize';
import { layerTakesEscape } from '../../lib/layerEscape';
import { NARROW_QUERY } from '../../lib/touch';
import { NEW_KINDS, NEW_LABELS, type NewKind, type NewRequest } from '../../lib/newItem';
import type { ClientMessage } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { NewTaskForm } from './NewTaskDialog';
import { NewEpicForm } from './NewEpicForm';
import { NewWorkspaceForm } from './NewWorkspaceForm';

const TAB_LABELS: Record<NewKind, string> = { task: 'Task', epic: 'Epic', workspace: 'Workspace' };

interface Props {
  /** What to open on, while open; else null. */
  opened: NewRequest | null;
  onClose: () => void;
  request: (msg: ClientMessage) => Promise<string | null>;
  /** A task was created or saved as a draft. */
  onTaskCreated: () => void;
  onEpicCreated: (id: number) => void;
  onWorkspaceCreated: (id: number) => void;
}

/** Counts changes of the member this page is signed in as, which a reconnect can bring without a reload. */
function useAccountChanges(): number {
  const me = useStore((s) => s.teamMe);
  const id = me && (me.id ?? 'token');
  const [known, setKnown] = useState(id);
  const [changes, setChanges] = useState(0);
  if (id && id !== known) {
    setKnown(id);
    if (known) setChanges((n) => n + 1);
  }
  return changes;
}

/**
 * The one way to create tasks, epics, and workspaces: a form for each, behind
 * a switch. The forms stay mounted, open or not, so each keeps unfinished
 * input through switching, dismissal, and navigation. Another account starts over.
 */
export function NewDialog(props: Props) {
  return <NewForms key={useAccountChanges()} {...props} />;
}

function NewForms({ opened, onClose, request, onTaskCreated, onEpicCreated, onWorkspaceCreated }: Props) {
  const isOpen = opened !== null;
  const [shown, setShown] = useState<NewKind>('task');
  // What it opened with, kept while it closes.
  const [start, setStart] = useState<NewRequest>({ kind: 'task' });
  // Set while rendering, so the forms open on it.
  const [last, setLast] = useState<NewRequest | null>(null);
  // Each opening, so a form's success from an earlier one doesn't close or navigate this one.
  const [session, setSession] = useState(0);
  if (opened !== last) {
    setLast(opened);
    if (opened) {
      setShown(opened.kind);
      setStart(opened);
      setSession((n) => n + 1);
    }
  }
  const live = useRef<number | null>(null);
  useLayoutEffect(() => {
    live.current = isOpen ? session : null;
    return () => {
      live.current = null;
    };
  }, [isOpen, session]);
  const narrow = useMediaQuery(NARROW_QUERY);

  // Forms submitting, which keep it open.
  const [busy, setBusy] = useState<ReadonlySet<NewKind>>(new Set());
  const onBusy = useMemo(() => {
    const change = (form: NewKind) => (value: boolean) =>
      setBusy((prev) => {
        if (prev.has(form) === value) return prev;
        const next = new Set(prev);
        if (value) next.add(form);
        else next.delete(form);
        return next;
      });
    return { task: change('task'), epic: change('epic'), workspace: change('workspace') };
  }, []);
  // Resets a form once confirmed, in the opening that asked.
  const [discarding, setDiscarding] = useState<{ form: NewKind; session: number; run: () => void } | null>(null);
  const askDiscard = (form: NewKind) => (run: () => void) => setDiscarding({ form, session, run });
  const confirming = isOpen && discarding?.session === session ? discarding : null;
  const alertWidth = useAlertWidth();
  // Dismissal: the close button, Escape, a click outside. The forms keep their input.
  const close = () => {
    if (busy.size === 0) onClose();
  };
  // Success closes the opening the form was submitted in, if it's still open.
  const created = useMemo(() => {
    const mine = session;
    const done =
      <T extends unknown[]>(then: (...args: T) => void) =>
      (...args: T) => {
        if (live.current !== mine) return;
        onClose();
        then(...args);
      };
    return {
      task: done(onTaskCreated),
      epic: done(onEpicCreated),
      workspace: done(onWorkspaceCreated),
    };
  }, [session, onClose, onTaskCreated, onEpicCreated, onWorkspaceCreated]);

  const panel = (form: NewKind, content: React.ReactNode) => (
    <VStack
      id={`new-${form}`}
      role="tabpanel"
      aria-label={TAB_LABELS[form]}
      data-new-form={form}
      className={shown === form ? 'h-full min-h-0' : 'hidden'}
    >
      {content}
    </VStack>
  );

  const formProps = (form: NewKind) => ({
    isOpen,
    opening: session,
    isActive: shown === form,
    isRequested: start.kind === form,
    onBusyChange: onBusy[form],
    onDiscard: askDiscard(form),
  });

  const dialog = (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(value) => {
        if (!value) close();
      }}
      purpose="info"
      // A fixed height, so switching forms doesn't resize it.
      {...dialogSize('L', { fixed: true, fullscreen: narrow })}
      data-new-dialog={shown}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (layerTakesEscape(e)) return;
        // React bubbles portal events to the pages' handler.
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
      }}
    >
      <Layout
        header={
          <DialogHeader title={NEW_LABELS[shown]} hasDivider={false} onOpenChange={(value) => !value && close()} />
        }
        content={
          <Layout
            header={
              <LayoutHeader paddingBlockEnd={0}>
                <TabList
                  value={shown}
                  // The form submitting stays shown until its request settles.
                  onChange={(value) => busy.size === 0 && setShown(value as NewKind)}
                  role="tablist"
                  hasDivider
                  isFullBleed
                >
                  {NEW_KINDS.map((form) => (
                    <Tab key={form} value={form} label={TAB_LABELS[form]} panelId={`new-${form}`} />
                  ))}
                </TabList>
              </LayoutHeader>
            }
            content={
              <>
                {panel(
                  'task',
                  <NewTaskForm
                    {...formProps('task')}
                    request={request}
                    epic={start.epic ?? null}
                    fromReport={start.fromReport}
                    onDone={created.task}
                  />,
                )}
                {panel('epic', <NewEpicForm {...formProps('epic')} repo={start.repo ?? ''} onCreated={created.epic} />)}
                {panel(
                  'workspace',
                  <NewWorkspaceForm
                    {...formProps('workspace')}
                    repo={start.repo ?? ''}
                    onCreated={created.workspace}
                  />,
                )}
              </>
            }
          />
        }
      />
    </Dialog>
  );
  return (
    <>
      {dialog}
      <AlertDialog
        isOpen={confirming !== null}
        onOpenChange={(open) => !open && setDiscarding(null)}
        width={alertWidth}
        title={`Discard this ${confirming?.form ?? shown}?`}
        description={`What you entered in the ${TAB_LABELS[confirming?.form ?? shown]} form will be lost. The other forms stay as they are.`}
        cancelLabel="Keep editing"
        actionLabel="Discard"
        onAction={() => {
          setDiscarding(null);
          confirming?.run();
        }}
        onKeyDown={(e: React.KeyboardEvent) => {
          if (layerTakesEscape(e)) return;
          // The pages' handler is an ancestor.
          e.stopPropagation();
          if (e.key === 'Escape') {
            e.preventDefault();
            setDiscarding(null);
          }
        }}
      />
    </>
  );
}
