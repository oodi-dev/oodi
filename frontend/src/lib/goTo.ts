import type { EpicView, SessionSnapshot, TaskView as Task, Workspace } from '../generated/protocol';
import { agentGroup, AGENT_GROUP_LABELS, AGENT_SHAPE } from './agentGroups';
import { cliLabel } from './agents';
import { EPIC_SHAPE, EPIC_STATUS_LABELS, epicStatus, epicTasks, sortEpics } from './epics';
import { groupTasks, TASK_GROUP_LABELS, taskState, unfinished, waitsOnUser } from './tasks';
import type { StateShape } from '../ui/StateDot';
import { LIST_PAGE_TITLES, samePlace, windowContext, type Ladder, type Place, type Step } from './ladder';
import type { RecentItem } from './recent';
import { sharedWindowPrefixes } from './windowLabels';
import { matchesCase } from './smartCase';
import { windowWorktrees, worktreeLabel } from './gitIdentity';
import { windowOwners } from './paneOwners';
import type { PaneGit } from '../state/types';
import { parsePagePath } from './views';

/** What a kind prefix narrows Go to to; `session` includes sessions' plain windows. */
export type GoToKind = 'epic' | 'task' | 'workspace' | 'session' | 'pane';

/** `e `, `t `, `w `, `s `, `p `. */
export const KIND_PREFIXES: Record<string, GoToKind> = {
  e: 'epic',
  t: 'task',
  w: 'workspace',
  s: 'session',
  p: 'pane',
};

export const KIND_NAMES: Record<GoToKind, string> = {
  epic: 'epics',
  task: 'tasks',
  workspace: 'workspaces',
  session: 'sessions',
  pane: 'panes',
};

const KIND_OF: Record<Place['kind'], GoToKind> = {
  epic: 'epic',
  task: 'task',
  workspace: 'workspace',
  session: 'session',
  window: 'session',
  pane: 'pane',
};

/** Order between kinds when scores tie. */
const KIND_RANK: Record<Place['kind'], number> = { epic: 0, task: 1, workspace: 2, session: 3, window: 4, pane: 5 };

/** A kind prefix and the rest: `t nav` is tasks matching `nav`. */
export function parseQuery(raw: string): { kind: GoToKind | null; text: string } {
  const match = /^\s*([etwsp]) (.*)$/s.exec(raw);
  if (match) return { kind: KIND_PREFIXES[match[1]], text: match[2].trim() };
  return { kind: null, text: raw.trim() };
}

export interface GoToState {
  shape: StateShape;
  label: string;
}

export interface GoToEntry {
  /** Unique per place: `task:264`. */
  id: string;
  step: Step;
  /** The mono kind label, or null for a session or recent window. */
  kindLabel: string | null;
  title: string;
  /** Whether the title is an identifier, in mono. */
  mono: boolean;
  /** Up the ladder, then details: `E38 › T264 · task-264`. */
  path: string;
  state: GoToState | null;
  /** Searched besides the label and title, not highlighted. */
  extra: string[];
}

export interface GoToResult {
  entry: GoToEntry;
  sharedPrefix?: string;
  /** Matched character positions in the title, for highlights. */
  titleHits: number[];
  /** Matched positions in the kind label. */
  labelHits: number[];
  /** Matched positions in a workspace's session and window on the path. */
  pathHits: number[];
}

export const entryId = (place: Place) => `${place.kind}:${place.id}`;

/** What a search finds a worktree by: repo, branch, or folder. */
const gitKeys = (git: PaneGit) => [git.repo_name, worktreeLabel(git), git.worktree_root.split('/').pop() ?? ''];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The store's slices Go to reads beyond the ladder's. */
export interface GoToData {
  epics: EpicView[];
  tasks: Task[];
  workspaces: Workspace[];
  /** In `session-sort` order. */
  sessions: SessionSnapshot[];
  agentPanes: Set<string>;
  /** Team members' names by ID, for pane owners. */
  memberNames: Map<string, string>;
}

/** Builds entries for places, with their paths and states. */
export function entryBuilder(ladder: Ladder, data: GoToData) {
  const epicById = new Map(data.epics.map((e) => [e.id, e]));
  const taskById = new Map(data.tasks.map((t) => [t.id, t]));
  const wsById = new Map(data.workspaces.map((w) => [w.id, w]));
  const sessionById = new Map(data.sessions.map((s) => [s.id, s]));
  const windows = new Map(data.sessions.flatMap((s) => s.windows.map((w) => [w.id, { session: s, win: w }] as const)));
  const panes = new Map(
    data.sessions.flatMap((s) =>
      s.windows.flatMap((w) => w.panes.map((p) => [p.id, { session: s, pane: p }] as const)),
    ),
  );
  const ancestors = (place: Place) =>
    ladder
      .path(place)
      .slice(0, -1)
      .map((s) => s.label);

  return (place: Place): GoToEntry | null => {
    const step = ladder.step(place);
    if (!step) return null;
    const at = step.place;
    const base = { id: entryId(at), step, kindLabel: step.label, title: step.title, mono: step.mono, extra: [] };
    const up = ancestors(at);
    const path = (...details: (string | null | undefined)[]) =>
      [up.join(' › '), ...details].filter((part) => !!part).join(' · ');
    switch (at.kind) {
      case 'epic': {
        const epic = epicById.get(at.id)!;
        const tasks = epicTasks(epic.id, data.tasks);
        const status = epicStatus(epic, tasks);
        const state: GoToState = tasks.some(waitsOnUser)
          ? { shape: 'attention', label: TASK_GROUP_LABELS.attention }
          : { shape: EPIC_SHAPE[status], label: EPIC_STATUS_LABELS[status] };
        const open = tasks.filter(unfinished).length;
        return { ...base, path: path('epic', plural(tasks.length, 'task'), open ? `${open} open` : null), state };
      }
      case 'task':
        return { ...base, path: path(up.length ? null : 'task'), state: taskState(taskById.get(at.id)!) };
      case 'workspace': {
        const ws = wsById.get(at.id)!;
        return {
          ...base,
          path: path(up.length ? null : 'workspace', windowContext(step), ws.branch !== step.title ? ws.branch : null),
          state: null,
          extra: [ws.branch, ws.repo_name].filter((s): s is string => !!s),
        };
      }
      case 'session': {
        const session = sessionById.get(at.id)!;
        const plain = ladder.plainWindows(session.id).length;
        return {
          ...base,
          kindLabel: null,
          title: session.name,
          mono: true,
          path: path('session', plural(plain, 'window'), session.owner ? 'system' : null),
          state: null,
        };
      }
      case 'window': {
        const { session, win } = windows.get(at.id)!;
        const worktrees = windowWorktrees(win);
        const owners = windowOwners(win.panes, data.memberNames);
        return {
          ...base,
          title: `${session.name}:${win.name}`,
          mono: true,
          // Its session, the step above, leads the title.
          path: [plural(win.panes.length, 'pane'), ...worktrees.map(worktreeLabel), ...owners].join(' · '),
          state: null,
          extra: [...worktrees.flatMap(gitKeys), ...owners],
        };
      }
      case 'pane': {
        const { session, pane } = panes.get(at.id)!;
        const group = agentGroup(pane.agent_status.state);
        const agent = pane.agent_status.agent;
        const running = data.agentPanes.has(pane.id);
        // A plain window's pane names its session and window in its title already.
        const higher = ladder
          .path(at)
          .slice(0, -1)
          .filter((s) => s.place.kind !== 'session' && s.place.kind !== 'window')
          .map((s) => s.label);
        return {
          ...base,
          title: `${session.name}:${step.label.slice(1)}`,
          mono: true,
          path: [
            higher.join(' › '),
            running && agent ? cliLabel(agent) : null,
            step.title || null,
            pane.git && !higher.length ? worktreeLabel(pane.git) : null,
            ...windowOwners([pane], data.memberNames),
          ]
            .filter((part) => !!part)
            .join(' · '),
          state: running ? { shape: AGENT_SHAPE[group], label: AGENT_GROUP_LABELS[group] } : null,
          extra: [step.title, ...(pane.git ? gitKeys(pane.git) : [])].filter((s): s is string => !!s),
        };
      }
    }
  };
}

/** Places Go to searches: all epics, tasks, live workspaces, sessions and their plain windows, and agent panes. */
export function candidates(ladder: Ladder, data: GoToData, kind: GoToKind | null): Place[] {
  const places: Place[] = [];
  const want = (k: GoToKind) => !kind || kind === k;
  if (want('epic')) for (const epic of sortEpics(data.epics)) places.push({ kind: 'epic', id: epic.id });
  if (want('task'))
    for (const [, members] of groupTasks(data.tasks)) for (const t of members) places.push({ kind: 'task', id: t.id });
  if (want('workspace'))
    for (const ws of [...data.workspaces].sort((a, b) => b.created_at - a.created_at || b.id - a.id))
      if (ws.phase !== 'cleaned_up') places.push({ kind: 'workspace', id: ws.id });
  if (want('session'))
    for (const session of data.sessions) {
      places.push({ kind: 'session', id: session.id });
      for (const win of ladder.plainWindows(session.id)) places.push(win.place);
    }
  // Unnarrowed, only agent panes; `p ` lists every pane.
  if (want('pane'))
    for (const session of data.sessions)
      for (const win of session.windows)
        for (const pane of win.panes)
          if (kind === 'pane' || data.agentPanes.has(pane.id)) places.push({ kind: 'pane', id: pane.id });
  return places;
}

/** Case folded per code point, keeping one code point each (`İ` folds to `i`), so indices stay the text's. */
const fold = (chars: string[]) => chars.map((c) => [...c.toLowerCase()][0] ?? c);

/** The next index of `c` in `hay` from `from`, or -1. */
const find = (hay: string[], c: string, from: number) => {
  for (let i = from; i < hay.length; i++) if (hay[i] === c) return i;
  return -1;
};

function isSubsequence(hay: string[], needle: string[], k: number, from: number) {
  for (let i = from; k < needle.length && i < hay.length; i++) if (hay[i] === needle[k]) k++;
  return k === needle.length;
}

const isWordChar = (c: string) => /[\p{L}\p{N}]/u.test(c);
const isLower = (c: string) => c !== c.toUpperCase() && c === c.toLowerCase();
const isUpper = (c: string) => c !== c.toLowerCase() && c === c.toUpperCase();

/** Whether code point `i` starts a word: the text's start, after a separator, or a camel hump. */
function wordStart(chars: string[], i: number) {
  if (i === 0) return true;
  const prev = chars[i - 1];
  return !isWordChar(prev) || (isLower(prev) && isUpper(chars[i]));
}

/**
 * Fuzzy match in smart case, as fzf: the query's characters in order. Substrings score highest,
 * then matches at word starts and in runs. Hits are code point indices. Null without a match.
 */
export function fuzzyMatch(query: string, text: string): { score: number; hits: number[] } | null {
  if (!query) return { score: 0, hits: [] };
  const exact = matchesCase(query);
  const chars = [...text];
  const hay = exact ? chars : fold(chars);
  const needle = exact ? [...query] : fold([...query]);
  const n = needle.length;
  // Substrings first; at a word start, the earliest such.
  let best: { score: number; hits: number[] } | null = null;
  for (let at = find(hay, needle[0], 0); at >= 0 && at + n <= hay.length; at = find(hay, needle[0], at + 1)) {
    if (!needle.every((c, k) => hay[at + k] === c)) continue;
    const score = 1000 + (wordStart(chars, at) ? 200 : 0) + (at === 0 ? 100 : 0) - at - chars.length / 100;
    if (!best || score > best.score) best = { score, hits: needle.map((_, k) => at + k) };
  }
  if (best) return best;
  // Subsequences: from each start of the first character, each next one in a run or at a word start if it can.
  for (let start = find(hay, needle[0], 0); start >= 0; start = find(hay, needle[0], start + 1)) {
    const hits = [start];
    for (let k = 1; k < n; k++) {
      const from = hits[k - 1] + 1;
      let next = find(hay, needle[k], from);
      if (next < 0) break;
      if (next !== from && !wordStart(chars, next))
        for (let w = find(hay, needle[k], next + 1); w >= 0; w = find(hay, needle[k], w + 1))
          if (wordStart(chars, w) && isSubsequence(hay, needle, k + 1, w + 1)) {
            next = w;
            break;
          }
      hits.push(next);
    }
    if (hits.length < n) break;
    let score = 0;
    hits.forEach((h, k) => {
      score += 10;
      if (wordStart(chars, h)) score += 8;
      if (k > 0 && h === hits[k - 1] + 1) score += 6;
      else if (k > 0) score -= Math.min(5, h - hits[k - 1] - 1);
    });
    score -= chars.length / 100;
    if (!best || score > best.score) best = { score, hits };
  }
  return best;
}

/** Ranks a match on a hidden key (branch, repo, owner) a word-start substring below the same on shown text. */
const HIDDEN_PENALTY = 300;

/** Search results shown at most, so a broad query stays quick; a list without text is whole. */
export const RESULT_LIMIT = 50;

/** Compare the displayed windows, ignoring layout numbers and repeated panes. */
function distinguishWindows(results: GoToResult[]) {
  const windows = results.flatMap((result) => {
    const { title, step } = result.entry;
    if (step.place.kind === 'window') return [{ result, name: title }];
    if (step.place.kind === 'pane') return [{ result, name: title.slice(0, title.lastIndexOf('.')) }];
    return [];
  });
  const prefixes = sharedWindowPrefixes(windows.map(({ name }) => name));
  for (const { result, name } of windows) result.sharedPrefix = prefixes.get(name);
  return results;
}

/** The `limit` entries that match `text` best; all of them, in order, without text. */
export function rank(entries: GoToEntry[], text: string, limit = RESULT_LIMIT): GoToResult[] {
  if (!text) return distinguishWindows(entries.map((entry) => ({ entry, titleHits: [], labelHits: [], pathHits: [] })));
  const scored: { result: GoToResult; score: number; order: number }[] = [];
  entries.forEach((entry, order) => {
    const title = fuzzyMatch(text, entry.title);
    const label = entry.kindLabel ? fuzzyMatch(text, entry.kindLabel) : null;
    const context = windowContext(entry.step);
    const window = context ? fuzzyMatch(text, context) : null;
    const extra = Math.max(-Infinity, ...entry.extra.map((key) => fuzzyMatch(text, key)?.score ?? -Infinity));
    const shown = Math.max(title?.score ?? -Infinity, label?.score ?? -Infinity, window?.score ?? -Infinity);
    // What a row shows ranks first: a match only on a branch or repo comes after.
    const hidden = extra - HIDDEN_PENALTY;
    const score = Math.max(shown, hidden);
    if (score === -Infinity) return;
    const titleWins = title?.score === score;
    const labelWins = !titleWins && label?.score === score;
    let pathHits: number[] = [];
    if (!titleWins && !labelWins && context && window?.score === score) {
      const offset = [...entry.path.slice(0, entry.path.indexOf(context))].length;
      pathHits = window.hits.map((i) => offset + i);
    }
    scored.push({
      result: {
        entry,
        titleHits: titleWins ? title.hits : [],
        labelHits: labelWins ? label.hits : [],
        pathHits,
      },
      score,
      order,
    });
  });
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      KIND_RANK[a.result.entry.step.place.kind] - KIND_RANK[b.result.entry.step.place.kind] ||
      a.order - b.order,
  );
  return distinguishWindows(scored.slice(0, limit).map((s) => s.result));
}

/** What the list shows: search over every level, Recent, or a place's children or a first step's kind. */
export type GoToScope = { children: Place } | { top: Place } | null;

export interface GoToList {
  /** The group heading. */
  heading: string | null;
  results: GoToResult[];
  /** Shown at the input's end. */
  context: string;
}

// In Recent the title already includes the window name. Don't repeat it as a kind label.
export function recentResults(ladder: Ladder, data: GoToData, places: RecentItem[]) {
  const build = entryBuilder(ladder, data);
  const entries = places.flatMap((place) => {
    const entry = build(place);
    if (!entry) return [];
    if (place.kind === 'window') entry.kindLabel = null;
    return [entry];
  });
  const results = rank(entries, '');
  // Nearest neighbors can leave the same ending in different groups,
  // e.g. api-{logs,tests} and web-{logs,tests}. Compare those rows again.
  const endings = new Map<string, GoToResult[]>();
  for (const result of results) {
    const { entry, sharedPrefix } = result;
    if (!sharedPrefix) continue;
    const key = JSON.stringify([entry.step.title, entry.title.slice(sharedPrefix.length)]);
    const group = endings.get(key) ?? [];
    group.push(result);
    endings.set(key, group);
  }
  for (const group of endings.values()) {
    if (group.length < 2) continue;
    const prefixes = sharedWindowPrefixes(group.map(({ entry }) => entry.title));
    for (const row of group) row.sharedPrefix = prefixes.get(row.entry.title);
  }
  return results;
}

/** The list for a query in a scope. */
export function goToList(
  ladder: Ladder,
  data: GoToData,
  /** Recent places (`recentPlaces`). */
  recent: RecentItem[],
  scope: GoToScope,
  raw: string,
): GoToList {
  const { kind, text } = parseQuery(raw);
  if (!scope && !kind && !text) {
    return { heading: 'Recent', results: recentResults(ladder, data, recent), context: 'all kinds' };
  }
  const build = entryBuilder(ladder, data);
  const narrow = (places: Place[]) =>
    places.flatMap((place) => {
      if (kind && KIND_OF[place.kind] !== kind) return [];
      const entry = build(place);
      return entry ? [entry] : [];
    });
  const kindName = kind ? KIND_NAMES[kind] : null;
  if (scope) {
    const place = 'children' in scope ? scope.children : scope.top;
    // The Sessions level survives the session that opened it.
    const sessions = 'top' in scope && place.kind === 'session';
    const siblings = 'top' in scope && !sessions ? ladder.siblings(place) : null;
    const places: Place[] = sessions
      ? data.sessions.map(({ id }) => ({ kind: 'session', id }))
      : (siblings?.steps ?? ladder.children(place)).map((s) => s.place);
    const listTitle = sessions ? 'Sessions' : siblings?.page ? LIST_PAGE_TITLES[siblings.page] : null;
    const at = listTitle ? null : build(place);
    // A window's title names it; a session's is its name.
    const label = at && at.step.place.kind !== 'window' ? at.kindLabel : null;
    const name = listTitle ?? label ?? at?.title ?? '';
    const heading = listTitle ?? (at ? [label, at.title].filter(Boolean).join(' ') : null);
    return {
      heading,
      results: rank(narrow(places), text),
      context: [kindName, `in ${name}`].filter(Boolean).join(' '),
    };
  }
  const results = rank(narrow(candidates(ladder, data, kind)), text);
  return {
    heading: kind && !text ? capitalizeFirst(KIND_NAMES[kind]) : null,
    results,
    context: kindName ?? 'all kinds',
  };
}

const capitalizeFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Where Tab goes from a result: its children, if it has any. */
export function childScope(ladder: Ladder, place: Place): GoToScope {
  return ladder.children(place).length ? { children: place } : null;
}

/** Where Shift+Tab goes from a result: the level of its parent, with the parent to select. */
export function parentScope(ladder: Ladder, place: Place): { scope: GoToScope; select: Place } | null {
  const up = ladder.parent(place);
  if (!up && !ladder.step(place)) return null;
  // A first step goes to its kind's first steps.
  if (!up || !('step' in up)) return { scope: { top: place }, select: place };
  const parent = up.step.place;
  const above = ladder.parent(parent);
  if (above && 'step' in above) return { scope: { children: above.step.place }, select: parent };
  return { scope: { top: parent }, select: parent };
}

export const sameScope = (a: GoToScope, b: GoToScope) => {
  if (!a || !b) return a === b;
  if ('children' in a && 'children' in b) return samePlace(a.children, b.children);
  if ('top' in a && 'top' in b) return a.top.kind === b.top.kind;
  return false;
};

/** A URL path segment decoded, or null if its escapes are malformed. */
function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** The place a URL shows: a task, epic, or workspace page, or a window. */
export function placeOfPath(pathname: string, sessions: SessionSnapshot[]): Place | null {
  const route = parsePagePath(pathname);
  if (route) {
    if (route.taskId != null) return { kind: 'task', id: route.taskId };
    if (route.epicId != null) return { kind: 'epic', id: route.epicId };
    if (route.workspaceId != null) return { kind: 'workspace', id: route.workspaceId };
    return null;
  }
  const match = /^\/s\/([^/]+)(?:\/w\/([^/]+))?/.exec(pathname);
  if (!match) return null;
  // A malformed escape names nothing; the router sends it elsewhere.
  const sessionName = decodeSegment(match[1]);
  const windowName = match[2] === undefined ? undefined : decodeSegment(match[2]);
  if (sessionName === null || windowName === null) return null;
  const session = sessions.find((s) => s.name === sessionName);
  if (!session) return null;
  const win =
    windowName !== undefined
      ? session.windows.find((w) => w.name === windowName)
      : session.windows[session.active_window];
  return win ? { kind: 'window', id: win.id } : null;
}
