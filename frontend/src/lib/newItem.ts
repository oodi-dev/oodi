import type { EpicView } from '../generated/protocol';
import type { PageRoute } from './views';

/** What the New dialog creates. */
export type NewKind = 'task' | 'epic' | 'workspace';

export const NEW_KINDS: readonly NewKind[] = ['task', 'epic', 'workspace'];

/** Opens the New dialog on a kind, with what its form starts from. */
export interface NewRequest {
  kind: NewKind;
  /** The repository an epic or workspace starts from, such as the active pane's. */
  repo?: string;
  /** The epic a new task joins. */
  epic?: number | null;
  /** A report to depend on, with the repository and branch it studied. */
  fromReport?: { id: number; repo: string; base: string | null };
}

/** The dialog's tabs. */
export const FORM_LABELS: Record<NewKind, string> = { task: 'Task', epic: 'Epic', workspace: 'Workspace' };

export const NEW_LABELS: Record<NewKind, string> = {
  task: 'New task',
  epic: 'New epic',
  workspace: 'New workspace',
};

/** The open epic a route's page shows, which a new task from it joins. */
export function routeEpic(route: PageRoute | null | undefined, epics: readonly EpicView[]): number | null {
  const id = route?.page === 'epics' ? (route.epicId ?? null) : null;
  return id !== null && epics.some((epic) => epic.id === id && epic.state === 'open') ? id : null;
}
