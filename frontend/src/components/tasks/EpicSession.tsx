import { useEffect, useState } from 'react';
import type { EpicSessionCheck, EpicView } from '../../generated/protocol';
import { describeProgram } from '../../lib/workspaces';
import { sessionPath } from '../../lib/views';
import { useStore } from '../../state/store';
import { InfoTip } from '../../ui/InfoTip';
import { Link } from '../../ui/Link';
import { Text } from '../../ui/Text';
import { ConfirmDialog } from '../ConfirmDialog';
import type { EpicActions } from './epicActions';
import { fetchJson } from './EpicCompaction';

function keptOpenBy(check: EpicSessionCheck) {
  const items = [
    ...check.programs.map(({ window, program }) => `${program} in ${window}`),
    ...check.unsaved.map((doc) => `unsaved edits in ${doc}`),
  ];
  return items.length ? ` · Kept open by ${items.join(items.length > 2 ? ', ' : ' and ')}` : '';
}

const affected = (check: EpicSessionCheck) => [
  ...check.programs.map(describeProgram),
  ...check.unsaved.map((doc) => `Unsaved edits in ${doc}`),
];

export function useEpicSession(epic: EpicView, actions: EpicActions) {
  const { session } = actions;
  const id = session?.id;
  const url = `/api/epics/${epic.id}/session`;
  const [status, setStatus] = useState<EpicSessionCheck | null>(null);
  const [asking, setAsking] = useState<{ check: EpicSessionCheck; changed: boolean } | null>(null);
  const [checking, setChecking] = useState(false);

  // Shell jobs and dirty buffers can change without a session broadcast.
  useEffect(() => {
    if (!id || epic.state !== 'closed') return;
    let active = true;
    let timer: number;
    async function refresh() {
      const check = await fetchJson<EpicSessionCheck>(url).catch(() => null);
      if (!active) return;
      setStatus(check);
      timer = window.setTimeout(refresh, 3000);
    }
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timer);
      setStatus(null);
    };
  }, [id, url, epic.state]);

  const kill = (checked: EpicSessionCheck) => {
    setAsking(null);
    void actions.act({ type: 'kill_session', checked }, "Can't kill the session", (message) => {
      if (!message.startsWith('The session changed.')) return false;
      void review(true);
      return true;
    });
  };
  const review = async (changed = false) => {
    setChecking(true);
    try {
      const check = await fetchJson<EpicSessionCheck>(url);
      if (check.session_id !== id) return;
      if (changed || affected(check).length) setAsking({ check, changed });
      else kill(check);
    } catch (error) {
      useStore.getState().showToast(`Can't check the session (E${epic.id})`, 'error', { body: String(error) });
    } finally {
      setChecking(false);
    }
  };
  if (!session) return null;
  const count = session.windows.length;
  const reason = actions.closed && status?.session_id === session.id ? keptOpenBy(status) : '';
  const checked = asking?.check.session_id === session.id ? asking.check : null;
  const title = `Session ${session.name}`;
  const windows = `${count} ${count === 1 ? 'window' : 'windows'}`;
  const path = sessionPath(session);
  return {
    review: () => review(),
    busy: checking || actions.isBusy('kill_session') || actions.deleting,
    title,
    path,
    description: windows + reason,
    line: (
      <Text variant="supporting" className="min-w-0 wrap-anywhere">
        <Link to={path}>
          {title} · {windows}
        </Link>
        {reason}
      </Text>
    ),
    dialog: checked && (
      <ConfirmDialog
        spec={{
          title: `Kill session ${session.name}?`,
          description: `${asking?.changed ? 'The session changed. Review it again. ' : ''}Closes ${count === 1 ? 'its window' : `all ${count} windows`}.`,
          actionLabel: 'Kill session',
        }}
        onClose={() => setAsking(null)}
        onConfirm={() => kill(checked)}
      >
        <ul className="list-disc pl-5 wrap-anywhere">
          {affected(checked).map((item, i) => (
            <li key={i}>
              <Text>{item}</Text>
            </li>
          ))}
        </ul>
        {checked.unsaved.length > 0 && (
          <div className="flex items-center gap-2">
            <Text>Unsaved edits stay on the server.</Text>
            <InfoTip label="How to recover unsaved edits">
              On a computer, reopen the file from this epic’s Docs tab in the native editor.
            </InfoTip>
          </div>
        )}
      </ConfirmDialog>
    ),
  };
}
