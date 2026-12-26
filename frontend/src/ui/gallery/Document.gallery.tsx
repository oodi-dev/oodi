import { Prose, DocumentFrame } from '../Document';
export default function Documents() {
  return (
    <>
      <Prose>
        <h3>Preview</h3>
        <p>
          Text beside <code>source.ts</code>.
        </p>
      </Prose>
      <Prose wrapCode>
        <pre>
          <code>git diff --no-ext-diff --ignore-all-space --stat HEAD</code>
        </pre>
      </Prose>
      <Prose dense>
        <p>
          In a popup, beside <code>source.ts</code>.
        </p>
      </Prose>
      <DocumentFrame sandbox="" title="HTML document" srcDoc="<p>A page in the preview</p>" />
    </>
  );
}
