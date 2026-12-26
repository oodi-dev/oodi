import { NumberedCode } from '../Code';

const source = `// Branches in a repository
const tags = ["one", "two", "three"];
export function label(index: number) {
  return tags[index] ?? "unlabeled";
}`;
export default function NumberedCodes() {
  return (
    <>
      <NumberedCode code={source} language="typescript" />
      <NumberedCode code={source} language="typescript" targetLine={1} wrap />
    </>
  );
}
