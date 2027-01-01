import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import type { PaneTerminal } from '../lib/paneTerminal';
import { PHONE_QUERY } from '../lib/touch';
import { Button, type ButtonProps } from '../ui/Button';
import { cn } from '../ui/cn';
import { Text } from '../ui/Text';
import { useMediaQuery } from '../ui/useMediaQuery';

const LABEL = 'Scroll to bottom';
const format = new Intl.NumberFormat('en-US').format;

interface Props extends Pick<ButtonProps, 'variant' | 'className'> {
  term: PaneTerminal;
}

/** While a terminal is scrolled up, how far: lines above the bottom / lines of scrollback. A press goes back down. */
export function ScrollPosition({ term, variant, className }: Props) {
  const phone = useMediaQuery(PHONE_QUERY);
  const [shown, setShown] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    if (phone) return setShown(false);
    // Written in place: nothing renders per scroll event or frame of output.
    const update = () => {
      const position = term.scrollPosition();
      setShown(!!position);
      if (!position || !textRef.current) return;
      const text = `${format(position.above)} / ${format(position.total)}`;
      if (textRef.current.textContent === text) return;
      textRef.current.textContent = text;
      buttonRef.current?.setAttribute('aria-label', `${LABEL}, ${text}`);
    };
    update();
    const offScroll = term.onScroll(update);
    const offRender = term.onRender(update);
    // A height change within a row neither scrolls nor renders.
    const observer = new ResizeObserver(update);
    observer.observe(term.element);
    return () => {
      offScroll();
      offRender();
      observer.disconnect();
    };
  }, [term, phone, shown]);

  if (!shown) return null;
  return (
    <Button
      ref={buttonRef}
      data-scroll-position
      variant={variant}
      size="xs"
      aria-label={LABEL}
      tooltip={LABEL}
      icon={<ArrowDown aria-hidden className="size-3" />}
      // Fixed, as touch type is taller than the pane's corner strip.
      className={cn('h-5 pointer-events-auto min-w-0 shrink!', className)}
      // The terminal, or its search, keeps the focus.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        // Pressed by keyboard, it goes with the focus.
        if (document.activeElement === event.currentTarget) term.focus();
        term.scrollToBottom();
      }}
    >
      <Text ref={textRef} variant="inherit" tabular />
    </Button>
  );
}
