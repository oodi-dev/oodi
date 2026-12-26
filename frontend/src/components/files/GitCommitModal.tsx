import { TextInput, TextArea } from '@/ui/Field';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/ui/Button';
import { Dialog } from '@/ui/Dialog';
import { Banner } from '@/ui/Banner';
import { isComposing } from '@/ui/keys';

interface GitCommitModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCommit: (subject: string, body: string) => Promise<void>;
}

function longBodyLines(body: string): number[] {
  return body
    .split(/\r?\n/)
    .map((line, index) => (line.length > 72 ? index + 1 : null))
    .filter((line): line is number => line !== null);
}

export function GitCommitModal({ open, onOpenChange, onCommit }: GitCommitModalProps) {
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const longLines = longBodyLines(body);
  const subjectInvalid = attempted && !subject.trim();

  useEffect(() => {
    if (!open) return;
    setSubject('');
    setBody('');
    setAttempted(false);
    setCommitting(false);
    setError(null);
  }, [open]);

  const commit = async () => {
    const trimmedSubject = subject.trim();
    setAttempted(true);
    if (!trimmedSubject) {
      subjectRef.current?.focus();
      return;
    }

    setCommitting(true);
    setError(null);
    try {
      await onCommit(trimmedSubject, body);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Commit failed');
    } finally {
      setCommitting(false);
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!committing) onOpenChange(nextOpen);
  };

  return (
    <Dialog
      open={open}
      onClose={() => handleOpenChange(false)}
      closedBy="closerequest"
      size="S"
      title="Commit staged changes"
      footer={
        <>
          <Button onClick={() => handleOpenChange(false)} disabled={committing}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void commit()} loading={committing} disabled={!subject.trim()}>
            Commit
          </Button>
        </>
      }
      onMouseDown={(event) => event.stopPropagation()}
      onKeyDownCapture={(event) => {
        if (event.key === 'Enter' && event.ctrlKey && !isComposing(event.nativeEvent) && !committing) {
          event.preventDefault();
          void commit();
        }
      }}
    >
      <div className="flex flex-col gap-3">
        <TextInput
          ref={subjectRef}
          label="Subject"
          value={subject}
          onChange={setSubject}
          autoFocus
          required
          disabled={committing}
          error={subjectInvalid ? 'Subject is required.' : undefined}
          warning={
            subject.length > 50
              ? `Subject is ${subject.length} characters; keep it within 50 when possible.`
              : undefined
          }
        />
        <TextArea
          label="Body"
          value={body}
          onChange={setBody}
          rows={8}
          disabled={committing}
          warning={longLines.length ? `${longLines.length} body lines exceed 72 columns.` : undefined}
        />
        {error && <Banner role="alert" status="error" title={error} />}
      </div>
    </Dialog>
  );
}
