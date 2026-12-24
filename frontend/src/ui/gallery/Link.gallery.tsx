import { MemoryRouter } from 'react-router-dom';
import { ActionLink, Link } from '../Link';
import { Heading, Text } from '../Text';
import { States } from './States';

export default function Links() {
  return (
    <MemoryRouter>
      <States states={['rest', 'hover', 'focus', 'pressed']}>
        {(state) => <Link to="/tasks/433">{`T433 Port the New dialog, ${state}`}</Link>}
      </States>
      <Heading level={3}>In place</Heading>
      <States states={['rest', 'hover', 'focus', 'pressed']}>
        {(state) => <ActionLink mono>{`notes/${state}.md`}</ActionLink>}
      </States>
      <Heading level={3}>In text</Heading>
      <Text as="p">
        It follows <Link to="/tasks/432">T432</Link>, and Let&apos;s Encrypt has{' '}
        <Link href="https://letsencrypt.org/repository/">its Subscriber Agreement</Link>.
      </Text>
      <Text as="p" variant="supporting">
        In smaller text, <Link to="/epics/44">E44</Link> takes its size.
      </Text>
      <Text lines={1} className="max-w-xs">
        <Link to="/tasks/433">A link that is cut off, as its title is much longer than its row</Link>
      </Text>
    </MemoryRouter>
  );
}
