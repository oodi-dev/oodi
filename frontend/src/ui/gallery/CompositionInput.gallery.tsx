import { CompositionInput } from '../CompositionInput';
import { Text } from '../Text';

export default function CompositionInputs() {
  return (
    <>
      <Text variant="supporting">Unseen, and while an input method composes</Text>
      <div className="relative h-6">
        <CompositionInput aria-label="Page input" />
      </div>
      <div className="relative h-6">
        <CompositionInput aria-label="Page input, composing" data-composing="" defaultValue="にほん" />
      </div>
    </>
  );
}
