import { useNavigate } from 'react-router-dom';
import type { Need } from '../../lib/phoneNext';
import { useStore } from '../../state/store';
import { BaseButton } from '../../ui/Button';

/** Goes on with what needs the user next, in the place of the page just settled, so Back leaves the round. */
export function NextButton({ next }: { next: Need }) {
  const navigate = useNavigate();
  return (
    <BaseButton
      size="lg"
      variant="primary"
      aria-label={`Next: ${next.label}`}
      className="min-h-11 max-w-36"
      onClick={() =>
        'path' in next
          ? navigate(next.path, { replace: true })
          : useStore.getState().navigateToPane(next.pane, { replace: true })
      }
    >
      <span className="wrap-anywhere whitespace-normal">{next.label.length > 12 ? 'Next' : `Next: ${next.label}`}</span>
    </BaseButton>
  );
}
