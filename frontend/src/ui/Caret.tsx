/** Where typed text goes, in a line that isn't a text field, such as Neovim's command line. */
export function Caret() {
  return (
    <span aria-hidden className="-me-0.5 animate-attention border-s-2 border-accent">
      {'\u200b'}
    </span>
  );
}
