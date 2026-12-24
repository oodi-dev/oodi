import { ViewerPanel } from '@/ui/Viewer';
import { useEffect, useState } from 'react';
import { Folder, File, GitBranch } from 'lucide-react';
import { ScrollArea } from '@/ui/ScrollArea';
import type { FileStatus, GitStatusResult, ServerFileMessage, TreeNode } from '@/protocol/file-messages';
import { cleanStatus } from '@/lib/gitStatus';
import { Placeholder } from '../Placeholder';
import { Text } from '@/ui/Text';

interface DirectoryPreviewProps {
  tree: TreeNode;
  path: string | null;
  fileSend: (type: string, payload: Record<string, unknown>) => Promise<ServerFileMessage>;
}

export function DirectoryPreview({ tree, path, fileSend }: DirectoryPreviewProps) {
  const [gitStatus, setGitStatus] = useState<GitStatusResult | null>(null);
  const [gitStatusLoading, setGitStatusLoading] = useState(true);

  useEffect(() => {
    if (!path) {
      setGitStatus(null);
      setGitStatusLoading(false);
      return;
    }

    let cancelled = false;
    setGitStatus(null);
    setGitStatusLoading(true);

    void fileSend('git_status', { root: path, path: '.' }).then(
      (response) => {
        if (cancelled) return;
        const status = response.payload as unknown as GitStatusResult;
        setGitStatus(status.is_repo ? status : null);
        setGitStatusLoading(false);
      },
      () => {
        if (!cancelled) setGitStatusLoading(false);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [path, fileSend]);

  return (
    <div className="flex flex-1 min-h-0">
      <ScrollArea label="Directory" axis="both" data-preview-viewport className="min-w-0 flex-1">
        <div className="p-4">
          {tree.children?.length ? (
            tree.children.map((child) => <TreeNodeRow key={child.name} node={child} depth={0} />)
          ) : (
            <Text as="span" variant="inherit" color="secondary">
              {tree.truncated ? 'No visible entries. Open the folder to check for dotfiles.' : 'Empty directory'}
            </Text>
          )}
        </div>
      </ScrollArea>
      {(gitStatusLoading || gitStatus) && (
        <GitStatusPreview path={path ?? tree.name} status={gitStatus} loading={gitStatusLoading} />
      )}
    </div>
  );
}

function TreeNodeRow({ node, depth }: { node: TreeNode; depth: number }) {
  return (
    <div>
      <div className="flex items-center gap-2 py-px" style={{ paddingLeft: `${depth * 16}px` }}>
        {node.is_dir ? (
          <Text variant="inherit" color="blue" className="shrink-0">
            <Folder className="size-3.5" />
          </Text>
        ) : (
          <Text variant="inherit" color="secondary" className="shrink-0">
            <File className="size-3.5" />
          </Text>
        )}
        <Text variant="inherit" color={node.is_dir ? 'blue' : 'primary'}>
          {node.name}
        </Text>
      </div>
      {node.children?.map((child) => (
        <TreeNodeRow key={child.name} node={child} depth={depth + 1} />
      ))}
    </div>
  );
}

const STATUS_SYMBOLS: Record<FileStatus, string> = {
  added: '+',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  typechange: 'T',
};

function GitStatusPreview({
  path,
  status,
  loading,
}: {
  path: string;
  status: GitStatusResult | null;
  loading: boolean;
}) {
  return (
    <ViewerPanel edge="start" className="flex min-w-0 flex-1 flex-col">
      <ViewerPanel className="flex gap-2 items-center min-w-0 flex-none px-3 py-1.5" edge="bottom">
        <Text variant="inherit" color="secondary">
          <GitBranch aria-hidden className="size-4" />
        </Text>
        <Text lines={1} className="min-w-0">
          {loading ? 'Git status' : (status?.head.branch ?? (status?.head.commit_sha ? 'detached' : 'No commits yet'))}
        </Text>
      </ViewerPanel>
      {loading ? (
        <Placeholder isLoading>Checking git status…</Placeholder>
      ) : status ? (
        <ScrollArea label="Directory" axis="both" data-preview-viewport className="min-h-0 flex-1">
          <div className="flex flex-col gap-3 p-3">
            {status.head.branch && (
              <Text as="div" variant="inherit" color="secondary">
                On branch{' '}
                <Text as="span" variant="inherit" color="primary">
                  {status.head.branch}
                </Text>
              </Text>
            )}
            <GitSyncSummary status={status} />
            <GitStatusSection title="Changes to be committed" entries={status.staged} />
            <GitStatusSection title="Changes not staged for commit" entries={status.unstaged} />
            {status.untracked.length > 0 && (
              <div>
                <Text as="div" variant="inherit" color="secondary" className="mb-1">
                  Untracked files
                </Text>
                <div className="flex flex-col gap-px">
                  {status.untracked.map((path) => (
                    <div key={path} className="flex gap-2">
                      <Text as="span" variant="inherit" color="secondary" className="shrink-0">
                        ?
                      </Text>
                      <span className="truncate">{path}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {status.staged.length === 0 && status.unstaged.length === 0 && status.untracked.length === 0 && (
              <Text as="div" variant="inherit" color="secondary" className="wrap-anywhere">
                {cleanStatus(status, path)}
              </Text>
            )}
          </div>
        </ScrollArea>
      ) : null}
    </ViewerPanel>
  );
}

function GitSyncSummary({ status }: { status: GitStatusResult }) {
  if (status.head.ahead === 0 && status.head.behind === 0) return null;

  if (status.head.ahead > 0 && status.head.behind > 0) {
    return (
      <Text as="div" variant="inherit" color="secondary">
        Your branch has{' '}
        <Text as="span" variant="inherit" color="green">
          ↑{status.head.ahead}
        </Text>{' '}
        and{' '}
        <Text as="span" variant="inherit" color="yellow">
          ↓{status.head.behind}
        </Text>{' '}
        commits compared with its upstream.
      </Text>
    );
  }

  if (status.head.ahead > 0) {
    return (
      <Text as="div" variant="inherit" color="secondary">
        Your branch is{' '}
        <Text as="span" variant="inherit" color="green">
          ↑{status.head.ahead}
        </Text>{' '}
        commits ahead of its upstream.
      </Text>
    );
  }

  return (
    <Text as="div" variant="inherit" color="secondary">
      Your branch is{' '}
      <Text as="span" variant="inherit" color="yellow">
        ↓{status.head.behind}
      </Text>{' '}
      commits behind its upstream.
    </Text>
  );
}

function GitStatusSection({ title, entries }: { title: string; entries: GitStatusResult['staged'] }) {
  if (entries.length === 0) return null;

  return (
    <div>
      <Text as="div" variant="inherit" color="secondary" className="mb-1">
        {title}
      </Text>
      <div className="flex flex-col gap-px">
        {entries.map((entry) => (
          <div key={`${entry.path}:${entry.status}`} className="flex gap-2">
            <Text as="span" variant="inherit" color="secondary" className="shrink-0">
              {STATUS_SYMBOLS[entry.status]}
            </Text>
            <span className="truncate">{entry.path}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
