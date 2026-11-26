import { useState, type FormEvent } from 'react';
import type { AgentQuestionItem } from '@agent-workspace/shared';
import { Check, MessageCircleQuestion, SendHorizontal } from 'lucide-react';
import { cn } from '@/lib/utils';

export type QuestionAnswerMap = Record<
  string,
  { optionIds: string[]; freeform?: string }
>;

interface AgentQuestionCardProps {
  toolCallId: string;
  questions: AgentQuestionItem[];
  allowPartialAnswers?: boolean;
  existingOutput?: unknown;
  disabled?: boolean;
  onSubmit: (toolCallId: string, answers: QuestionAnswerMap) => Promise<void> | void;
}

export function AgentQuestionCard({
  toolCallId,
  questions,
  allowPartialAnswers = false,
  existingOutput,
  disabled = false,
  onSubmit,
}: AgentQuestionCardProps) {
  const [selectedByQuestion, setSelectedByQuestion] = useState<
    Record<string, string[]>
  >({});
  const [freeformByQuestion, setFreeformByQuestion] = useState<
    Record<string, string>
  >({});
  const [submitting, setSubmitting] = useState(false);

  const resolvedOutput = existingOutput as
    | { action?: string; answers?: QuestionAnswerMap }
    | undefined;
  const isAnswered =
    resolvedOutput != null &&
    (resolvedOutput.action === 'answered' ||
      resolvedOutput.action === 'partially-answered');

  const toggleOption = (q: AgentQuestionItem, optionId: string) => {
    if (isAnswered || disabled || submitting) return;
    setSelectedByQuestion((prev) => {
      const current = prev[q.id] ?? [];
      if (q.allowMultiple) {
        const exists = current.includes(optionId);
        return {
          ...prev,
          [q.id]: exists
            ? current.filter((id) => id !== optionId)
            : [...current, optionId],
        };
      }
      return {
        ...prev,
        [q.id]: current.includes(optionId) ? [] : [optionId],
      };
    });
  };

  const canSubmit =
    !isAnswered &&
    !disabled &&
    !submitting &&
    questions.every((q) => {
      const hasOption = (selectedByQuestion[q.id]?.length ?? 0) > 0;
      const hasText = (freeformByQuestion[q.id]?.trim().length ?? 0) > 0;
      return allowPartialAnswers || hasOption || hasText;
    });

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canSubmit) return;

    const answers: QuestionAnswerMap = {};
    for (const q of questions) {
      const optionIds = selectedByQuestion[q.id] ?? [];
      const freeform = freeformByQuestion[q.id]?.trim();
      answers[q.id] = {
        optionIds,
        ...(freeform ? { freeform } : {}),
      };
    }

    setSubmitting(true);
    try {
      await onSubmit(toolCallId, answers);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        void handleSubmit(e);
      }}
      className="my-2 rounded-2xl border border-primary/25 bg-primary/[0.045] p-4 shadow-xs transition-colors"
    >
      <div className="mb-3 flex items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/12 px-2.5 py-0.5 text-[11px] font-medium text-primary">
          <MessageCircleQuestion className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{isAnswered ? 'Answered' : 'Input needed'}</span>
        </span>
      </div>

      <div className="space-y-4">
        {questions.map((q) => {
          const saved = resolvedOutput?.answers?.[q.id];
          const chosenIds = isAnswered
            ? (saved?.optionIds ?? [])
            : (selectedByQuestion[q.id] ?? []);
          const freeformText = isAnswered
            ? (saved?.freeform ?? '')
            : (freeformByQuestion[q.id] ?? '');
          const allowFreeform = q.allowFreeForm !== false;

          return (
            <div key={q.id} className="space-y-2.5">
              {q.header && (
                <span className="inline-block rounded-full bg-secondary px-2.5 py-0.5 text-[11px] font-medium text-secondary-foreground">
                  {q.header}
                </span>
              )}
              <p className="text-sm font-medium leading-snug text-foreground">
                {q.question}
              </p>

              {q.options && q.options.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {q.options.map((opt) => {
                    const selected = chosenIds.includes(opt.id);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={isAnswered || disabled || submitting}
                        aria-pressed={selected}
                        onClick={() => toggleOption(q, opt.id)}
                        className={cn(
                          'inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-left text-xs font-medium transition-all',
                          selected
                            ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                            : 'border-border bg-card text-foreground hover:border-primary/40 hover:bg-accent',
                          (isAnswered || disabled) && 'cursor-default opacity-80',
                        )}
                        title={opt.description}
                      >
                        {selected && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {allowFreeform && !isAnswered && (
                <div>
                  <label htmlFor={`q-${toolCallId}-${q.id}`} className="sr-only">
                    {q.question}
                  </label>
                  <input
                    id={`q-${toolCallId}-${q.id}`}
                    type={
                      typeof q.allowFreeForm === 'object' && q.allowFreeForm.secret
                        ? 'password'
                        : 'text'
                    }
                    value={freeformText}
                    disabled={disabled || submitting}
                    onChange={(e) =>
                      setFreeformByQuestion((prev) => ({
                        ...prev,
                        [q.id]: e.target.value,
                      }))
                    }
                    placeholder={
                      q.options && q.options.length > 0
                        ? 'Or write your own response…'
                        : 'Type your response…'
                    }
                    className="h-9 w-full rounded-xl border border-input bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground transition-colors focus-visible:outline-2 focus-visible:outline-ring"
                  />
                </div>
              )}

              {isAnswered && freeformText && (
                <p className="rounded-xl bg-background/80 px-3 py-2 text-xs text-muted-foreground">
                  Your answer:{' '}
                  <span className="font-medium text-foreground">{freeformText}</span>
                </p>
              )}
            </div>
          );
        })}
      </div>

      {!isAnswered && (
        <div className="mt-4 flex justify-end">
          <button
            type="submit"
            disabled={!canSubmit}
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-medium text-primary-foreground shadow-xs transition-all hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <SendHorizontal className="size-3.5" aria-hidden="true" />
            <span>{submitting ? 'Sending…' : 'Continue'}</span>
          </button>
        </div>
      )}
    </form>
  );
}
