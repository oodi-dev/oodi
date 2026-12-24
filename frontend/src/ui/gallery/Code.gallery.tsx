import { Banner } from '../Banner';
import { Code } from '../Code';
import { Text } from '../Text';

export default function InlineCode() {
  return (
    <>
      <Text as="p">
        Run <Code>oodi task create --epic 44</Code>, or set <Code>animations = false</Code> in the config.
      </Text>
      <Text as="p" variant="supporting" className="max-w-xs">
        A long one wraps: <Code>/Users/ada/.local/state/oodi/epics/44/new-dialog/planner-after.png</Code>
      </Text>
      <Banner status="warning" title="Agents run without a sandbox">
        Set <Code>permissions</Code> to change it.
      </Banner>
      <div className="rounded-md bg-accent-muted p-3 on-selected">
        <Text>
          On a selected row: <Code>just dev</Code>
        </Text>
      </div>
    </>
  );
}
