import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useLevel } from '../hooks/useLevel';
import { usePressHint } from '../hooks/usePressHint';
import { confirmKeys } from '../lib/confirmKeys';
import type { ClientMessage } from '../protocol/messages';
import { useStore } from '../state/store';
import { PROMPT_TITLES } from '../state/types';
import type { ClientConfig, NewSessionSandbox, Overlay as OverlayState, Runtime, SessionState } from '../state/types';
import { Button } from '../ui/Button';
import { ConfirmDialog, Dialog, DialogBody } from '../ui/Dialog';
import { TextInput } from '../ui/Field';
import { KeyHint } from '../ui/KeyHint';
import { isComposing } from '../ui/keys';
import { List, ListRow } from '../ui/ListRow';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Selector } from '../ui/Selector';
import { Text } from '../ui/Text';
import { CommandPalette } from './CommandPalette';
import { ConfigErrorDialog } from './ConfigErrorBanner';
import { InfoDialog } from './InfoDialog';
import { KeysDialog } from './KeysDialog';
import { SandboxDialog } from './Sandbox';

interface Props {
  sessionId: string;
  send: (message: ClientMessage) => void;
  config: ClientConfig | null;
}

/** The active pane's worktree, else its directory (a sandbox's mount, as its cwd may be the guest's own). */
function defaultMount(sessionId: string): string {
  const session = useStore.getState().getSession(sessionId);
  const window = session?.windows[session.active_window];
  const pane = window?.panes[window.active_pane];
  if (pane?.git) return pane.git.worktree_root;
  if (session?.runtime.type === 'multipass') return session.runtime.mounts[0] ?? '';
  return pane?.cwd ?? '';
}

function killConfirmation(session: SessionState, send: Props['send']) {
  const count = (n: number, noun: string) => (n === 1 ? noun : `${n} ${noun}s`);
  const windows = count(session.windows.length, 'window');
  const panes = count(session.windows.flatMap((win) => win.panes).length, 'pane');
  return {
    title: `Kill session "${session.name}"?`,
    description: `Its ${windows} and ${panes} close, and anything running in them stops.`,
    actionLabel: 'Kill session',
    onConfirm: () => send({ type: 'kill_session', id: session.id }),
  };
}

export function Overlay({ sessionId, send, config }: Props) {
  const overlay = useStore((state) => state.overlay);
  const setOverlay = useStore((state) => state.setOverlay);
  const targetId = overlay?.mode === 'kill-session' || overlay?.mode === 'prompt' ? overlay.targetSessionId : null;
  const targetSession = useStore((state) => {
    if (!targetId || (overlay?.mode === 'kill-session' && state.allSessions.length <= 1)) return null;
    return state.getSession(targetId);
  });
  useEffect(() => {
    if (targetId && !targetSession) setOverlay(null);
  }, [targetId, targetSession, setOverlay]);
  const close = () => setOverlay(overlay?.mode === 'confirm' ? (overlay.returnTo ?? null) : null);
  useLevel('dialog', close, !!overlay);
  if (!overlay || (targetId && !targetSession)) return null;
  if (overlay.mode === 'info') return <InfoDialog initialTab={overlay.tab} onClose={close} />;
  if (overlay.mode === 'sandbox') return <SandboxDialog onClose={close} />;
  if (overlay.mode === 'config-error') return <ConfigErrorDialog onClose={close} />;
  if (overlay.mode === 'confirm' || overlay.mode === 'kill-session') {
    const confirmation = overlay.mode === 'confirm' ? overlay : killConfirmation(targetSession!, send);
    const confirm = () => {
      confirmation.onConfirm();
      close();
    };
    return (
      <ConfirmDialog
        open
        onClose={close}
        title={confirmation.title}
        description={confirmation.description}
        action={confirmation.actionLabel}
        onConfirm={confirm}
        onKeyDown={(event) => confirmKeys(event, confirm, close)}
      />
    );
  }
  if (overlay.mode === 'command')
    return <CommandPalette overlay={overlay} sessionId={sessionId} send={send} config={config} />;
  if (overlay.mode === 'prompt') {
    const newSession = overlay.action === 'new-session';
    const canSandbox = newSession && !!config?.multipass;
    const sandbox: NewSessionSandbox = overlay.sandbox ?? {
      enabled: false,
      mount: '',
      shell: config?.multipass_shell ?? 'bash',
    };
    const setSandbox = (change: Partial<NewSessionSandbox>) =>
      setOverlay({ ...overlay, sandbox: { ...sandbox, ...change } });
    const ready = !canSandbox || !sandbox.enabled || !!sandbox.mount.trim();
    const submit = () => {
      const name = overlay.value.trim();
      const target = overlay.targetSessionId ?? sessionId;
      if (newSession) {
        const runtime: Runtime =
          canSandbox && sandbox.enabled
            ? { type: 'multipass', mounts: [sandbox.mount.trim()], shell: sandbox.shell }
            : { type: 'local' };
        send({ type: 'create_session', name: name || null, runtime });
      } else if (overlay.action === 'new-worktree') {
        if (name && overlay.targetPaneId)
          send({ type: 'create_worktree', pane_id: overlay.targetPaneId, branch: name });
      } else if (name && overlay.action === 'rename-window') send({ type: 'rename_window', session_id: target, name });
      else if (name) send({ type: 'rename_session', session_id: target, name });
      close();
    };
    const submitOnEnter = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || isComposing(event.nativeEvent)) return;
      // Closing refocuses the pane before Enter's default action,
      // which would then type a newline into it.
      event.preventDefault();
      if (ready) submit();
    };
    return (
      <Dialog
        open
        onClose={close}
        closedBy="closerequest"
        size="S"
        title={PROMPT_TITLES[overlay.action]}
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" disabled={!ready} onClick={submit}>
              {newSession ? 'Create' : 'Save'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4 phone:gap-6">
          <TextInput
            label={overlay.action === 'new-worktree' ? 'Branch' : 'Name'}
            value={overlay.value}
            autoFocus
            onChange={(value) => setOverlay({ ...overlay, value })}
            onKeyDown={submitOnEnter}
          />
          {canSandbox && (
            <SegmentedControl
              label="Runs on"
              tip="The sandbox is a shared Ubuntu VM in Multipass that sees only the directory you mount."
              value={sandbox.enabled ? 'multipass' : 'local'}
              options={[
                { value: 'local', label: 'This machine' },
                { value: 'multipass', label: 'Sandbox' },
              ]}
              onChange={(value) =>
                setSandbox({
                  enabled: value === 'multipass',
                  mount: sandbox.mount || defaultMount(sessionId),
                })
              }
            />
          )}
          {canSandbox && sandbox.enabled && (
            <>
              <TextInput
                label="Mount"
                mono
                description="The sandbox can change files in this directory on the host."
                tip="Choose a project directory. It mounts at the same path, along with the repository's .git directory for a linked worktree. Your home directory and its parents are excluded."
                value={sandbox.mount}
                onChange={(mount) => setSandbox({ mount })}
                onKeyDown={submitOnEnter}
              />
              <Selector
                label="Shell"
                value={sandbox.shell}
                options={[
                  { value: 'bash', label: 'bash' },
                  { value: 'zsh', label: 'zsh' },
                  { value: 'fish', label: 'fish' },
                ]}
                onChange={(shell) => setSandbox({ shell })}
              />
            </>
          )}
        </div>
      </Dialog>
    );
  }
  // Another question starts over.
  if (overlay.mode === 'picker') return <Picker key={overlay.title} picker={overlay} config={config} onClose={close} />;
  return <KeysDialog title={overlay.title} view={overlay.view} config={config} onClose={close} />;
}

/** A list to choose from. Rows apply as they are pressed, or with `pickLabel` answer and close. */
function Picker({
  picker,
  config,
  onClose,
}: {
  picker: Extract<OverlayState, { mode: 'picker' }>;
  config: ClientConfig | null;
  onClose: () => void;
}) {
  // The row with the focus, or that had it last.
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      picker.items.findIndex((item) => item.active),
    ),
  );
  const [applied, setApplied] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // For hint taps.
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressHint = usePressHint(dialogRef);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('button[aria-current="true"]')?.focus();
  }, [index, config]);
  const select = (row: number, finish = false) => {
    const item = picker.items[row];
    if (!item) return;
    setIndex(row);
    picker.onSelect(item.id);
    setApplied(item.id);
    if (finish) onClose();
  };
  return (
    <Dialog
      ref={dialogRef}
      open
      onClose={onClose}
      flush
      title={picker.title}
      onKeyDown={(event) => {
        const count = picker.items.length;
        if (!count) return;
        const direction =
          event.key === 'ArrowDown' || event.key === 'j' || (event.ctrlKey && event.key === 'n')
            ? 1
            : event.key === 'ArrowUp' || event.key === 'k' || (event.ctrlKey && event.key === 'p')
              ? -1
              : 0;
        if (direction) {
          event.preventDefault();
          setIndex((index + direction + count) % count);
        }
        if (event.key !== 'Enter' && (event.key !== ' ' || picker.pickLabel)) return;
        // Close and Done keep their own keys, though not a tap on a hint, which only sends one to what has the focus.
        const button = (event.target as Element).closest('button');
        if (event.nativeEvent.isTrusted && button && !listRef.current?.contains(button)) return;
        event.preventDefault();
        select(index, event.key === 'Enter');
      }}
      footer={
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4.5 gap-y-1 pointer-coarse:gap-y-2">
          <KeyHint keys={['up', 'down']} label="navigate" onPress={pressHint} />
          {picker.pickLabel ? (
            <KeyHint keys={['enter']} label={picker.pickLabel} onPress={() => select(index, true)} />
          ) : (
            <>
              <KeyHint keys={['space']} label="apply" onPress={pressHint} />
              <KeyHint keys={['enter']} label="confirm" onPress={pressHint} />
              <Button onClick={onClose} className="ms-auto">
                Done
              </Button>
            </>
          )}
        </div>
      }
    >
      <DialogBody ref={listRef} className="p-2 pt-0">
        {picker.items.length ? (
          // Focus follows the selection there, which already shows it.
          <List aria-label={picker.title} className={picker.pickLabel ? '[--focus-outline-style:none]' : undefined}>
            {picker.items.map((item, row) => (
              <ListRow
                key={item.id}
                title={item.label}
                selected={row === index}
                onFocus={() => setIndex(row)}
                meta={
                  (applied === null ? item.active : applied === item.id) ? (
                    <Text color="secondary">Applied</Text>
                  ) : undefined
                }
                onClick={() => select(row, !!picker.pickLabel)}
              />
            ))}
          </List>
        ) : (
          <Text as="p" color="secondary" className="px-2">
            No items available.
          </Text>
        )}
      </DialogBody>
    </Dialog>
  );
}
