import { useState } from 'react';
import { Button } from '../Button';
import { JumpToLatest } from '../JumpToLatest';
import { Heading, Text } from '../Text';
import { States } from './States';

export default function JumpsToLatest() {
  const [state, setState] = useState({ visible: true, unread: false });
  const [pressed, setPressed] = useState(0);
  return (
    <>
      <States states={['rest', 'hover', 'focus', 'pressed']}>
        {() => (
          <div className="flex flex-wrap items-center gap-3">
            <JumpToLatest visible onClick={() => {}} />
            <JumpToLatest visible unread onClick={() => {}} />
          </div>
        )}
      </States>
      <Heading level={3}>As a chat uses it</Heading>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => setState({ visible: true, unread: false })}>Scroll up</Button>
        <Button onClick={() => setState({ visible: true, unread: true })}>Receive a message</Button>
        <JumpToLatest
          data-example="chat"
          {...state}
          onClick={() => {
            setState({ visible: false, unread: false });
            setPressed(pressed + 1);
          }}
        />
        <Text color="secondary" tabular>
          Back at the bottom {pressed}×
        </Text>
      </div>
    </>
  );
}
