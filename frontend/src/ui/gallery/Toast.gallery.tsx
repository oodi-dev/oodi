import { useState } from 'react';
import { Button } from '../Button';
import { Text } from '../Text';
import { Toast } from '../Toast';

export default function Toasts() {
  const [shown, setShown] = useState(true);
  const [timed, setTimed] = useState(false);
  return (
    <div className="flex max-w-md flex-col gap-4 [--toast-body:--spacing(40)]">
      <Toast shape="success" level="Success" title="Tests passed" onDismiss={() => {}}>
        acme-api:server
      </Toast>
      <Toast
        shape="attention"
        level="Needs you"
        title="Claude asks to run a command"
        action={
          <Button size="sm" variant="ghost">
            Open
          </Button>
        }
        onDismiss={() => {}}
      />
      <Toast shape="error" level="Error" title="The merge failed" onDismiss={() => {}}>
        {Array.from({ length: 12 }, (_, i) => (
          <Text as="p" key={i} variant="inherit">{`Conflict in file-${i + 1}.ts`}</Text>
        ))}
      </Toast>
      {shown && <Toast shape="info" level="Info" title="Can be dismissed" onDismiss={() => setShown(false)} />}
      {timed && (
        <Toast shape="done" level="Info" title="Goes after 3 s" duration={3000} onDismiss={() => setTimed(false)} />
      )}
      <Button
        className="self-start"
        onClick={() => {
          setShown(true);
          setTimed(true);
        }}
      >
        Show again
      </Button>
    </div>
  );
}
