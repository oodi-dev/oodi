import { useState } from 'react';
import type { Answer, PermissionOption, Question } from '../generated/protocol';

export type Permission = { kind: 'permission'; title: string; detail: string | null; options: PermissionOption[] };
export type Questions = { kind: 'question'; questions: Question[] };

export const SKIP: Answer = { option_id: null, text: null, answers: {} };

/** A choice about a permission. Only a denial takes a reason. */
export const decide = (id: string, reason = ''): Answer => ({
  option_id: id,
  text: id === 'deny' ? reason.trim() || null : null,
  answers: {},
});

export const answerChoice = (id: string, label: string): Answer => ({
  ...SKIP,
  answers: { [id]: label },
  selections: {},
});

/** What is picked and written so far, for a card and a page alike. */
export function useQuestionAnswers(questions: Question[]) {
  // IDs can be arbitrary form field names, including Object properties.
  const [picked, setPicked] = useState(() => new Map<string, string[]>());
  const [custom, setCustom] = useState(() => new Map<string, string>());
  const answered = (id: string) => !!custom.get(id)?.trim() || !!picked.get(id)?.length;
  /** All answers. `fill` replaces one question's. */
  const fields = (fill?: { id: string; text: string }): Answer => ({
    option_id: null,
    text: null,
    answers: Object.fromEntries(
      questions.map(({ id, multi_select }) => [
        id,
        id === fill?.id ? fill.text : custom.get(id)?.trim() || (multi_select ? '' : (picked.get(id)?.[0] ?? '')),
      ]),
    ),
    selections: Object.fromEntries(
      questions.filter((question) => question.multi_select).map(({ id }) => [id, picked.get(id) ?? []]),
    ),
  });
  const pick = ({ id, multi_select }: Question, label: string) => {
    const prior = picked.get(id) ?? [];
    const next =
      multi_select && prior.includes(label)
        ? prior.filter((value) => value !== label)
        : [...(multi_select ? prior : []), label];
    setPicked(new Map(picked).set(id, next));
    if (!multi_select) setCustom(new Map(custom).set(id, ''));
  };
  const write = ({ id, multi_select }: Question, text: string) => {
    setCustom(new Map(custom).set(id, text));
    if (!multi_select && text) setPicked(new Map(picked).set(id, []));
  };
  return {
    answered,
    complete: questions.every(({ id }) => answered(id)),
    fields,
    pick,
    write,
    isPicked: (id: string, label: string) => !!picked.get(id)?.includes(label),
    written: (id: string) => custom.get(id) ?? '',
  };
}
