/** Stand in for trash's Finder command only in the disposable macOS Epics stack. */
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function directory(dir: string) {
  const stat = lstatSync(dir, { bigint: true });
  assert(stat.isDirectory() && realpathSync(dir) === dir);
  return `${stat.dev}:${stat.ino}`;
}

export function installEpicTrash(dir: string) {
  const stack = realpathSync(dir);
  assert(!stack.includes(path.delimiter));
  const root = path.join(stack, 'state/oodi/epics');
  for (const folder of [path.join(stack, 'state'), path.dirname(root), root]) mkdirSync(folder, { mode: 0o700 });
  const bin = path.join(stack, 'epic-trash');
  mkdirSync(bin, { mode: 0o700 });
  const fixture = { stack, root: directory(root), bin: directory(bin) };
  // Bun misreads backslashes in the cwd and consumes a leading -- in script arguments.
  writeFileSync(
    path.join(bin, 'osascript'),
    `#!/bin/sh
cd / || exit 1
exec bun - osascript "$@" <<'JS'
import { trashEpic } from ${JSON.stringify(import.meta.path)};
try {
  await trashEpic(${JSON.stringify(fixture)}, process.argv.slice(3));
} catch (error) {
  console.error(error.message.split('\\n')[0]);
  process.exit(1);
}
JS
`,
    { flag: 'wx', mode: 0o700 },
  );
  return { bin, fixture };
}

export async function trashEpic(fixture: { stack: string; root: string; bin: string }, args: string[]) {
  const { stack } = fixture;
  const bin = path.join(stack, 'epic-trash');
  const state = path.join(stack, 'state');
  const root = path.join(state, 'oodi/epics');
  assert.equal(realpathSync(process.env.XDG_STATE_HOME!), state);
  assert.equal(directory(root), fixture.root);
  assert.equal(directory(bin), fixture.bin);

  assert(args.length === 2 && args[0] === '-e', 'Unexpected Finder command');
  const id = args[1].match(/\/([1-9][0-9]*)" \}$/)?.[1];
  assert(id && Number.isSafeInteger(Number(id)), 'Expected a numbered epic folder');
  const source = path.join(root, id);
  // Match trash's esc_quote without interpreting any caller-supplied script.
  const escaped = source.replace(/["\\]/g, '\\$&');
  assert.equal(args[1], `tell application "Finder" to delete { POSIX file "${escaped}" }`, 'Unexpected Finder command');
  directory(source);
  directory(path.join(source, '.git'));
  assert(lstatSync(path.join(source, 'index.md')).isFile());

  const hold = path.join(bin, `hold-${id}`);
  if (existsSync(hold)) {
    writeFileSync(`${hold}.entered`, '', { flag: 'wx' });
    const deadline = performance.now() + 10_000;
    while (existsSync(hold)) {
      if (performance.now() >= deadline) throw new Error('Trash hold was never released');
      await Bun.sleep(50);
    }
    throw new Error('Simulated Trash refusal');
  }

  const destination = mkdtempSync(path.join(bin, 'moved-'));
  renameSync(source, path.join(destination, id));
}
