import { ChevronDown, Diamond } from 'lucide-react';
import type { BaseTheme, Theme } from '../../state/types';
import { contrastRatio } from '../color';
import type { Tokens } from '../tokens';
import { checks, type Check } from './contrast';

function Contrast({ name, color, fills, minimum }: Check) {
  const pairs = Object.entries(fills)
    .map(([label, fill]) => ({
      label,
      fill,
      ratio: contrastRatio(color, fill),
    }))
    .sort((a, b) => a.ratio - b.ratio);
  const lowest = pairs[0];
  return (
    <details className="group rounded-lg border border-border">
      <summary className="focus-ring flex cursor-pointer items-center gap-2 rounded-lg p-3 hover:veil-hover">
        <span
          aria-hidden="true"
          className="grid size-12 shrink-0 place-items-center rounded-md type-large"
          style={{ backgroundColor: lowest.fill, color }}
        >
          {minimum === 3 ? <Diamond className="size-4 fill-current" /> : 'Aa'}
        </span>
        <span className="flex flex-1 flex-col">
          <span className="type-label">{name}</span>
          <code className="type-supporting text-secondary">{color}</code>
        </span>
        <span className="font-mono">
          {lowest.ratio < minimum && 'Low '}
          {lowest.ratio.toFixed(2)}:1
        </span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" />
      </summary>
      <ul className="divide-y divide-border border-t border-border px-3">
        {pairs.map(({ label, fill, ratio }) => (
          <li key={label} className="flex items-center gap-2 py-2 type-supporting">
            <span className="size-6 shrink-0 rounded-sm border border-border" style={{ backgroundColor: fill }} />
            <span className="flex-1">
              {label} <code>{fill}</code>
            </span>
            <code>{ratio.toFixed(2)}:1</code>
          </li>
        ))}
      </ul>
    </details>
  );
}

type ScaleProps = { tokens: Tokens };
export function Colors({ tokens, palette, base }: ScaleProps & { palette: Theme; base: BaseTheme }) {
  const pairs = checks(palette, base);
  return (
    <>
      <p className="text-secondary">
        Each sample shows its lowest contrast. Expand it to compare fills, including hover and press.
      </p>
      {[4.5, 3].map((minimum) => (
        <section key={minimum}>
          <h3 className="mb-3 type-large">
            {minimum === 3 ? 'Icons and controls' : 'Text'} · {minimum}:1 minimum
          </h3>
          <div className="grid items-start gap-2 md:grid-cols-2 lg:grid-cols-3">
            {pairs
              .filter((pair) => pair.minimum === minimum)
              .map((pair) => (
                <Contrast key={pair.name} {...pair} />
              ))}
          </div>
        </section>
      ))}
      <h3 className="type-large">Color tokens</h3>
      <ul className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        {Object.entries(tokens)
          .filter(([name]) => /^--(color|on)-/.test(name))
          .map(([name, value]) => (
            <li key={name} className="flex items-center gap-3">
              <span className="size-10 shrink-0 rounded-md border border-border" style={{ backgroundColor: value }} />
              <div className="flex min-w-0 flex-col font-mono type-supporting wrap-anywhere">
                <span>{name}</span>
                <span className="text-secondary">{value}</span>
              </div>
            </li>
          ))}
      </ul>
    </>
  );
}

const roles = [
  'type-heading-1',
  'type-heading-2',
  'type-heading-3',
  'type-heading-4',
  'type-heading-5',
  'type-heading-6',
  'type-large',
  'type-body',
  'type-label',
  'type-supporting',
  'type-code',
];

export function Type({ tokens }: ScaleProps) {
  // Resolve the role's var(--font-…) reference on the preview's type scale.
  const resolve = (value: string) => tokens[value.slice(4, -1) as keyof Tokens];
  return (
    <dl className="divide-y divide-border">
      {roles.map((role) => {
        const name = role.slice('type-'.length);
        const size = resolve(tokens[`--text-${name}-size`]);
        const weight = resolve(tokens[`--text-${name}-weight`]);
        return (
          <div key={role} className="flex flex-wrap items-baseline gap-x-6 gap-y-1 py-3">
            <dt className="w-40 font-mono">{role}</dt>
            <dd className="w-44 type-supporting text-secondary">
              {size} · {weight}
            </dd>
            <dd className={role}>{role === 'type-code' ? 'oodi list-sessions' : 'Three windows open'}</dd>
          </div>
        );
      })}
    </dl>
  );
}

function Scale({ tokens, radius }: ScaleProps & { radius: boolean }) {
  return (
    <dl className="divide-y divide-border">
      {Object.entries(tokens)
        .filter(([name]) => name.startsWith(radius ? '--radius-' : '--spacing-'))
        .map(([name, value]) => (
          <div key={name} className="flex flex-wrap items-center gap-3 py-2 type-code">
            <dt className="w-44">{name}</dt>
            <dd className="flex items-center gap-3">
              <span className="w-20 text-secondary">{value}</span>
              {radius ? (
                <span className="size-12 bg-accent-bg" style={{ borderRadius: value }} />
              ) : (
                <span className="h-4 bg-accent-bg" style={{ width: value }} />
              )}
            </dd>
          </div>
        ))}
    </dl>
  );
}

export function Spacing({ tokens }: ScaleProps) {
  return <Scale tokens={tokens} radius={false} />;
}

export function Radius({ tokens }: ScaleProps) {
  return <Scale tokens={tokens} radius />;
}
