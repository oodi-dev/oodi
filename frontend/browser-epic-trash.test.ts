import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installEpicTrash, trashEpic } from './browser-epic-trash';

test.skipIf(process.platform === 'win32')('the Finder substitute accepts only its own synthetic epic', async () => {
  const stack = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-"trash"\\test-')));
  const previous = process.env.XDG_STATE_HOME;
  try {
    const { bin, fixture } = installEpicTrash(stack);
    const state = path.join(stack, 'state');
    process.env.XDG_STATE_HOME = state;
    const root = path.join(state, 'oodi/epics');
    const epic = path.join(root, '3');
    const other = path.join(stack, 'other/state/oodi/epics/3');
    const script = (dir: string) => `tell application "Finder" to delete { POSIX file ${JSON.stringify(dir)} }`;
    const invoke = (args: string[], home = state) =>
      Bun.spawnSync([path.join(bin, 'osascript'), ...args], {
        cwd: stack,
        env: { PATH: process.env.PATH, XDG_STATE_HOME: home },
        stderr: 'pipe',
      });
    for (const dir of [epic, other, path.join(epic, '4'), path.join(root, '03')]) {
      mkdirSync(path.join(dir, '.git'), { recursive: true });
      writeFileSync(path.join(dir, 'index.md'), 'fixture');
    }
    symlinkSync(other, path.join(root, '5'));
    writeFileSync(path.join(root, '6'), 'file');
    mkdirSync(path.join(root, '7'));
    const valid = ['-e', script(epic)];
    const rejected = invoke(['--', ...valid]);
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stderr.toString()).toBe('Unexpected Finder command\n');
    expect(invoke(valid, path.join(stack, 'other/state')).exitCode).toBe(1);
    expect(invoke(['-e', script(other)], path.join(stack, 'other/state')).exitCode).toBe(1);
    for (const args of [
      [],
      ['-e'],
      ['-l', script(epic)],
      [...valid, '-e', script(other)],
      ['-e', script(epic) + '\n'],
      ['-e', script(epic).replace('Finder', 'Other')],
      ['-e', `tell application "Finder" to delete { POSIX file "${epic}" }`],
      ['-e', script(epic).replace(' }', `, POSIX file ${JSON.stringify(other)} }`)],
      ...[
        root,
        other,
        `${epic}/4`,
        `${epic}/../3`,
        `${root}//3`,
        `${epic}/`,
        ...['03', '5', '6', '7', '8'].map((id) => path.join(root, id)),
      ].map((dir) => ['-e', script(dir)]),
    ]) {
      await expect(trashEpic(fixture, args)).rejects.toThrow();
    }
    renameSync(root, root + '-saved');
    symlinkSync(path.dirname(other), root);
    await expect(trashEpic(fixture, valid)).rejects.toThrow();
    expect(existsSync(other)).toBe(true);
    rmSync(root);
    renameSync(root + '-saved', root);
    expect(readdirSync(bin)).toEqual(['osascript']);
    const result = invoke(valid);
    expect(result.stderr.toString()).toBe('');
    expect(result.exitCode).toBe(0);
    expect(existsSync(epic)).toBe(false);
    const moved = readdirSync(bin).find((name) => name.startsWith('moved-'))!;
    expect(existsSync(path.join(bin, moved, '3/index.md'))).toBe(true);
  } finally {
    if (previous === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previous;
    rmSync(stack, { recursive: true, force: true });
  }
});
