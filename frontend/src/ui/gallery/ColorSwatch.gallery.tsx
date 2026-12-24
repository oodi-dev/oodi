import { useState } from 'react';
import { FALLBACK_DARK_THEME } from '../../state/startupTheme';
import { ColorSwatch } from '../ColorSwatch';
import { States } from './States';

export default function Colors() {
  const [value, onChange] = useState(FALLBACK_DARK_THEME.blue);
  return (
    <States states={['rest', 'hover', 'focus', 'pressed']}>
      {(state) => <ColorSwatch label={`Pick color, ${state}`} value={value} onChange={onChange} />}
    </States>
  );
}
