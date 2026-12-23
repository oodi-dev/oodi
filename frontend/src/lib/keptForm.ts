import type { Dependency, TaskSpec } from '../generated/protocol';
import type { NewRequest } from './newItem';

/** One of the New dialog's forms, which keeps what was entered until it's created, saved, or discarded. */
export interface KeptForm<V, P> {
  values: V;
  /** The defaults it started from: while its values are the same, nothing is unfinished. */
  baseline: V;
  /** The preset its values came from. */
  source: P | null;
  /** The last preset it started from, or that the user decided about. */
  decided: P | null;
  /** A preset it reopened with that its values don't match, until the user chooses. */
  pending: P | null;
}

/** How a form's values and an entry point's preset, such as an epic or repository, relate. */
export interface FormRules<V, P> {
  /** The values to compare, where some differ only in form. */
  comparable?: (values: V) => unknown;
  conflicts: (values: V, preset: P) => boolean;
  /** `values` moved to `preset`, from the `previous` one, keeping everything else. */
  apply: (values: V, preset: P, previous: P | null) => V;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const startForm = <V, P>(values: V, preset: P | null): KeptForm<V, P> => ({
  values,
  baseline: values,
  source: preset,
  decided: preset,
  pending: null,
});

const sameValues = <V, P>(rules: FormRules<V, P>, a: V, b: V) =>
  rules.comparable ? same(rules.comparable(a), rules.comparable(b)) : same(a, b);

/** Whether it holds anything its defaults didn't. */
export const isUnfinished = <V, P>(form: KeptForm<V, P>, rules: FormRules<V, P>) =>
  !sameValues(rules, form.values, form.baseline);

/** Takes the pending preset as decided once the values match it. */
const settle = <V, P>(form: KeptForm<V, P>, rules: FormRules<V, P>): KeptForm<V, P> =>
  form.pending !== null && !rules.conflicts(form.values, form.pending)
    ? { ...form, source: form.pending, decided: form.pending, pending: null }
    : form;

/**
 * The form as the dialog opens: `fresh` unless it's unfinished or `held` by a
 * submission that is pending or failed. Then its values stay, and a `preset` it wasn't opened with before and doesn't match
 * waits for the user. `preset` is null when the opening isn't for this form.
 */
export function reopenForm<V, P>(
  form: KeptForm<V, P>,
  fresh: KeptForm<V, P>,
  preset: P | null,
  rules: FormRules<V, P>,
  held = false,
): KeptForm<V, P> {
  if (!held && !isUnfinished(form, rules)) return fresh;
  const pending = preset !== null && !same(preset, form.decided) ? preset : null;
  return settle({ ...form, pending }, rules);
}

export const editForm = <V, P>(
  form: KeptForm<V, P>,
  change: (values: V) => V,
  rules: FormRules<V, P>,
): KeptForm<V, P> => settle({ ...form, values: change(form.values) }, rules);

/** The user's choice about the pending preset: move to it, or keep the values. */
export function choosePreset<V, P>(form: KeptForm<V, P>, use: boolean, rules: FormRules<V, P>): KeptForm<V, P> {
  if (form.pending === null) return form;
  return {
    ...form,
    ...(use && { values: rules.apply(form.values, form.pending, form.source), source: form.pending }),
    decided: form.pending,
    pending: null,
  };
}

/** The form once `submitted` was created or saved: `fresh`, unless it was edited since. */
export const submittedForm = <V, P>(
  form: KeptForm<V, P>,
  submitted: V,
  fresh: KeptForm<V, P>,
  rules: FormRules<V, P>,
): KeptForm<V, P> => (sameValues(rules, form.values, submitted) ? fresh : form);

/** What an entry point sets in a new task: its epic, and what a report hands over. */
export type TaskPreset = Pick<NewRequest, 'fromReport'> & { epic: number | null };

export const taskPreset = ({ epic = null, fromReport }: Pick<NewRequest, 'epic' | 'fromReport'>): TaskPreset | null =>
  epic === null && !fromReport ? null : { epic, ...(fromReport && { fromReport }) };

interface TaskDestination {
  spec: TaskSpec;
  dependencies: Dependency[];
  epic: number | null;
}

export const taskRules = <V extends TaskDestination>(): FormRules<V, TaskPreset> => ({
  // An emptied base branch is the default again.
  comparable: (values) => ({ ...values, link: null, spec: { ...values.spec, base: values.spec.base || null } }),
  conflicts: ({ spec, dependencies, epic }, { epic: wanted, fromReport }) =>
    epic !== wanted ||
    (!!fromReport &&
      (spec.repo.trim() !== fromReport.repo.trim() ||
        (spec.base ?? '').trim() !== (fromReport.base ?? '') ||
        !dependencies.some((d) => d.task === fromReport.id))),
  apply: (values, { epic, fromReport }, previous) => {
    if (!fromReport) return { ...values, epic };
    // The last report's dependency goes with it; others stay.
    const others = values.dependencies.filter((d) => d.task !== previous?.fromReport?.id && d.task !== fromReport.id);
    const own = values.dependencies.find((d) => d.task === fromReport.id);
    return {
      ...values,
      epic,
      spec: { ...values.spec, repo: fromReport.repo, base: fromReport.base },
      dependencies: [...others, own ?? { task: fromReport.id, on_cancel: 'cancel' }],
    };
  },
});

/** An epic's or workspace's preset is its repository. */
export const repoRules = <V extends { repo: string }>(): FormRules<V, string> => ({
  conflicts: ({ repo }, wanted) => repo.trim() !== wanted.trim(),
  apply: (values, repo) => ({ ...values, repo }),
});
