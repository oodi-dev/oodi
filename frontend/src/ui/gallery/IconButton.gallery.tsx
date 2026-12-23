import { Eye, FolderOpen, GitBranch, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { IconButton } from '../Button';
import { Heading } from '../Text';
import { States } from './States';

const VARIANTS = ['ghost', 'secondary', 'primary', 'destructive', 'floating'] as const;

export default function IconButtons() {
  const [shown, setShown] = useState(true);
  return (
    <>
      <States states={['rest', 'hover', 'focus', 'pressed', 'disabled', 'loading']}>
        {(state) => (
          <div className="flex flex-wrap gap-3">
            {VARIANTS.map((variant) => (
              <IconButton
                key={variant}
                variant={variant}
                label={`Remove, ${variant}`}
                icon={<Trash2 />}
                disabled={state === 'disabled'}
                loading={state === 'loading'}
              />
            ))}
          </div>
        )}
      </States>
      <Heading level={3}>Sizes, with a key and as a toggle</Heading>
      <div className="flex flex-wrap items-center gap-1">
        <IconButton size="sm" label="File browser" icon={<FolderOpen />} shortcut="C-f" />
        <IconButton size="sm" label="Git mode" icon={<GitBranch />} shortcut="C-g" />
        <IconButton size="md" label="Close" icon={<X />} shortcut="esc" />
        <IconButton size="lg" label="Close search" icon={<X />} tooltip={false} />
        <IconButton label="Live pane" icon={<Eye />} aria-pressed={shown} onClick={() => setShown(!shown)} />
      </div>
    </>
  );
}
