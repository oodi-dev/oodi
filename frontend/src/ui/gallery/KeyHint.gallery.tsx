import { useState } from 'react';
import { KeyHint } from '../KeyHint';
import { Text } from '../Text';
import { States } from './States';

export default function KeyHints() {
  const [last, press] = useState('None');
  const [help, setHelp] = useState(false);
  return (
    <>
      <States states={['rest', 'hover', 'pressed', 'disabled']}>
        {(state) => <KeyHint keys={['s']} label="stage" disabled={state === 'disabled'} onPress={press} />}
      </States>
      <div className="flex flex-wrap items-center gap-4">
        <KeyHint keys={['ctrl+d', 'ctrl+u']} label="scroll" onPress={press} />
        <KeyHint keys={['esc', 'q']} label="exit" onPress={press} />
        <KeyHint keys={['enter']} label="confirm" />
        <KeyHint keys={['?']} label="help" expanded={help} controls="help" onPress={() => setHelp(!help)} />
      </div>
      <Text id="help">{help && 'Keys act on the selected row.'}</Text>
      <Text role="status">Last key: {last}</Text>
    </>
  );
}
