import { Cog, GitBranch, GitPullRequest, User } from 'lucide-react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { Heading, Text } from '../Text';
import { Token } from '../Token';
import { States } from './States';

const COLORS = ['gray', 'blue', 'cyan', 'green', 'orange', 'purple', 'red', 'teal', 'yellow'] as const;

const Colors = () => COLORS.map((color) => <Token key={color} color={color}>{`${color} token`}</Token>);

export default function Tokens() {
  const [scoped, setScoped] = useState(true);
  return (
    <MemoryRouter>
      <div className="flex flex-wrap items-center gap-2">
        <Colors />
      </div>
      <Heading level={3}>With icons and states</Heading>
      <div className="flex flex-wrap items-center gap-2">
        <Token shape="working">Working</Token>
        <Token color="yellow" shape="attention">
          Needs you
        </Token>
        <Token color="red" shape="error">
          Failed
        </Token>
        <Token color="green" shape="success">
          Passed
        </Token>
        <Token icon={<User aria-hidden />}>Ada Lovelace</Token>
        <Token color="teal" icon={<Cog aria-hidden />} hideLabel>
          System session
        </Token>
        <Token color="green" className="btm-mono">
          feature/login
        </Token>
      </div>
      <Heading level={3}>Links</Heading>
      <States states={['rest', 'hover', 'focus', 'pressed']}>
        {(state) => (
          <div className="flex flex-wrap items-center gap-2">
            <Token to="/tasks/436" color="blue">{`T436, ${state}`}</Token>
            <Token
              href="https://github.com/oodi-dev/oodi/pull/647"
              color="purple"
              icon={<GitPullRequest aria-hidden />}
            >{`PR 647, ${state}`}</Token>
          </div>
        )}
      </States>
      <Heading level={3}>That can be removed</Heading>
      <div className="flex items-center gap-2">
        {scoped ? (
          <Token color="blue" onRemove={() => setScoped(false)}>
            This session
          </Token>
        ) : (
          <Text variant="supporting">All sessions</Text>
        )}
      </div>
      <Heading level={3}>In little room, and on a selected row</Heading>
      <div className="flex max-w-40 items-center gap-2">
        <Token icon={<GitBranch aria-hidden />} className="btm-mono shrink">
          436-a-branch-with-a-long-name
        </Token>
      </div>
      <div className="flex flex-wrap items-center gap-2 rounded-md bg-accent-muted p-3 on-selected">
        <Colors />
      </div>
    </MemoryRouter>
  );
}
