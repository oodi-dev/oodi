import { Card } from '../Card';
import { CodeBlock } from '../Code';
import { Heading } from '../Text';

const RUST = `/// A pane's owner, if the server has members.
#[derive(Debug, Clone)]
pub struct Owner<'a> {
    name: &'a str,
    panes: Vec<u32>,
}

impl Owner<'_> {
    pub fn describe(&self) -> String {
        let count = self.panes.len();
        format!("{} owns {count} panes, of at most {}", self.name, 0x40)
    }
}
`;
const HTML = `<!-- The gallery's page -->
<main class="flex" data-count="3">
  <a href="/tasks">Tasks</a>
</main>`;
const DIFF = ` export function save() {
-  write(draft);
+  // Only what changed, as a draft can be long.
+  write(changes(draft));

 }`;
const OUTPUT = Array.from({ length: 40 }, (_, i) => `test ui::case_${i} ... ok (${i * 3} ms)`).join('\n');
const COMMAND =
  'rg --files-with-matches "buildSyntaxStyle" frontend/src | xargs sed -n 1,40p | sort --unique > /tmp/a-file-with-a-long-name.txt';

export default function CodeBlocks() {
  return (
    <>
      <CodeBlock code={RUST} language="rust" collapsible title="src/owner.rs" />
      <CodeBlock code={HTML} language="html" />
      <Heading level={3}>Details, such as a tool call's</Heading>
      <CodeBlock size="sm" label="Command" code={COMMAND} wrap copy={false} />
      <CodeBlock size="sm" label="Output" code={OUTPUT} className="max-h-40" />
      <CodeBlock size="sm" title="frontend/src/lib/drafts.ts" code={DIFF} diff />
      <Heading level={3}>Wrapped, with a language</Heading>
      <CodeBlock label="Wrapped" code={RUST} language="rust" wrap className="max-w-xs" />
      <Heading level={3}>In a popup that lets the terminal through</Heading>
      <Card elevation="md" glass={30} className="max-w-md p-3">
        <CodeBlock label="Glass" code={RUST} language="rust" size="sm" glass />
      </Card>
      <Heading level={3}>Without a known language, on one line that scrolls</Heading>
      <CodeBlock label="Long line" code={COMMAND} language="unknown" className="max-w-md" />
    </>
  );
}
