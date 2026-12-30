import { entryId, placeOfPath } from './goTo';
import { ladderOf, type LadderState, type Place, type Step } from './ladder';
import { needsYouItems } from './needsYou';
import { subpage } from './phonePlaces';
import { recentPlaces } from './recent';
import { unfinished } from './tasks';

const BESIDE = 4;
const RECENT = 4;

/** Distance follows the epic's plan, skipping task numbers used elsewhere. */
function taskNeighbors(steps: Step[], current: number, state: LadderState) {
  const unfinishedIds = new Set(state.tasks.filter(unfinished).map((task) => task.id));
  const needs = new Set(needsYouItems(state.tasks, state.allSessions).tasks.map((task) => task.id));
  const here = steps.findIndex(({ place }) => place.kind === 'task' && place.id === current);
  return steps
    .flatMap(({ place, state: group }, index) => {
      if (place.kind !== 'task' || !unfinishedIds.has(place.id)) return [];
      const running = group === 'running' || group === 'checks' || group === 'merging' || group === 'accepting';
      const priority = needs.has(place.id) ? 0 : running ? 1 : 2;
      return [{ place, priority, distance: Math.abs(index - here) }];
    })
    .sort((a, b) => a.priority - b.priority || a.distance - b.distance);
}

/** A phone has a page for a workspace as well as its window. A task owns both. */
export function phoneGoTo(pathname: string, search: string, state: LadderState, items: Place[], windowId?: string) {
  const ladder = ladderOf(state);
  // A rename can reach the snapshot and the address in either order during a press.
  const here: Place | null = windowId ? { kind: 'window', id: windowId } : placeOfPath(pathname, state.allSessions);
  const path = here ? ladder.path(here) : [];
  const last = path[path.length - 1];
  const task = path.find(({ place }) => place.kind === 'task');
  const sub = subpage(pathname, search);
  // A session opens this very window. Name it above the other windows instead.
  const above = path.filter(
    ({ place }) =>
      place.kind !== 'session' && (place.kind !== 'workspace' || !task) && (sub || place.kind !== here?.kind),
  );
  const listed = new Set(path.map(({ place }) => entryId(place)));
  // From an agent's window, keep the same neighbors as on its task.
  const peer = task ?? last;
  let title = '';
  if (peer?.place.kind === 'window') title = `Also in ${peer.title}`;
  if (peer?.place.kind === 'epic') title = 'Other open epics';
  if (peer?.place.kind === 'task' && path[0].place.kind === 'epic') title = 'Also in this epic';
  if (peer?.place.kind === 'workspace') title = 'Other workspaces';

  const beside = [];
  if (peer && title) {
    const steps = ladder.siblings(peer.place).steps;
    const neighbors = peer.place.kind === 'task' ? taskNeighbors(steps, peer.place.id, state) : steps;
    const openIds = new Set(state.epics.filter((epic) => epic.state !== 'closed').map((epic) => epic.id));
    for (const { place } of neighbors) {
      if (place.kind !== peer.place.kind || listed.has(entryId(place))) continue;
      if (place.kind === 'epic' && !openIds.has(place.id)) continue;
      beside.push(place);
      listed.add(entryId(place));
      if (beside.length === BESIDE) break;
    }
  }
  const recent: Place[] = [];
  for (const place of recentPlaces(items, ladder, state.workspaces)) {
    // A computer can visit a workspace whose phone page redirects to its task.
    const parent = place.kind === 'workspace' && ladder.parent(place);
    const owner = parent && 'step' in parent && parent.step.place;
    const target = owner && owner.kind === 'task' ? owner : place;
    if (listed.has(entryId(target))) continue;
    recent.push(target);
    listed.add(entryId(target));
    if (recent.length === RECENT) break;
  }
  return { above: above.map(({ place }) => place), docs: sub?.name === 'doc', title, beside, recent };
}
