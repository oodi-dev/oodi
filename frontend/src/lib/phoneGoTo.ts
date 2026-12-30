import { entryId, placeOfPath } from './goTo';
import { ladderOf, type LadderState, type Place } from './ladder';
import { subpage } from './phonePlaces';
import { recentPlaces } from './recent';
import { unfinished } from './tasks';

const BESIDE = 4;
const RECENT = 4;

/** A phone has a page for a workspace as well as its window. A task owns both. */
export function phoneGoTo(pathname: string, search: string, state: LadderState, items: Place[]) {
  const ladder = ladderOf(state);
  const here = placeOfPath(pathname, state.allSessions);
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
    const unfinishedIds = new Set(state.tasks.filter(unfinished).map((task) => task.id));
    const openIds = new Set(state.epics.filter((epic) => epic.state !== 'closed').map((epic) => epic.id));
    for (const { place } of ladder.siblings(peer.place).steps) {
      if (place.kind !== peer.place.kind || listed.has(entryId(place))) continue;
      if (place.kind === 'task' && !unfinishedIds.has(place.id)) continue;
      if (place.kind === 'epic' && !openIds.has(place.id)) continue;
      beside.push(place);
      listed.add(entryId(place));
      if (beside.length === BESIDE) break;
    }
  }
  const recent = recentPlaces(items, ladder, state.workspaces)
    .filter((place) => !listed.has(entryId(place)))
    .slice(0, RECENT);
  return { above: above.map(({ place }) => place), docs: sub?.name === 'doc', title, beside, recent };
}
