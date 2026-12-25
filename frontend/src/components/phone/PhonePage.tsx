import { useEffect, useRef, type ReactNode } from 'react';
import { useKeptScroll } from '../../hooks/useKept';
import { Card } from '../../ui/Card';
import { List, ListRow } from '../../ui/ListRow';
import { Place, Screen, type PlaceProps } from '../../ui/Screen';
import { Heading, Text } from '../../ui/Text';
import { ReconnectingIndicator } from '../ConnectionBanner';

/** A place only phones have, over the windows. It scrolls, and Back restores how far. */
export function PhonePage({
  place,
  bar,
  flush = false,
  children,
}: {
  place: PlaceProps;
  bar: ReactNode;
  /** One thing that fills the page and scrolls by itself. */
  flush?: boolean;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useKeptScroll(root, true);
  // Screen readers start at the place's name.
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  return (
    <div ref={root} className="btm-toolbar-glass absolute inset-0" data-phone-page>
      <Screen place={<Place {...place} headingRef={heading} />} bar={bar} status={<ReconnectingIndicator />}>
        {flush ? (
          <div className="flex h-full min-h-0 flex-col">{children}</div>
        ) : (
          <div
            data-keep-scroll="page"
            className="relative flex h-full flex-col gap-5 overflow-y-auto overscroll-contain px-3 py-4"
          >
            {children}
          </div>
        )}
      </Screen>
    </div>
  );
}

export function PhoneSection({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1.5">
      <Heading level={2} size={5} className="px-1">
        {title} {count !== undefined && <Text variant="supporting">{count}</Text>}
      </Heading>
      <Card className="p-1">
        <List aria-label={title}>{children}</List>
      </Card>
    </section>
  );
}

/** One that a page's Details name. */
export function Fact({ name, mono = false, children }: { name: string; mono?: boolean; children: ReactNode }) {
  return (
    <ListRow
      align="start"
      title={<span className="wrap-anywhere">{name}</span>}
      description={
        <Text variant="inherit" mono={mono} className="wrap-anywhere">
          {children}
        </Text>
      }
    />
  );
}
