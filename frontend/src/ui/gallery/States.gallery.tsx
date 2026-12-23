import { States } from './States';

// Native field until the design system has its own.
export default function ControlStates() {
  return (
    <>
      <p className="text-secondary">Try the first field, or compare the same styles pinned below.</p>
      <States>
        {(state) => (
          <div className="flex max-w-sm flex-col gap-2">
            <label className="type-label" htmlFor={state}>
              Session name
            </label>
            <input
              id={state}
              required
              aria-describedby={state === 'loading' || state === 'invalid' ? state + '-description' : undefined}
              className="focus-ring h-control-md rounded-md border border-border-strong bg-surface px-2 type-code hover:veil-hover active:veil-pressed disabled:text-disabled aria-invalid:border-error"
              defaultValue={state === 'invalid' ? '' : 'work'}
              disabled={state === 'disabled'}
              readOnly={state === 'loading'}
              aria-busy={state === 'loading'}
              aria-invalid={state === 'invalid'}
            />
            {state === 'loading' && (
              <span role="status" id="loading-description" className="type-supporting">
                Checking name…
              </span>
            )}
            {state === 'invalid' && (
              <span id="invalid-description" className="type-supporting text-error">
                Enter a session name.
              </span>
            )}
          </div>
        )}
      </States>
    </>
  );
}
