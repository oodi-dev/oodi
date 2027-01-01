import { useState } from 'react';
import { ArmedKey, KeyHint, PlainKey } from '../KeyHint';
import { Text } from '../Text';
import { States } from './States';

export default function KeyHints() {
  const [last, press] = useState('None');
  const [help, setHelp] = useState(false);
  return (
    <>
      <div className="flex items-center gap-4">
        <Text>Armed prefix</Text>
        <ArmedKey keys="C-a" />
        <ArmedKey keys="C-g" />
      </div>
      <div className="flex items-center gap-4">
        <Text>A card's number</Text>
        <PlainKey keys="1" />
      </div>
      <States states={['rest', 'hover', 'pressed', 'disabled']}>
        {(state) => <KeyHint keys={['s']} label="stage" disabled={state === 'disabled'} onPress={press} />}
      </States>
      <div className="flex flex-wrap items-center gap-4">
        <KeyHint keys={['shift+up', 'shift+down']} label="group headings" onPress={press} />
        <KeyHint keys={['alt+left', 'alt+right']} label="history" onPress={press} />
        <KeyHint keys={['backspace']} label="clear" onPress={press} />
        <KeyHint keys={['ctrl+d', 'ctrl+u']} label="scroll" onPress={press} />
        <KeyHint keys={['j', 'k']} label="navigate" disabled onPress={press} />
        <KeyHint keys={['esc', 'q']} label="exit" onPress={press} />
        <KeyHint keys={['enter']} label="confirm" />
        <KeyHint keys={['?']} label="help" expanded={help} controls="help" onPress={() => setHelp(!help)} />
      </div>
      <Text id="help">{help && 'Keys act on the selected row.'}</Text>
      <Text role="status">Last key: {last}</Text>
    </>
  );
}
