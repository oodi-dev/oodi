import { useState } from 'react';
import { KeyHint } from '../KeyHint';
import { Text } from '../Text';
import { States } from './States';

export default function KeyHints() {
  const [last, press] = useState('None');
  return (
    <>
      <States states={['rest', 'hover', 'pressed', 'disabled']}>
        {(state) => <KeyHint keys={['s']} label="stage" disabled={state === 'disabled'} onPress={press} />}
      </States>
      <div className="flex flex-wrap items-center gap-4">
        <KeyHint keys={['ctrl+d', 'ctrl+u']} label="scroll" onPress={press} />
        <KeyHint keys={['esc', 'q']} label="exit" onPress={press} />
        <KeyHint keys={['enter']} label="confirm" />
      </div>
      <Text role="status">Last key: {last}</Text>
    </>
  );
}
