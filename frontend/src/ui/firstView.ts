type Seen = (order: number) => void;

const waiting = new Map<Element, Seen>();
let observer: IntersectionObserver | undefined;

/** Calls back once the element comes into view, with its place from the top among those that did so together. */
export function onFirstView(element: Element, seen: Seen) {
  observer ??= new IntersectionObserver((entries) => {
    entries
      .filter(({ isIntersecting }) => isIntersecting)
      .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
      .forEach(({ target }, order) => {
        const seen = waiting.get(target);
        forget(target);
        seen?.(order);
      });
  });
  waiting.set(element, seen);
  observer.observe(element);
  return () => forget(element);
}

function forget(element: Element) {
  waiting.delete(element);
  observer?.unobserve(element);
}
