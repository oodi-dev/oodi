import { useLayoutEffect, useRef, useState } from 'react';
import type { WidgetKind, WidgetRequest } from '../generated/protocol';
import { isCancelKey, usePaneWidget, type PaneWidgetProps } from '../hooks/usePaneWidget';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { TextInput } from '../ui/Field';
import { isComposing } from '../ui/keys';
import { Text } from '../ui/Text';
import { PanePicker } from './PanePicker';

const LOAD_ERROR = "Couldn't load this. Esc cancels.";

export function PaneWidget({ kind, ...props }: PaneWidgetProps & { kind: WidgetKind }) {
  if (kind === 'pick') return <PanePicker {...props} />;
  if (kind === 'confirm') return <PaneConfirm {...props} />;
  return <PaneInput {...props} />;
}

/** `oodi confirm`: a question with Yes and No at the pane's cursor. */
function PaneConfirm(props: PaneWidgetProps) {
  const { term } = props;
  const widget = usePaneWidget<Extract<WidgetRequest, { type: 'confirm' }>>(props);
  const { request, failed, cardRef, cardProps } = widget;
  const [moved, setMoved] = useState<boolean | null>(null);
  const yes = moved ?? request?.default_yes ?? false;
  const yesRef = useRef<HTMLButtonElement>(null);
  const noRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const button = yes ? yesRef.current : noRef.current;
    term.setFocusTarget(button);
    if (cardRef.current?.contains(document.activeElement)) button?.focus();
  }, [term, yes, cardRef]);

  // Nothing is agreed to before the question has been shown.
  const answer = (value: boolean) => {
    if (request) widget.answer({ type: 'confirm', yes: value });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (isCancelKey(e)) {
      e.preventDefault();
      widget.answer(null);
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const key = e.key.toLowerCase();
    if (['ArrowLeft', 'ArrowRight', 'Tab'].includes(e.key)) {
      e.preventDefault();
      setMoved(!yes);
    } else if (key === 'y' || key === 'n' || e.key === 'Enter') {
      e.preventDefault();
      // A key still held from starting the command isn't an answer.
      if (!e.repeat) answer(e.key === 'Enter' ? yes : key === 'y');
    }
  };

  return (
    <Card {...cardProps}>
      <Text as="div" mono className="max-h-80 min-h-0 flex-1 overflow-y-auto wrap-anywhere whitespace-pre-wrap">
        {failed ? LOAD_ERROR : request?.message}
      </Text>
      <div className="flex shrink-0 justify-end gap-2" onKeyDown={onKeyDown}>
        <Button ref={noRef} size="sm" variant={yes ? 'secondary' : 'primary'} onClick={() => answer(false)}>
          No
        </Button>
        <Button ref={yesRef} size="sm" variant={yes ? 'primary' : 'secondary'} onClick={() => answer(true)}>
          Yes
        </Button>
      </div>
    </Card>
  );
}

/** `oodi input`: a line of text at the pane's cursor. */
function PaneInput(props: PaneWidgetProps) {
  const { term } = props;
  const widget = usePaneWidget<Extract<WidgetRequest, { type: 'input' }>>(props);
  const { request, failed, cardProps } = widget;
  const [edited, setEdited] = useState<string | null>(null);
  const value = edited ?? request?.default ?? '';
  const inputRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    term.setFocusTarget(inputRef.current);
  }, [term]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (isComposing(e.nativeEvent)) return;
    if (isCancelKey(e)) {
      e.preventDefault();
      widget.answer(null);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (request) widget.answer({ type: 'input', text: value });
    }
  };

  return (
    <Card {...cardProps} className={`${cardProps.className} w-96`}>
      <TextInput
        ref={inputRef}
        label={request?.prompt ?? 'Text'}
        hideLabel={!request?.prompt}
        size="sm"
        mono
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        value={value}
        onChange={setEdited}
        onKeyDown={onKeyDown}
      />
      {failed && <Text variant="supporting">{LOAD_ERROR}</Text>}
    </Card>
  );
}
