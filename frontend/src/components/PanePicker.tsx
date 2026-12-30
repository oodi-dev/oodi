import { Check } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WidgetRequest } from '../generated/protocol';
import { isCancelKey, usePaneWidget, type PaneWidgetProps } from '../hooks/usePaneWidget';
import { usePressHint } from '../hooks/usePressHint';
import { filterPick, pickHaystack, pickLabel } from '../lib/pickFilter';
import { stepIndex } from '../lib/utils';
import { Card } from '../ui/Card';
import { TextInput } from '../ui/Field';
import { KeyHint } from '../ui/KeyHint';
import { List, ListRow } from '../ui/ListRow';
import { isComposing } from '../ui/keys';
import { Text } from '../ui/Text';

/** Rows drawn; the count and a final row say when there are more. */
const MAX_ROWS = 200;

type PickRequest = Extract<WidgetRequest, { type: 'pick' }>;

/** `oodi pick`: a filterable menu at the pane's cursor. Keys reach it through `term.focus()`. */
export function PanePicker(props: PaneWidgetProps) {
  const { term } = props;
  const { request, failed, measured, answer, cardRef, cardProps } = usePaneWidget<PickRequest>(props);
  // Until the user types, the request's query, which arrives after the widget.
  const [edited, setEdited] = useState<string | null>(null);
  const query = edited ?? request?.query ?? '';
  const [selected, setSelected] = useState(0);
  const [marked, setMarked] = useState<ReadonlySet<number>>(new Set());
  const multi = request?.multi ?? false;
  const pressHint = usePressHint(cardRef);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    term.setFocusTarget(inputRef.current);
  }, [term]);

  const items = request?.items;
  const haystacks = useMemo(() => (items ?? []).map(pickHaystack), [items]);
  const noSort = request?.no_sort;
  const { indices, total } = useMemo(
    () => filterPick(haystacks, measured ? query : '', MAX_ROWS, noSort),
    [haystacks, query, measured, noSort],
  );

  useLayoutEffect(() => {
    scrollRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected, indices]);

  const toggleMark = (index: number) => {
    setMarked((current) => {
      const next = new Set(current);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (isComposing(e.nativeEvent)) return;
    const step = (delta: number) => {
      e.preventDefault();
      setSelected((index) => stepIndex(index, delta, indices.length, true));
    };
    if (multi && e.key === 'Tab') {
      if (indices.length) toggleMark(indices[selected]);
      step(e.shiftKey ? -1 : 1);
    } else if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n') || (e.key === 'Tab' && !e.shiftKey)) step(1);
    else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p') || (e.key === 'Tab' && e.shiftKey)) step(-1);
    else if (isCancelKey(e)) {
      e.preventDefault();
      answer(null);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (marked.size) answer({ type: 'pick', indices: [...marked] });
      else if (indices.length) answer({ type: 'pick', indices: [indices[selected]] });
    }
  };

  return (
    <Card {...cardProps}>
      <div className="flex shrink-0 items-center gap-2">
        <TextInput
          ref={inputRef}
          label={request?.prompt ?? 'Filter'}
          hideLabel
          size="sm"
          mono
          placeholder={request?.prompt ?? 'Filter'}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          value={query}
          onChange={(value) => {
            setEdited(value);
            setSelected(0);
          }}
          onKeyDown={onKeyDown}
          className="flex-1"
        />
        <Text variant="supporting" tabular className="whitespace-nowrap">
          {marked.size > 0 && `${marked.size} marked · `}
          {total}/{items?.length ?? 0}
        </Text>
      </div>
      <div
        ref={scrollRef}
        className="relative -mx-1 max-h-80 min-h-0 flex-1 overflow-y-auto"
        onMouseDown={(e) => e.preventDefault()}
      >
        {failed ? (
          <Text as="p" variant="supporting" className="px-1">
            Couldn't load this list. Esc cancels.
          </Text>
        ) : (
          <List aria-label={request?.prompt ?? 'Choices'}>
            {indices.map((index, row) => (
              <ListRow
                key={index}
                media={
                  multi && (
                    <span className="flex size-4">
                      {marked.has(index) && <Check role="img" aria-label="Marked" className="size-full" />}
                    </span>
                  )
                }
                title={
                  // The label stays whole; the description gives way.
                  <span className="flex min-w-0 items-center justify-between gap-3">
                    <Text variant="code" lines={1} className="max-w-full shrink-0">
                      {pickLabel(items![index].label)}
                    </Text>
                    {items![index].description && (
                      <Text variant="supporting" mono lines={1}>
                        {items![index].description}
                      </Text>
                    )}
                  </span>
                }
                selected={row === selected}
                cursor={row === selected}
                onClick={() => {
                  if (!multi) return answer({ type: 'pick', indices: [index] });
                  setSelected(row);
                  toggleMark(index);
                }}
              />
            ))}
          </List>
        )}
        {total > indices.length && (
          <Text as="p" variant="supporting" className="px-2">
            {total - indices.length} more; type to narrow
          </Text>
        )}
      </div>
      {multi && (
        <div className="flex shrink-0 gap-4.5">
          <KeyHint keys={['tab']} label="mark" onPress={pressHint} />
          <KeyHint keys={['enter']} label="choose" onPress={pressHint} />
        </div>
      )}
    </Card>
  );
}
