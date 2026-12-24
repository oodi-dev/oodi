import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';
import { InfoTip } from './InfoTip';

const HUES = {
  blue: 'text-blue-vivid',
  orange: 'text-orange-vivid',
  purple: 'text-purple-vivid',
  teal: 'text-teal-vivid',
};
const rail = cva('flex flex-col gap-3 border-l-2 pl-4 pointer-coarse:pl-3', {
  variants: {
    hue: {
      blue: 'border-blue-ring',
      orange: 'border-orange-ring',
      purple: 'border-purple-ring',
      teal: 'border-teal-ring',
    },
  },
});

export interface FormSectionProps extends Omit<ComponentProps<'div'>, 'title'>, Required<VariantProps<typeof rail>> {
  /** The category's color, for the icon and the rail. */
  hue: keyof typeof HUES;
  icon: ReactNode;
  title: string;
  /** Opens from a button named `About <title>`. */
  tip?: ReactNode;
  /** At the end of the title's line: what turns the section on, or adds to it. */
  actions?: ReactNode;
}

/** One part of a longer form, its fields along a rail in its color. */
export function FormSection({ hue, icon, title, tip, actions, className, children, ...props }: FormSectionProps) {
  return (
    <div role="group" aria-label={title} className={cn('flex min-w-0 flex-col gap-2', className)} {...props}>
      <div className="flex min-h-control-sm items-center gap-2 pointer-coarse:min-h-11">
        <span aria-hidden className={cn('flex shrink-0 [&_svg]:size-4', HUES[hue])}>
          {icon}
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1">
          <span className="type-label text-primary">{title}</span>
          {tip != null && <InfoTip label={`About ${title.toLowerCase()}`}>{tip}</InfoTip>}
        </span>
        {actions}
      </div>
      {children != null && children !== false && <div className={rail({ hue })}>{children}</div>}
    </div>
  );
}
