import { dotPaths } from './dotPaths';
import { dotStroke, PITCH, type Dots } from './dots';

/** A plot on the dot grid, a level dimmer once its values are stale. */
export function DotPlot({
  dots,
  cols,
  rows,
  live = true,
  name,
}: {
  dots: Dots;
  cols: number;
  rows: number;
  live?: boolean;
  name: string;
}) {
  return (
    <svg
      aria-hidden
      data-dot-plot={name}
      width={cols * PITCH}
      height={rows * PITCH}
      {...dotStroke}
      className="block shrink-0"
    >
      {dotPaths(dots, live)}
    </svg>
  );
}
