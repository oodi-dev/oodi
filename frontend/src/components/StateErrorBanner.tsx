import { Banner } from '@astryxdesign/core/Banner';

/** Saved tasks, workspaces, or epics that didn't load when the server started. Health keeps listing them. */
export function StateErrorBanner({ errors }: { errors: string[] }) {
  return (
    <Banner
      status="error"
      container="section"
      title="Some saved tasks, workspaces, or epics didn't load"
      description={errors.map((error) => (
        <div key={error} className="break-words select-text">
          {error}
        </div>
      ))}
      isDismissable
    />
  );
}
