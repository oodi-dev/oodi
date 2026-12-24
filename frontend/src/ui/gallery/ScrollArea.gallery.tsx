import { GitMerge } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../Button';
import { List, ListRow } from '../ListRow';
import { ScrollArea } from '../ScrollArea';
import { Heading, Text } from '../Text';
import { Token } from '../Token';

export default function ScrollAreas() {
  const [count, setCount] = useState(3);
  return (
    <>
      <Heading level={3}>Down</Heading>
      <div className="flex gap-2">
        <Button onClick={() => setCount(30)}>Fill</Button>
        <Button onClick={() => setCount(3)}>Empty</Button>
      </div>
      <ScrollArea label="Branches" className="h-40 rounded-md border border-border">
        <List aria-label="Branches">
          {Array.from({ length: count }, (_, i) => (
            <ListRow
              key={i}
              title={`feature/${i + 1}`}
              meta={
                <Token color="purple" icon={<GitMerge aria-hidden />} hideLabel>
                  Merged
                </Token>
              }
            />
          ))}
        </List>
      </ScrollArea>
      <Heading level={3}>Sideways</Heading>
      <ScrollArea label="Commit" axis="x" className="max-w-xs rounded-md border border-border">
        <Text mono className="block p-2 whitespace-nowrap">
          7b70e6e6 Core components: text, buttons, list row and state shapes
        </Text>
      </ScrollArea>
      <Heading level={3}>Focused</Heading>
      <div data-preview="focus">
        <ScrollArea label="Focused" className="h-20 rounded-md border border-border">
          <Text as="p" className="p-2 whitespace-pre-line">
            {Array.from({ length: 9 }, (_, i) => `Line ${i + 1}`).join('\n')}
          </Text>
        </ScrollArea>
      </div>
    </>
  );
}
