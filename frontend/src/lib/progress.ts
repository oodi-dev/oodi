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
export function roundedPercent(value: number, decimals: 0 | 2 = 0) {
  const rounded = Number(value.toFixed(decimals));
  if (rounded === 0 && value > 0) return decimals ? '<0.01%' : '<1%';
  if (rounded === 100 && value < 100) return decimals ? '>99.99%' : '>99%';
  return `${rounded}%`;
}
