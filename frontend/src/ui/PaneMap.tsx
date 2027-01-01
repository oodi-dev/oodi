import { Menu as Base } from '@base-ui/react/menu';
import { useLayoutEffect, useRef, useState } from 'react';
import { computeRectsAndDividers } from '../state/layout';
import type { LayoutNode } from '../state/types';
import { BaseButton } from './Button';
import { cn } from './cn';
import { Menu, MenuGroup, MenuItem } from './Menu';
import { PaneLayout } from './Screen';
import { StateDot, type DotShape } from './StateDot';
import { Text } from './Text';

interface Choices {
  /** In layout order, as numbered on the computer. */
  panes: { id: string; title: string; shape: DotShape; label: string }[];
  active?: string;
  onSelect: (id: string) => void;
}

export function PaneItems({ panes, active, onSelect }: Choices) {
  if (panes.length < 2) return null;
  return (
    <MenuGroup label="Panes in this window">
      {panes.map(({ id, title, shape, label }, number) => (
        <MenuItem
          key={id}
          wraps
          icon={<StateDot shape={shape} />}
          description={label}
          aria-current={id === active || undefined}
          meta={id === active && <Text variant="supporting">Here</Text>}
          onClick={() => onSelect(id)}
        >
          {`Pane ${number}${title ? `, ${title}` : ''}`}
        </MenuItem>
      ))}
    </MenuGroup>
  );
}

interface Split extends Choices {
  layout: LayoutNode;
}

export function PaneMap({ name, header, ...split }: Split & { name: string; header?: boolean }) {
  const { layout, panes, active } = split;
  const number = panes.findIndex(({ id }) => id === active) + 1;
  const count = panes.length;
  return (
    <Menu
      sheet
      label={`Panes in ${name}`}
      trigger={
        <BaseButton
          variant="ghost"
          className="min-h-11 min-w-11 px-1.5"
          aria-label={header ? `Pane ${number} of ${count}. Show the panes` : `${count} panes in ${name}`}
        >
          <PaneLayout layout={layout} active={active} />
          {header && (
            <Text variant="supporting" tabular>
              {number}/{count}
            </Text>
          )}
        </BaseButton>
      }
    >
      <MapItems {...split} />
    </Menu>
  );
}

function MapItems({ layout, ...choices }: Split) {
  const { panes, active, onSelect } = choices;
  const map = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const box = map.current!;
    const measure = () => {
      const { width, height } = box.getBoundingClientRect();
      setSize({ width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  const { rects } = computeRectsAndDividers(layout, { top: 0, left: 0, ...size }, new Map());
  const list = rects.some(({ width, height }) => width < 44 || height < 44);
  return (
    <>
      {/* Keep measuring the available map as the phone turns, even while showing the list. */}
      <div className={list ? 'h-0 overflow-hidden px-2' : 'my-1 px-2'}>
        <div ref={map} className="relative aspect-[16/10] w-full max-h-[55dvh]">
          {!list &&
            rects.map(({ paneId, left, top, width, height }, number) => {
              const { title, shape, label } = panes[number];
              const current = paneId === active;
              return (
                <Base.Item
                  key={paneId}
                  aria-label={`Pane ${number}, ${title ? title + ', ' : ''}${label}`}
                  aria-current={current || undefined}
                  onClick={() => onSelect(paneId)}
                  style={{ left, top, width, height }}
                  className="group absolute cursor-pointer p-0.5 rounded-md focus-ring-inset select-none"
                >
                  <span
                    className={cn(
                      'flex h-full flex-col items-start justify-center overflow-hidden rounded-md px-1 text-start type-supporting group-data-highlighted:veil-hover',
                      width >= 96 && 'px-2.5',
                      height >= 60 && 'justify-start py-2.5',
                      current
                        ? 'bg-accent-muted inset-ring-2 inset-ring-accent on-selected'
                        : 'bg-body inset-ring inset-ring-border-strong',
                    )}
                  >
                    <span
                      className={cn(
                        'btm-mono w-full leading-4',
                        height >= 80 ? 'line-clamp-2 wrap-anywhere' : 'truncate',
                      )}
                    >
                      {number} {title}
                    </span>
                    <span className="flex w-full items-center gap-1 text-secondary leading-4">
                      <StateDot shape={shape} />
                      <span className="truncate">{label}</span>
                    </span>
                  </span>
                </Base.Item>
              );
            })}
        </div>
      </div>
      {list && <PaneItems {...choices} />}
    </>
  );
}
