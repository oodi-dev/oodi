import { useState } from 'react';
import { Slider } from '../Slider';
import { States } from './States';

export default function Sliders() {
  const [size, setSize] = useState(14);
  const [opacity, setOpacity] = useState(0.6);
  return (
    <>
      <Slider
        label="Layer opacity"
        tip="How much of the layer below shows through."
        value={opacity}
        min={0}
        max={1}
        step={0.01}
        onChange={setOpacity}
        formatValue={(value) => `${Math.round(value * 100)}%`}
      />
      <States states={['rest', 'hover', 'focus', 'pressed', 'disabled', 'invalid']}>
        {(state) => (
          <Slider
            label={`Font size, ${state}`}
            value={size}
            min={8}
            max={36}
            onChange={setSize}
            disabled={state === 'disabled'}
            error={state === 'invalid' ? 'Choose a smaller size.' : null}
          />
        )}
      </States>
    </>
  );
}
