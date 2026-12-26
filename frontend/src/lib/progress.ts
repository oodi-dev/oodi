/** Work shown as a progress card: Neovim progress-messages, language server `$/progress`. */
export interface Progress {
  id: string;
  text: string;
  title: string;
  source: string;
  status: 'running' | 'success' | 'failed' | 'cancel';
  percent: number | null;
  /** Shortly after finishing, or once stale. */
  expires: number;
}

/** How long a finished card stays. */
export const PROGRESS_DONE_MS = 1500;

/** A short reading without rounding unfinished work to either endpoint. */
export function roundedPercent(value: number) {
  const rounded = Math.round(value);
  if (rounded === 0 && value > 0) return '<1%';
  if (rounded === 100 && value < 100) return '>99%';
  return `${rounded}%`;
}
