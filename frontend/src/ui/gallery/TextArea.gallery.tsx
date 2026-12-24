import { useState } from 'react';
import { CopyButton } from '../CopyButton';
import { TextArea } from '../Field';
import { Heading } from '../Text';
import { States } from './States';

export default function TextAreas() {
  const [text, setText] = useState('Fix the flaky test.\nThen run all of them.');
  const [notes, setNotes] = useState('');
  return (
    <>
      <States states={['rest', 'hover', 'focus', 'disabled', 'invalid']}>
        {(state) => (
          <TextArea
            label={`Task, ${state}`}
            value={text}
            onChange={setText}
            disabled={state === 'disabled'}
            error={state === 'invalid' ? 'It is too long.' : null}
            className="max-w-lg"
          />
        )}
      </States>
      <TextArea
        label="Preview"
        className="h-48"
        mono
        readOnly
        fill
        action={<CopyButton text={text} label="Copy preview" size="sm" />}
        value={text}
        onChange={setText}
      />
      <Heading level={3}>Growing with its text</Heading>
      <TextArea label="Prompt" value={text} onChange={setText} rows={2} grow mono placeholder="What should it do?" />
      <TextArea label="Notes" value={notes} onChange={setNotes} rows={5} grow />
    </>
  );
}
