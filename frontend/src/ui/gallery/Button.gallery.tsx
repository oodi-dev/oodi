import { ArrowLeft, Plus } from 'lucide-react';
import { useState } from 'react';
import { Button, ButtonLink } from '../Button';
import { Heading, Text } from '../Text';
import { States } from './States';

const VARIANTS = ['primary', 'secondary', 'ghost', 'destructive', 'floating'] as const;
const SIZES = ['sm', 'md', 'lg'] as const;

export default function Buttons() {
  return (
    <>
      <SaveExample />
      <States states={['rest', 'hover', 'focus', 'pressed', 'disabled', 'loading']}>
        {(state) => (
          <div className="flex flex-wrap gap-3">
            {VARIANTS.map((variant) => (
              <Button
                key={variant}
                variant={variant}
                disabled={state === 'disabled'}
                loading={state === 'loading'}
                className="capitalize"
              >
                {variant}
              </Button>
            ))}
          </div>
        )}
      </States>
      <Heading level={3}>Sizes</Heading>
      {SIZES.map((size) => (
        <div key={size} className="flex flex-wrap items-center gap-3">
          <Button size={size}>Cancel</Button>
          <Button size={size} variant="primary" icon={<Plus />}>
            New task
          </Button>
          <Button size={size} variant="ghost" icon={<ArrowLeft />}>
            Back
          </Button>
        </div>
      ))}
      <Heading level={3}>Pressed, cut off, and a link</Heading>
      <div className="flex max-w-xs flex-wrap gap-3">
        <Button variant="ghost" aria-pressed>
          Claude
        </Button>
        <Button icon={<Plus />}>A label that is wider than its place is cut off</Button>
        <ButtonLink href="https://github.com/oodi-dev/oodi" target="_blank">
          Open the pull request
        </ButtonLink>
      </div>
      <div className="flex max-w-xs items-center gap-2">
        <Text lines={1}>Text beside a button is cut off first</Text>
        <Button>Reopen epic</Button>
      </div>
      <IconOnlyExample />
      <Button shortcut="esc" className="self-start">
        Close
      </Button>
      <Button disabled tooltip="E44 is closed: reopen it first" className="self-start">
        Start
      </Button>
    </>
  );
}

function SaveExample() {
  const [saved, setSaved] = useState(0);
  const [loading, setLoading] = useState(false);
  return (
    <form
      className="flex flex-wrap items-center gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        setSaved(saved + 1);
        setLoading(true);
      }}
    >
      <Button type="submit" variant="primary" loading={loading} shortcut="mod+enter" tooltip="Save the draft">
        Save
      </Button>
      <Button disabled={!loading} onClick={() => setLoading(false)}>
        Finish
      </Button>
      <Text color="secondary" tabular>
        Saved {saved}×. Pressing Save again before you finish does nothing.
      </Text>
    </form>
  );
}

function IconOnlyExample() {
  const [narrow, setNarrow] = useState(true);
  return (
    <Button iconOnly={narrow} icon={<Plus />} className="self-start" onClick={() => setNarrow(!narrow)}>
      Icon only without room
    </Button>
  );
}
