import { useState } from 'react';
import { Switch } from '../Switch';
import { States } from './States';

export default function Switches() {
  const [included, setIncluded] = useState(true);
  const [wrap, setWrap] = useState(false);
  return (
    <>
      <div className="flex items-center gap-2">
        Shader layer
        <Switch label="Enable shader layer" hideLabel checked={included} onChange={setIncluded} />
      </div>
      <States states={['rest', 'hover', 'focus', 'pressed', 'disabled', 'loading']}>
        {(state) => (
          <div className="grid max-w-sm gap-1">
            <Switch
              label={`Include document, ${state}`}
              tip="Include the full document in task prompts."
              checked={included}
              onChange={setIncluded}
              disabled={state === 'disabled'}
              loading={state === 'loading'}
            />
            <Switch
              label={`Wrap lines, ${state}`}
              checked={wrap}
              onChange={setWrap}
              disabled={state === 'disabled'}
              loading={state === 'loading'}
            />
          </div>
        )}
      </States>
    </>
  );
}
