import { Code, GitPullRequest, Lightbulb, Plus, SearchCheck } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';
import { TextInput } from '../Field';
import { FormSection } from '../FormSection';
import { Text } from '../Text';

export default function FormSections() {
  const [plan, setPlan] = useState(true);
  const [name, setName] = useState('Claude Code');
  return (
    <>
      <FormSection
        hue="purple"
        icon={<Lightbulb />}
        title="Plan"
        tip="A planner works out how to carry out the task."
        actions={<Checkbox label="Plan first" checked={plan} onChange={setPlan} />}
      >
        {plan && <TextInput label="Planner agent" value={name} onChange={setName} className="max-w-xs" />}
      </FormSection>
      <FormSection hue="blue" icon={<Code />} title="Implement">
        <TextInput label="Implementer agent" value={name} onChange={setName} className="max-w-xs" />
      </FormSection>
      <FormSection
        hue="orange"
        icon={<SearchCheck />}
        title="Review stages"
        actions={
          <Button variant="ghost" size="sm" icon={<Plus />}>
            Add stage
          </Button>
        }
      >
        <Text variant="supporting">No review stages</Text>
      </FormSection>
      <FormSection hue="teal" icon={<GitPullRequest />} title="Merge">
        <Text>By you</Text>
      </FormSection>
    </>
  );
}
