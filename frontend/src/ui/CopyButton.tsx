import { Check, CircleAlert, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, IconButton, type ButtonProps } from './Button';

/** Without HTTPS, browsers have no `navigator.clipboard`, only the command. */
function copyByCommand(text: string): boolean {
  let copied = false;
  const write = (event: ClipboardEvent) => {
    event.clipboardData?.setData('text/plain', text);
    event.preventDefault();
    event.stopImmediatePropagation();
    copied = true;
  };
  window.addEventListener('copy', write, true);
  try {
    return document.execCommand('copy') && copied;
  } finally {
    window.removeEventListener('copy', write, true);
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyByCommand(text);
  }
}

const ICONS = { idle: Copy, copied: Check, failed: CircleAlert };
const MESSAGES = { idle: '', copied: 'Copied', failed: 'Couldn’t copy' };

export interface CopyButtonProps extends Pick<ButtonProps, 'variant' | 'size' | 'className'> {
  /** What it copies. */
  text: string;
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
  const copy = async () => {
    const copied = await copyText(text);
    setState(copied ? 'copied' : 'failed');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 2000);
  };
  const Icon = ICONS[state];
  return (
    <>
      {showLabel ? (
        <Button icon={<Icon aria-hidden />} onClick={() => void copy()} {...props}>
          {label}
        </Button>
      ) : (
        <IconButton icon={<Icon aria-hidden />} label={label} onClick={() => void copy()} {...props} />
      )}
      <span aria-live="polite" className="sr-only">
        {MESSAGES[state]}
      </span>
    </>
  );
}
