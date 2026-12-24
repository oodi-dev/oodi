import { ExternalLink } from 'lucide-react';
import type { ComponentProps } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { cn } from './cn';

type Native = Omit<ComponentProps<'a'>, 'href'>;
export type LinkProps = Native &
  (
    | {
        /** A page of oodi, without reloading. `target="_blank"` opens it beside this one. */
        to: string;
        href?: never;
        bare?: never;
      }
    | {
        /** Another site, in a new tab, with an icon that says so. */
        href: string;
        /** Preserve the exact text of Markdown links. */
        bare?: boolean;
        to?: never;
      }
  );

const link =
  'focus-ring rounded-sm text-accent underline-offset-2 hover:underline [&_svg]:ms-0.5 [&_svg]:inline [&_svg]:size-3';

/** A link in text, in its size and weight. A page beside buttons is a `ButtonLink`. */
export function Link({ to, href, bare, className, children, ...props }: LinkProps) {
  if (to !== undefined)
    return (
      <RouterLink
        to={to}
        rel={props.target === '_blank' ? 'noopener' : undefined}
        className={cn(link, className)}
        {...props}
      >
        {children}
      </RouterLink>
    );
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cn(link, className)} {...props}>
      {children}
      {!bare && (
        <>
          <ExternalLink aria-hidden />
          <span className="sr-only"> (opens in a new tab)</span>
        </>
      )}
    </a>
  );
}

/** An action on a name in text, such as opening a document in place. */
export function ActionLink({ mono, className, ...props }: ComponentProps<'button'> & { mono?: boolean }) {
  return (
    <button
      type="button"
      className={cn(link, 'cursor-pointer text-start wrap-anywhere', mono && 'btm-mono', className)}
      {...props}
    />
  );
}
