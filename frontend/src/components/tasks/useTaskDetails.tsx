import { useEffect, useEffectEvent, useState } from 'react';
import type { Task, TaskView } from '../../generated/protocol';
import { loadTaskDetails } from '../../lib/tasks';
import { Banner } from '../../ui/Banner';
import { Button } from '../../ui/Button';
import { LoadingText } from '../../ui/LoadingText';

interface Loaded {
  data: Task;
  version: string | undefined;
  reportIds: (string | null)[];
}

/** Keep text local to the open page. A draft form takes one snapshot, without following edits. */
export function useTaskDetails(task: TaskView | null | undefined, { snapshot = false } = {}) {
  const id = task?.id;
  const version = snapshot ? undefined : task?.detail_version;
  const [loaded, setLoaded] = useState<Loaded>();
  const [failed, setFailed] = useState<{ id: number; version: string | undefined }>();
  const [attempt, retry] = useState(0);
  const reportIdsAtLoad = useEffectEvent(() => task?.steps.map((step) => step.report_id) ?? []);
  useEffect(() => {
    setLoaded((previous) => (previous?.data.id === id ? previous : undefined));
    setFailed(undefined);
    if (id == null) return;
    const reportIds = reportIdsAtLoad();
    const controller = new AbortController();
    const { signal } = controller;
    void loadTaskDetails(id, signal).then((data) => {
      if (signal.aborted) return;
      if (data) setLoaded({ data, version, reportIds });
      else setFailed({ id, version });
    });
    return () => controller.abort();
  }, [id, version, attempt]);

  // Keep readers mounted during refresh, but never pair old Markdown with a new report ID.
  let data = loaded?.data.id === id ? loaded?.data : undefined;
  let updating = false;
  if (task && data && loaded && loaded.version !== version) {
    const matches = (i: number) => task.steps[i]?.report_id === loaded.reportIds[i];
    updating = task.steps.some((step, i) => step.report_id && !matches(i));
    data = { ...data, steps: data.steps.map((step, i) => (matches(i) ? step : { ...step, report: null })) };
  }
  const notice =
    id == null ? null : failed?.id === id && failed.version === version ? (
      <Banner
        status="error"
        role="alert"
        title="Couldn’t load task details"
        actions={
          <Button variant="secondary" size="sm" onClick={() => retry((n) => n + 1)}>
            Retry loading details
          </Button>
        }
      />
    ) : !data ? (
      <LoadingText>Loading task details…</LoadingText>
    ) : updating ? (
      <LoadingText>Updating reports…</LoadingText>
    ) : null;
  return { data, notice };
}
