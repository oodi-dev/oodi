import { EMPTY_SWATCH, splitColor, withAlpha } from '../lib/swatchColor';

/**
 * The browser's color picker for a CSS color value. It picks only RGB, so a
 * translucent value keeps its alpha; a fully transparent one becomes opaque.
 */
export function ColorSwatch({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const color = splitColor(value);
  return (
    <input
      type="color"
      aria-label={label}
      title={label}
      value={color?.rgb ?? EMPTY_SWATCH}
      onChange={(e) => onChange(withAlpha(e.target.value, color?.alpha ?? 1))}
      className="btm-color-swatch size-5 rounded-sm cursor-pointer appearance-none border-0 bg-transparent p-0 focus-ring pointer-coarse:size-8"
    />
  );
}
