import { ImageOff, X } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { IconButton } from './Button';
import { cn } from './cn';

export interface ThumbnailProps extends Omit<ComponentProps<'div'>, 'children'> {
  src: string;
  /** The image's name, which also names the button that removes it. */
  name: string;
  onRemove?: () => void;
  /** The one that the screen says more about, such as its full name. */
  selected?: boolean;
}

/** A small square preview of an image, such as one to send. */
export function Thumbnail({ src, name, onRemove, selected = false, className, ...props }: ThumbnailProps) {
  // The source, as another one may load.
  const [failed, setFailed] = useState<string>();
  return (
    <div data-thumbnail className={cn('group/thumbnail relative aspect-square w-16 shrink-0', className)} {...props}>
      <div
        className={cn(
          'size-full overflow-hidden rounded-md border bg-muted',
          selected ? 'border-accent-bg outline-2 -outline-offset-2 outline-accent-bg' : 'border-border',
        )}
      >
        {failed === src ? (
          <div role="img" aria-label={name} className="grid size-full place-items-center text-secondary">
            <ImageOff aria-hidden className="size-5" />
          </div>
        ) : (
          <img src={src} alt={name} onError={() => setFailed(src)} className="size-full object-cover" />
        )}
      </div>
      {onRemove && (
        // A finger can't hover, so there it always shows.
        <span className="absolute end-1 top-1 flex pointer-coarse:top-3 pointer-coarse:end-3 pointer-fine:opacity-0 group-focus-within/thumbnail:opacity-100 group-hover/thumbnail:opacity-100">
          <IconButton
            size="xs"
            variant="floating"
            icon={<X />}
            label={`Remove ${name}`}
            className="pointer-coarse:after:-inset-x-3"
            tooltip={false}
            onClick={onRemove}
          />
        </span>
      )}
    </div>
  );
}
