/**
 * Keeps modal dialogs open when the browser won't let them refuse to close.
 *
 * Android's Back, or an Escape the page didn't handle, asks a dialog to close
 * with a `cancel` event. Without other input in between, only the first can be
 * prevented (WebKit and Firefox allow two). The next closes the dialog while
 * React still has it open, leaving it on the page without its backdrop, and
 * typing goes to what was underneath.
 */

/** Open modals, the topmost last. */
let modals: HTMLDialogElement[] = [];

function track(records: MutationRecord[]) {
  for (const { target } of records) {
    if (!(target instanceof HTMLDialogElement)) continue;
    modals = modals.filter((modal) => modal !== target);
    modals.push(target);
  }
  // Also drops those closed or removed since.
  modals = modals.filter((modal) => modal.matches(':modal'));
}

const observer = new MutationObserver(track);

/** The page's open modal dialogs, the topmost last. */
export function openModals(): readonly HTMLDialogElement[] {
  track(observer.takeRecords());
  return modals;
}

/** One request can reach several dialogs, from the top down. Only the first answers it. */
let answered = false;

function refuse(e: Event) {
  const dialog = e.target;
  if (e.cancelable || !(dialog instanceof HTMLDialogElement) || !dialog.matches(':modal')) return;
  // Setting `open` anew gives a dialog a new close request, so this one no longer
  // closes it. Unlike `close()` and `showModal()`, it moves neither focus nor the
  // dialog and replays no animation. Those above follow, to stay first in line.
  const open = openModals();
  for (const modal of open.slice(open.indexOf(dialog))) {
    modal.removeAttribute('open');
    modal.setAttribute('open', '');
  }
  if (answered) {
    e.stopImmediatePropagation();
    return;
  }
  // The dialog now answers as it does the first request, and may close itself.
  answered = true;
  setTimeout(() => (answered = false));
}

/** Call once, before anything opens a dialog. */
export function guardModals() {
  observer.observe(document, { subtree: true, attributes: true, attributeFilter: ['open'] });
  // Before React's handlers, which are on the dialogs.
  window.addEventListener('cancel', refuse, true);
}
