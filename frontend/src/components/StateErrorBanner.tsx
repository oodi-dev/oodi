import { useState } from 'react';
import { Banner } from '../ui/Banner';

/** Saved tasks, workspaces, or epics that didn't load when the server started. Health keeps listing them. */
export function StateErrorBanner({ errors }: { errors: string[] }) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <Banner
      status="error"
      edge
      title="Some saved tasks, workspaces, or epics didn't load"
      onDismiss={() => setDismissed(true)}
    >
      {errors.map((error) => (
        <div key={error} className="select-text">
          {error}
        </div>
      ))}
    </Banner>
  );
}
