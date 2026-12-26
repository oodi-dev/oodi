import { Text } from '../Text';

const VARIANTS = ['body', 'label', 'supporting', 'large', 'code'] as const;
const COLORS = ['primary', 'secondary', 'accent', 'warning', 'error'] as const;
const LONG =
  'Waits for the checks, merges the pull request and removes the workspace. If a check fails, the agent hears about it and fixes it before the next review.';

export default function Texts() {
  return (
    <>
      <div className="flex flex-col gap-3">
        {VARIANTS.map((variant) => (
          <div key={variant} className="flex flex-wrap items-baseline gap-x-4">
            <Text variant="supporting" mono className="w-24">
              {variant}
            </Text>
            <Text variant={variant}>Three tasks need you</Text>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-4">
        {COLORS.map((color) => (
          <Text key={color} color={color}>
            {color}
          </Text>
        ))}
      </div>
      <div className="flex flex-wrap gap-4">
        <Text weight="medium">Medium</Text>
        <Text weight="semibold">Semibold</Text>
        <Text weight="bold">Bold</Text>
        <Text mono>feature/login</Text>
        <Text mono weight="semibold">
          feature/login
        </Text>
        <Text variant="label" mono>
          feature/label
        </Text>
        <Text variant="large" mono>
          feature/large
        </Text>
      </div>
      <Text variant="compact">
        Confirm{' '}
        <Text variant="inherit" strike>
          old
        </Text>{' '}
        <Text variant="inherit" underline>
          new
        </Text>
      </Text>
      <div className="flex flex-wrap gap-3 btm-mono">
        {(['blue', 'cyan', 'green', 'red', 'purple', 'yellow'] as const).map((color) => (
          <Text key={color} sans color={color}>
            {color}
          </Text>
        ))}
      </div>
      <Text as="p">
        In <Text variant="inherit" mono children="~/repos/oodi" />,{' '}
        <Text variant="inherit" color="secondary" tabular children="T431" /> is part of another text.
      </Text>
      <div className="flex max-w-xs flex-col gap-3">
        <Text lines={1}>{LONG}</Text>
        <Text variant="supporting" lines={2}>
          {LONG}
        </Text>
        <Text variant="supporting" lines={3}>
          {LONG}
        </Text>
      </div>
      <div className="rounded-md bg-accent-bg p-3 text-on-accent">
        <Text color="inherit">Inherits the ink of its fill</Text>
      </div>
    </>
  );
}
