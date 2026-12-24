import { Check, CircleAlert, Copy } from 'lucide-react';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Button, IconButton, type ButtonProps } from './Button';

/**
 * Without HTTPS, browsers have no `navigator.clipboard`, only the command, which copies the selection.
 * The text is selected beside the button, as a dialog takes the focus back from outside it.
 */
function copyByCommand(text: string, button: Element): boolean {
  const focused = document.activeElement;
  const selection = document.getSelection();
  const range = selection?.isCollapsed === false ? selection.getRangeAt(0) : undefined;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  // Not `sr-only`, whose `nowrap` copies runs of spaces as one.
  field.className = 'fixed opacity-0';
  button.after(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return document.execCommand('copy');
  } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    if (range) {
      selection!.removeAllRanges();
      selection!.addRange(range);
    }
  }
}

type Text = string | (() => Promise<string>);

async function copyText(text: Text, button: Element): Promise<boolean> {
  if (typeof text !== 'string') return copyLater(text, button);
  // The command only works during the press, so not after waiting for a missing API.
  if (!navigator.clipboard?.writeText) return copyByCommand(text, button);
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyByCommand(text, button);
  }
}

/** Safari only allows copying within the press, so it gets the text as a promise. */
async function copyLater(load: () => Promise<string>, button: Element): Promise<boolean> {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined')
      return await copyText(await load(), button);
    const text = load().then((value) => new Blob([value], { type: 'text/plain' }));
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]);
    return true;
  } catch {
    return false;
  }
}

const ICONS = { idle: Copy, copied: Check, failed: CircleAlert };
const MESSAGES = { idle: '', copied: 'Copied', failed: 'Couldn’t copy' };

export interface CopyButtonProps extends Pick<ButtonProps, 'variant' | 'size' | 'className' | 'disabled'> {
  /** What it copies, or a function that gets it, for a value made on each press. */
  text: Text;
  /** Names it if several are in view, such as `Copy address`. */
  label?: string;
  /** Shows the label beside the icon. */
  showLabel?: boolean;
}

/** Copies text. Its icon says for two seconds how that went. */
export function CopyButton({ text, label = 'Copy', showLabel = false, ...props }: CopyButtonProps) {
  const [state, setState] = useState<keyof typeof ICONS>('idle');
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async (event: MouseEvent<HTMLElement>) => {
    const copied = await copyText(text, event.currentTarget);
    setState(copied ? 'copied' : 'failed');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 2000);
  };
  const Icon = ICONS[state];
  return (
    <>
      {showLabel ? (
        <Button icon={<Icon aria-hidden />} onClick={(event) => void copy(event)} {...props}>
          {label}
        </Button>
      ) : (
        <IconButton icon={<Icon aria-hidden />} label={label} onClick={(event) => void copy(event)} {...props} />
      )}
      <span aria-live="polite" className="sr-only">
        {MESSAGES[state]}
      </span>
    </>
  );
}
