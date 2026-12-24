import { useState } from 'react';
import { Button } from '../Button';
import { Card } from '../Card';
import { MessageList } from '../MessageList';
import { Heading, Text } from '../Text';

const MESSAGES = ['Why does the build fail?', 'The lock file is out of date. Run `bun install`.', 'That fixed it.'];

const messages = (count: number) =>
  MESSAGES.slice(0, count).map((text, i) => (
    <article key={i} aria-label={i % 2 ? 'Message from assistant' : 'Message from user'}>
      <Text as="p" className={i % 2 ? '' : 'text-end'}>
        {text}
      </Text>
    </article>
  ));

export default function MessageLists() {
  const [count, setCount] = useState(0);
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => setCount(Math.min(MESSAGES.length, count + 1))}>Add a message</Button>
        <Button onClick={() => setCount(0)}>Empty</Button>
      </div>
      <Card className="flex h-48 flex-col">
        <MessageList
          aria-label="Example"
          empty={count === 0 && <Text color="secondary">Send a message to start.</Text>}
        >
          {messages(count)}
        </MessageList>
      </Card>
      <Heading level={3}>Busy</Heading>
      <Card className="flex flex-col">
        <MessageList busy aria-label="Busy">
          {messages(2)}
        </MessageList>
      </Card>
      <Heading level={3}>Focused</Heading>
      <Card data-preview="focus" className="flex flex-col">
        <MessageList aria-label="Focused">{messages(3)}</MessageList>
      </Card>
    </>
  );
}
