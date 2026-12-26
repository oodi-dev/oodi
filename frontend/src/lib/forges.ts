import type { Forge } from '../generated/protocol';

/** Each forge's words for itself, a pull request, and checks. */
export const FORGES: Record<Forge, { name: string; change: string; prefix: string; checks: string }> = {
  github: { name: 'GitHub', change: 'pull request', prefix: '#', checks: 'checks' },
  gitlab: { name: 'GitLab', change: 'merge request', prefix: '!', checks: 'jobs' },
  gitea: { name: 'Gitea', change: 'pull request', prefix: '#', checks: 'checks' },
};

/** `#12`, or `!12` for a GitLab merge request. */
export function changeRef(forge: Forge, number: number): string {
  return `${FORGES[forge].prefix}${number}`;
}
