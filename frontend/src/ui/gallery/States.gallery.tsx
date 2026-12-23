import { useId } from 'react';
import { States, type State } from './States';

// A bare native field, so the pinned states show without a component around it.
export default function ControlStates() {
  return (
    <>
      <p className="text-secondary">Try the first field, or compare the same styles pinned below.</p>
      <States>{(state) => <Field state={state} />}</States>
    </>
  );
}

function Field({ state }: { state: State }) {
  const id = useId();
  const description = id + '-description';
  return (
    <div className="flex max-w-sm flex-col gap-2 focus-within:text-accent">
      <label className="type-label" htmlFor={id}>
        Session name
      </label>
      <input
        id={id}
        required
        aria-describedby={state === 'loading' || state === 'invalid' ? description : undefined}
        className="focus-ring h-control-md rounded-md border required:border-border-strong hover:border-accent-bg bg-surface text-primary px-2 type-code hover:veil-hover active:veil-pressed disabled:text-disabled aria-invalid:border-error"
        defaultValue={state === 'invalid' ? '' : 'work'}
        disabled={state === 'disabled'}
        readOnly={state === 'loading'}
        aria-busy={state === 'loading'}
        aria-invalid={state === 'invalid'}
      />
      {state === 'loading' && (
        <span role="status" id={description} className="type-supporting">
          Checking name…
        </span>
      )}
      {state === 'invalid' && (
        <span id={description} className="type-supporting text-error">
          Enter a session name.
        </span>
      )}
    </div>
  );
}
