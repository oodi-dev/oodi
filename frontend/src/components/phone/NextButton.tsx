import { useNavigate } from 'react-router-dom';
import type { Need } from '../../lib/phoneNext';
import { useStore } from '../../state/store';
import { Button } from '../../ui/Button';

/** Goes on with what needs the user next, in the place of the page just settled, so Back leaves the round. */
export function NextButton({ next }: { next: Need }) {
  const navigate = useNavigate();
  return (
    <Button
      size="lg"
      variant="primary"
      className="min-h-11"
      onClick={() =>
        'path' in next
          ? navigate(next.path, { replace: true })
          : useStore.getState().navigateToPane(next.pane, { replace: true })
      }
    >
      {`Next: ${next.label}`}
    </Button>
  );
}
