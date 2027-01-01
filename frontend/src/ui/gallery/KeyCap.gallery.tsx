import { Cap, KeyCap } from '../KeyCap';
import { Text } from '../Text';

const KEYS = ['x', 'X', '1', 'esc', 'enter', 'space', 'tab', 'pagedown', 'up', 'C-p', 'ctrl+shift+f', 'mod+enter'];

export default function KeyCaps() {
  return (
    <>
      <div className="flex flex-wrap items-center gap-4">
        {KEYS.map((keys) => (
          <KeyCap key={keys} keys={keys} />
        ))}
      </div>
      <Text as="p">
        Press <KeyCap keys="C-b" /> <KeyCap keys="?" /> to see all keys.
      </Text>
      <div className="flex items-center gap-3 self-start rounded-md bg-accent-muted p-3 on-selected">
        <Text>On a selected row</Text>
        <KeyCap keys="enter" />
      </div>
      <div role="group" aria-label="Key overlay" className="flex flex-wrap items-center gap-3">
        <Text>Pressed keys, over the app</Text>
        <Cap size="lg">C-a</Cap>
        <Cap size="lg">%</Cap>
        <span role="img" aria-label="Command+Enter" className="flex items-center gap-1">
          <Cap size="lg">⌘</Cap>
          <Cap size="lg">⏎</Cap>
        </span>
      </div>
    </>
  );
}
