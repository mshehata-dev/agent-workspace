'use client';

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { sanitizeToolPayload } from '@/lib/humanize';
import { cn } from '@/lib/utils';
import type { DynamicToolUIPart, ToolUIPart } from 'ai';
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  Loader2Icon,
  PauseCircleIcon,
  SparklesIcon,
} from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { isValidElement, useMemo } from 'react';
import { CodeBlock } from './code-block';

export type ToolProps = ComponentProps<typeof Collapsible>;

export const Tool = ({ className, ...props }: ToolProps) => (
  <Collapsible
    className={cn(
      'group/tool not-prose my-1 w-full overflow-hidden rounded-xl border border-border/75 bg-card/55 transition-colors hover:border-border',
      className,
    )}
    {...props}
  />
);

export type ToolPart = ToolUIPart | DynamicToolUIPart;

export type ToolHeaderProps = {
  title?: string;
  subtitle?: string;
  className?: string;
  icon?: ReactNode;
  isTurnActive?: boolean;
} & (
  | { type: ToolUIPart['type']; state: ToolUIPart['state']; toolName?: never }
  | {
      type: DynamicToolUIPart['type'];
      state: DynamicToolUIPart['state'];
      toolName: string;
    }
);

function renderStatusIndicator(
  status: ToolPart['state'],
  isTurnActive = true,
): ReactNode {
  switch (status) {
    case 'output-available':
      return (
        <CheckIcon
          className="size-3.5 text-emerald-600 dark:text-emerald-400"
          aria-label="Completed"
        />
      );
    case 'input-available':
    case 'input-streaming':
      if (!isTurnActive) {
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
            <PauseCircleIcon className="size-2.5" aria-hidden="true" />
            <span>Interrupted</span>
          </span>
        );
      }
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
          <Loader2Icon className="size-2.5 animate-spin" aria-hidden="true" />
          <span>Running</span>
        </span>
      );
    case 'approval-requested':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
          <ClockIcon className="size-2.5" aria-hidden="true" />
          <span>Waiting</span>
        </span>
      );
    case 'output-denied':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
          <span>Declined</span>
        </span>
      );
    case 'output-error':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-destructive/12 px-2 py-0.5 text-[10px] font-medium text-destructive">
          <AlertCircleIcon className="size-2.5" aria-hidden="true" />
          <span>Failed</span>
        </span>
      );
    default:
      return null;
  }
}

export const ToolHeader = ({
  className,
  title,
  subtitle,
  icon,
  type,
  state,
  toolName,
  isTurnActive = true,
  ...props
}: ToolHeaderProps) => {
  const derivedName =
    type === 'dynamic-tool' ? toolName : type.split('-').slice(1).join('-');

  return (
    <CollapsibleTrigger
      className={cn(
        'flex w-full min-w-0 items-center justify-between gap-2.5 px-3 py-1.5 text-left transition-colors hover:bg-accent/45',
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <ChevronRightIcon
          className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=open]/tool:rotate-90"
          aria-hidden="true"
        />
        <span className="shrink-0 text-muted-foreground">
          {icon ?? <SparklesIcon className="size-3.5" />}
        </span>
        <span className="shrink-0 whitespace-nowrap text-xs font-medium text-foreground">
          {title ?? derivedName}
        </span>
        {subtitle && (
          <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
            {subtitle}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center">
        {renderStatusIndicator(state, isTurnActive)}
      </div>
    </CollapsibleTrigger>
  );
};

export type ToolContentProps = ComponentProps<typeof CollapsibleContent>;

export const ToolContent = ({ className, ...props }: ToolContentProps) => (
  <CollapsibleContent
    className={cn(
      'scroller max-h-72 space-y-3 overflow-y-auto border-t border-border/65 bg-muted/20 p-3 text-popover-foreground outline-none',
      className,
    )}
    {...props}
  />
);

export type ToolInputProps = ComponentProps<'div'> & {
  input: ToolPart['input'];
};

export const ToolInput = ({ className, input, ...props }: ToolInputProps) => {
  const formatted = useMemo(
    () => JSON.stringify(sanitizeToolPayload(input), null, 2),
    [input],
  );

  return (
    <div className={cn('space-y-1.5 overflow-hidden', className)} {...props}>
      <h4 className="text-[11px] font-medium text-muted-foreground">Input</h4>
      <div className="rounded-xl bg-muted/40">
        <CodeBlock code={formatted} language="json" />
      </div>
    </div>
  );
};

export type ToolOutputProps = ComponentProps<'div'> & {
  output: ToolPart['output'];
  errorText: ToolPart['errorText'];
};

export const ToolOutput = ({
  className,
  output,
  errorText,
  ...props
}: ToolOutputProps) => {
  const sanitized = useMemo(() => sanitizeToolPayload(output), [output]);

  if (!(output || errorText)) {
    return null;
  }

  let Output = <div>{output as ReactNode}</div>;

  if (typeof output === 'object' && !isValidElement(output)) {
    Output = (
      <CodeBlock code={JSON.stringify(sanitized, null, 2)} language="json" />
    );
  } else if (typeof output === 'string') {
    Output = (
      <CodeBlock
        code={typeof sanitized === 'string' ? sanitized : output}
        language="log"
      />
    );
  }

  return (
    <div className={cn('space-y-1.5', className)} {...props}>
      <h4 className="text-[11px] font-medium text-muted-foreground">
        {errorText ? 'Issue' : 'Result'}
      </h4>
      <div
        className={cn(
          'overflow-x-auto rounded-xl text-xs [&_table]:w-full',
          errorText
            ? 'border border-destructive/25 bg-destructive/10 p-2.5 text-destructive'
            : 'bg-muted/40 text-foreground',
        )}
      >
        {errorText && <div>{errorText}</div>}
        {Output}
      </div>
    </div>
  );
};
