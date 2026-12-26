import { useState } from 'react';
import { Banner } from '../Banner';
import { Button } from '../Button';
import { Heading } from '../Text';

export default function Banners() {
  const [shown, setShown] = useState(true);
  return (
    <>
      <Banner status="info" title="Copilot uses its interactive approval settings">
        Choose Chats and Auto for assisted review.
      </Banner>
      <Banner status="warning" title="Agents run without a sandbox">
        They run directly on this host, with your access to every file and command.
      </Banner>
      <Banner status="error" title="Can't create the workspace">
        fatal: not a git repository: /home/ada/a-long-path-that-has-to-break-somewhere-as-it-is-longer-than-a-phone
      </Banner>
      <Banner status="success" title="No problems found" />
      {shown && <Banner status="error" title="It can be dismissed" onDismiss={() => setShown(false)} />}
      <Heading level={3}>With buttons</Heading>
      <Banner
        status="warning"
        title="Which epic is this task for?"
        actions={
          <>
            <Button size="sm">Keep E44</Button>
            <Button size="sm">Move to E45</Button>
          </>
        }
      >
        You opened New task from E45. Your unfinished task has epic E44.
      </Banner>
      {(['info', 'success', 'error'] as const).map((status) => (
        <Banner
          key={status}
          status={status}
          title={
            status === 'error'
              ? 'Automation failed'
              : status === 'success'
                ? 'Automation resumed'
                : 'Automation is paused'
          }
          actions={
            <>
              <Button size="sm">Resume</Button>
              <Button size="sm" variant="ghost">
                Details
              </Button>
            </>
          }
        />
      ))}
      <Heading level={3}>At an edge</Heading>
      <div className="border border-border">
        <Banner edge status="error" title="Cannot open" />
        <div className="p-3">A pane</div>
      </div>
    </>
  );
}
