// Dialogs and cards that need a repository, a running agent or a language server to show, for `dialogs-browser-test.ts`.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentBroadcastDialog, type BroadcastTarget } from '../src/components/AgentBroadcastDialog';
import { ConfirmDialog } from '../src/components/ConfirmDialog';
import { CreateEntryModal } from '../src/components/files/CreateEntryModal';
import { GitCommitModal } from '../src/components/files/GitCommitModal';
import { GitPopup } from '../src/components/files/GitPopup';
import { OodiTheme } from '../src/components/OodiTheme';
import { ProgressCard } from '../src/components/ProgressCard';
import { WhichKey } from '../src/components/WhichKey';
import type { Progress } from '../src/lib/progress';
import type { RunningProgram } from '../src/generated/protocol';

const progress = (id: string, change: Partial<Progress>): Progress => ({
  id,
  title: 'Indexing',
  text: '',
  source: 'rust-analyzer',
  status: 'running',
  percent: null,
  expires: Infinity,
  ...change,
});
const CARDS = [
  progress('1', { percent: 40, text: '120/300 crates' }),
  progress('2', { title: 'Loading a workspace with a title that is cut off', text: 'src/main.rs' }),
  progress('3', { title: 'Checked', status: 'success' }),
  progress('4', { title: 'Build', status: 'failed', text: 'error: could not compile' }),
  progress('5', { title: '', status: 'cancel' }),
];
const KEYS = ['b', 'c', 'f', 'g', 'space', 'w'].map((key, i) => ({
  key,
  label: ['Buffers', 'Code', 'Find a file', 'Git', 'Commands', 'Save'][i],
  group: i === 1 || i === 3,
}));

const target = (id: number, state: string, background?: string): BroadcastTarget => ({
  paneId: `pane-${id}`,
  agentId: id,
  label: `Claude Code ${id}`,
  place: `work › agent-${id}`,
  status: { state, agent: 'claude', message: null, background: background ?? null } as unknown as BroadcastTarget['status'],
});
const TARGETS = [
  target(1, 'idle'),
  target(2, 'working'),
  target(3, 'blocked'),
  {
    ...target(4, 'waiting', '2 shells, 1 monitor, 2 agents'),
    place: 'work › a-window-with-a-very-long-name-that-has-no-spaces-to-wrap-at',
  },
];

const HEAD = {
  name: 'main', is_head: true, upstream: null, upstream_gone: false, ahead: 0, behind: 0, commit: 'c0ffee1', subject: 'Initial',
};
const REFS = {
  branch: 'main', upstream: null, local_branches: [HEAD], remote_branches: [], remotes: [], stashes: [], worktrees: [],
};

type Shown = 'cards' | 'confirm' | 'broadcast' | 'create' | 'commit' | 'branch' | null;
declare global {
  interface Window {
    dialogs: { show: (what: Shown) => void; found: (items: RunningProgram[]) => void; log: string[] };
  }
}

let found!: (items: RunningProgram[]) => void;
const lookup = new Promise<RunningProgram[]>((resolve) => (found = resolve));

function Fixture() {
  const [shown, show] = useState<Shown>(null);
  window.dialogs = { show, found, log: window.dialogs?.log ?? [] };
  const { log } = window.dialogs;
  return (
    <>
      {/* Gets the focus back. */}
      <button type="button" style={{ position: 'fixed', bottom: 0, opacity: 0 }}>
        Ask
      </button>
      {shown === 'cards' && (
        <section
          aria-label="Cards"
          style={{ position: 'fixed', inset: '64px 0 auto', zIndex: 50, display: 'grid', gap: 8, padding: 8 }}
        >
          {CARDS.map((card) => (
            <div key={card.id}>
              <ProgressCard progress={card} />
            </div>
          ))}
          <WhichKey pending={{ keys: [' '], rows: KEYS }} />
        </section>
      )}
      <ConfirmDialog
        spec={
          shown === 'confirm'
            ? {
                title: 'Archive "Fix sign-in"?',
                description: 'Its worktree and branch are deleted.',
                actionLabel: 'Archive',
                lookup: { pending: 'Checking what runs…', label: 'This stops:', load: () => lookup },
                option: { label: 'Keep the branch', tip: 'The branch stays in the repository.', required: true },
              }
            : null
        }
        onConfirm={(option, programs) => {
          log.push(`confirm ${option} ${programs?.length}`);
          show(null);
        }}
        onClose={() => {
          log.push('close');
          show(null);
        }}
      />
      <AgentBroadcastDialog
        isOpen={shown === 'broadcast'}
        targets={TARGETS}
        scope={null}
        onClose={() => show(null)}
      />
      <CreateEntryModal
        open={shown === 'create'}
        onOpenChange={() => show(null)}
        onCreate={async (name) => void log.push(`create ${name}`)}
      />
      <GitCommitModal
        open={shown === 'commit'}
        onOpenChange={() => show(null)}
        onCommit={async (subject) => void log.push(`commit ${subject}`)}
      />
      <GitPopup
        kind={shown === 'branch' ? 'branch' : null}
        sessionId=""
        paneId=""
        onClose={() => show(null)}
        onLeave={() => show(null)}
        loadRefs={async () => REFS}
        run={async (op) => {
          log.push(`${op.kind} ${'name' in op ? op.name : ''}`);
          return '';
        }}
        runWorktree={async () => ''}
      />
    </>
  );
}

const host = document.createElement('div');
host.id = 'dialogs-fixture';
document.body.append(host);
createRoot(host).render(
  <OodiTheme>
    <Fixture />
  </OodiTheme>,
);
