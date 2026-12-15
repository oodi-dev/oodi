import { describe, expect, test } from 'bun:test';
import { removalSummary, returnNote } from './src/lib/memberRemoval';

describe('removalSummary', () => {
  const removal = {
    panes: 2,
    tasks: 1,
    epics: 3,
    workspaces: 0,
    to: { id: 'a', name: 'Ada' },
    home: '/m/bob',
    sso: false,
    linked: false,
    archived: null,
    archive_error: null,
  };
  test('counts what closes and what passes to whom', () => {
    expect(removalSummary(removal, 'a')).toBe(
      'Their 2 panes close, running task steps included. Their 1 task and 3 epics pass to you. Their home is archived, not deleted.',
    );
    expect(removalSummary({ ...removal, panes: 1, workspaces: 1 }, null)).toBe(
      'Their 1 pane closes, running task steps included. Their 1 task, 3 epics and 1 workspace pass to Ada. Their home is archived, not deleted.',
    );
  });
  test('one thing passes', () => {
    expect(removalSummary({ ...removal, epics: 0, home: null }, 'a')).toBe(
      'Their 2 panes close, running task steps included. Their 1 task passes to you.',
    );
  });
  test('says when there is nothing to hand over', () => {
    expect(removalSummary({ ...removal, panes: 0, tasks: 0, epics: 0, to: null, home: null }, null)).toBe(
      'They own no tasks, epics, or workspaces.',
    );
  });
  test('says who can come back without an invite', () => {
    expect(returnNote(removal, false)).toContain('Invite them again');
    const sso = { ...removal, sso: true };
    expect(returnNote(sso, false)).toContain('To keep them out, remove their access there.');
    expect(returnNote({ ...sso, linked: true }, false)).toContain('To keep them out, disable them instead.');
    expect(returnNote({ ...sso, linked: true }, true)).toContain('leave them disabled instead');
  });
});
