import { z } from 'zod';
import { HARNESS_IDS } from './harnesses.js';

export const HarnessIdSchema = z.enum(HARNESS_IDS);

export const AnswerQuestionSchema = z.object({
  turnId: z.string().uuid(),
  toolCallId: z.string().min(1),
  action: z
    .enum(['answered', 'partially-answered', 'declined', 'cancelled'])
    .default('answered'),
  answers: z
    .record(
      z.string(),
      z.object({
        optionIds: z.array(z.string()),
        freeform: z.string().optional(),
      }),
    )
    .optional(),
});
export type AnswerQuestionInput = z.infer<typeof AnswerQuestionSchema>;

export const CreateChatSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  defaultHarness: HarnessIdSchema.optional(),
  defaultModel: z.string().trim().min(1).max(120).optional(),
});
export type CreateChatInput = z.infer<typeof CreateChatSchema>;

export const UpdateChatSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    defaultHarness: HarnessIdSchema.optional(),
    defaultModel: z.string().trim().min(1).max(120).optional(),
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.defaultHarness !== undefined ||
      data.defaultModel !== undefined,
    { message: 'At least one field must be provided' },
  );
export type UpdateChatInput = z.infer<typeof UpdateChatSchema>;
