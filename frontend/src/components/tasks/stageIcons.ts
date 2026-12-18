import { FileText, Search, Code, GitPullRequest, Lightbulb, SearchCheck, type LucideIcon } from 'lucide-react';
import type { TaskStage } from '../../lib/tasks';

export const STAGE_ICONS: Record<TaskStage, LucideIcon> = {
  plan: Lightbulb,
  research: Search,
  report: FileText,
  implement: Code,
  review: SearchCheck,
  merge: GitPullRequest,
};
