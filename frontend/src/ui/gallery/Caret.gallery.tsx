import { Caret } from '../Caret';
import { Text } from '../Text';

export default function Carets() {
  return (
    <Text as="div" variant="code">
      :e src/ma
      <Caret />
      in.rs
    </Text>
  );
}
