import { X } from 'lucide-react';
import { useState } from 'react';
import { IconButton } from '../Button';
import { Step, Stepper } from '../Stepper';
import { Text } from '../Text';

export default function Steppers() {
  const [review, setReview] = useState(true);
  return (
    <>
      <Stepper label="Task T435 steps" className="max-w-md">
        <Step label="Plan" status="done" description="Claude Code" end={<Text variant="supporting">2m</Text>} />
        <Step label="Implement" status="working" description="Codex">
          <Text variant="supporting">Running tests</Text>
        </Step>
        {review && (
          <Step
            label="Review"
            status="pending"
            description="Claude Code"
            end={<IconButton size="sm" label="Remove review" icon={<X />} onClick={() => setReview(false)} />}
          />
        )}
      </Stepper>
      <Stepper label="Merge steps">
        <Step label="Checks" status="error" description="One check failed" />
        <Step label="Merge" status="attention" current description="Waiting for you" />
      </Stepper>
      <Stepper label="Report steps">
        <Step label="Accept report" status="ready" current description="Ready to accept" />
      </Stepper>
    </>
  );
}
