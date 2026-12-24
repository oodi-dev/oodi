import { AgentMarkdown } from '../../components/AgentMarkdown';

export default function MarkdownBodies() {
  return (
    <AgentMarkdown
      text={`# Build results

The **build** completed. See the [report](https://example.com) or ![log image](https://example.com/log.png).

- [x] Compile
  - [x] Check types
- [ ] Test

> Check the \`install\` step *first*.

| File | Result |
| --- | --- |
| src/main.rs | ~~failed~~ passed |

\`\`\`rust
fn main() {}
\`\`\``}
    />
  );
}
