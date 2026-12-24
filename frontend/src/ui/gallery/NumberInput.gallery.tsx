import { useState } from 'react';
import { NumberInput } from '../NumberInput';
import { States } from './States';

export default function NumberInputs() {
  const [windows, setWindows] = useState<number | null>(8);
  const [position, setPosition] = useState<number | null>(0.5);
  return (
    <>
      <NumberInput
        label="Position X"
        tip="From the left edge (0) to the right (1)."
        min={0}
        max={1}
        step={0.01}
        value={position}
        onChange={setPosition}
        className="max-w-48"
      />
      <NumberInput
        label="Recent windows on Enter or blur"
        className="max-w-xs"
        min={1}
        max={24}
        integer
        deferTyping
        value={windows}
        onChange={setWindows}
      />
      <States states={['rest', 'hover', 'focus', 'pressed', 'disabled', 'invalid']}>
        {(state) => (
          <NumberInput
            label={`Recent windows, ${state}`}
            className="max-w-xs"
            min={1}
            max={24}
            integer
            value={state === 'invalid' ? null : windows}
            onChange={setWindows}
            disabled={state === 'disabled'}
            error={state === 'invalid' || windows == null ? 'Enter a window count.' : null}
          />
        )}
      </States>
    </>
  );
}
