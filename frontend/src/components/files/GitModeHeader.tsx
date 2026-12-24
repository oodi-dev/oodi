import { ViewerPanel } from '@/ui/Viewer';
import { GitBranch } from 'lucide-react';
import { Text } from '@/ui/Text';
import { useFileStore } from '@/state/fileStore';

export function GitModeHeader() {
  const gitStatus = useFileStore((s) => s.gitStatus);
  if (!gitStatus || !gitStatus.is_repo) return null;
  const { head } = gitStatus;

  return (
    <ViewerPanel className="flex gap-2 items-center min-w-0 flex-none px-2 py-1.5" edge="bottom">
      <Text variant="inherit" color="secondary">
        <GitBranch aria-hidden className="size-4" />
      </Text>
      <Text weight="medium" className="min-w-0 overflow-x-auto whitespace-nowrap [scrollbar-width:none]">
        {head.branch ?? (head.commit_sha ? 'detached' : 'No commits yet')}
      </Text>
      {head.commit_sha && (
        <Text mono variant="supporting" className="shrink-0">
          {head.commit_sha.slice(0, 7)}
        </Text>
      )}
      {head.commit_message && (
        <Text variant="supporting" lines={1} className="min-w-0 flex-1">
          {head.commit_message}
        </Text>
      )}
    </ViewerPanel>
  );
}
