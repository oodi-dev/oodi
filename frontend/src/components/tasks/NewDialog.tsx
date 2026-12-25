import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLevel } from '../../hooks/useLevel';
import { FORM_LABELS, NEW_KINDS, NEW_LABELS, type NewKind, type NewRequest } from '../../lib/newItem';
import type { ControlRequest } from '../../protocol/messages';
import { ConfirmDialog, Dialog } from '../../ui/Dialog';
import { Tab, TabList, TabPanel, Tabs } from '../../ui/Tabs';
import { NewTaskForm } from './NewTaskDialog';
import { NewEpicForm } from './NewEpicForm';
import { NewWorkspaceForm } from './NewWorkspaceForm';

interface Props {
  /** What to open on, while open; else null. */
  opened: NewRequest | null;
  onClose: () => void;
  request: ControlRequest;
  /** A task was created or saved as a draft. */
  onTaskCreated: () => void;
  onEpicCreated: (id: number) => void;
  onWorkspaceCreated: (id: number) => void;
}

/**
 * The one way to create tasks, epics, and workspaces: a form for each, behind
 * a switch. The forms stay mounted, open or not, so each keeps unfinished
 * input through switching, dismissal, and navigation. Another account starts over.
 */
export function NewDialog({ opened, onClose, request, onTaskCreated, onEpicCreated, onWorkspaceCreated }: Props) {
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
  // Dismissal: the close button, Escape, a click outside. The forms keep their input.
  const close = () => {
    if (busy.size === 0) onClose();
  };
  useLevel('new', () => (confirming ? setDiscarding(null) : close()), isOpen);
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

  const formProps = (form: NewKind) => ({
    isOpen,
    opening: session,
    isActive: shown === form,
    isRequested: start.kind === form,
    onBusyChange: onBusy[form],
    onDiscard: askDiscard(form),
  });

  const panel = (form: NewKind, content: React.ReactNode) => (
    <TabPanel value={form} keepMounted data-new-form={form} className="min-h-0 flex-1">
      {content}
    </TabPanel>
  );

  return (
    <>
      <Dialog
        open={isOpen}
        onClose={close}
        size="L"
        // One height, so switching forms doesn't resize it.
        fixed
        flush
        keepMounted
        title={NEW_LABELS[shown]}
        data-new-dialog={shown}
      >
        <Tabs
          value={shown}
          // The form submitting stays shown until its request settles.
          onChange={(value) => busy.size === 0 && setShown(value)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabList label="What to create" divided className="px-1">
            {NEW_KINDS.map((form) => (
              <Tab key={form} value={form}>
                {FORM_LABELS[form]}
              </Tab>
            ))}
          </TabList>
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
            <NewWorkspaceForm {...formProps('workspace')} repo={start.repo ?? ''} onCreated={created.workspace} />,
          )}
        </Tabs>
      </Dialog>
      <ConfirmDialog
        open={confirming !== null}
        onClose={() => setDiscarding(null)}
        title={`Discard this ${confirming?.form ?? shown}?`}
        description={`What you entered in the ${FORM_LABELS[confirming?.form ?? shown]} form will be lost. The other forms stay as they are.`}
        cancel="Keep editing"
        action="Discard"
        onConfirm={() => {
          setDiscarding(null);
          confirming?.run();
        }}
      />
    </>
  );
}
