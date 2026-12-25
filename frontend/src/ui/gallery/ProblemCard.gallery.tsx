import { useState } from 'react';
import { ProblemCard } from '../ProblemCard';
import { Text } from '../Text';

export default function Problems() {
  const [done, setDone] = useState<string>();
  return (
    <div className="grid max-w-md gap-4">
      <ProblemCard
        failed
        title="Checks failed on the pull request"
        choices={[{ label: 'Fix checks', variant: 'primary', onClick: () => setDone('Fix checks') }]}
      >
        test-browser (webkit) failed
      </ProblemCard>
      <ProblemCard
        title="The agent stopped without reporting"
        choices={[{ label: 'Remind to report', variant: 'primary', onClick: () => setDone('Remind') }]}
        onWords={setDone}
        wordsNote={done && 'It didn’t reach the agent. Send it again.'}
      />
      <Text role="status" className="wrap-anywhere">
        {done}
      </Text>
    </div>
  );
}
