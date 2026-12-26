import { useNavigate } from 'react-router-dom';
import { PAGE_TITLES } from '../../lib/views';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { usePhoneBar } from './PhoneBar';
import { PhonePage } from './PhonePage';

/** For a link to what only a computer has. */
export function PhoneLive() {
  const navigate = useNavigate();
  return (
    <PhonePage place={{ context: 'On a computer', title: PAGE_TITLES.live }} bar={usePhoneBar()}>
      <EmptyState
        className="flex-1"
        title="This page is on a computer"
        description="It shows many terminals side by side. The overview lists the running tasks and windows."
        actions={
          <Button size="lg" className="min-h-11" onClick={() => navigate('/')}>
            Open the overview
          </Button>
        }
      />
    </PhonePage>
  );
}
