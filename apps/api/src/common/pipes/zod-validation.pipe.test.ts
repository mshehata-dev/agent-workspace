import { BadRequestException } from '@nestjs/common';
import { CreateChatSchema, UpdateChatSchema } from '@agent-workspace/shared';
import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../config/env.js';
import { ZodValidationPipe } from './zod-validation.pipe.js';

describe('ZodValidationPipe & env config', () => {
  it('parses valid input and strips unknown keys', () => {
    const pipe = new ZodValidationPipe(CreateChatSchema);
    const parsed = pipe.transform({
      title: '  My App  ',
      defaultHarness: 'opencode',
      extraField: 'should-be-stripped',
    });

    expect(parsed).toEqual({
      title: 'My App',
      defaultHarness: 'opencode',
    });
  });

  it('throws structured BadRequestException when validation fails', () => {
    const pipe = new ZodValidationPipe(UpdateChatSchema);

    try {
      pipe.transform({});
      expect.fail('Expected ZodValidationPipe to throw BadRequestException');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      const response = (error as BadRequestException).getResponse() as {
        message: string;
        issues: Array<{ path: string; message: string }>;
      };
      expect(response.message).toBe('Validation failed');
      expect(response.issues[0]?.message).toContain('At least one field');
    }
  });

  it('validates and applies defaults in parseEnv', () => {
    const defaults = parseEnv({});
    expect(defaults.PORT).toBe(3005);
    expect(defaults.SANDBOX_DEV_PORT).toBe(8080);
    expect(defaults.SANDBOX_WARM_POOL_SIZE).toBe(1);
    expect(defaults.SANDBOX_IDLE_TIMEOUT_SECONDS).toBe(900);

    const custom = parseEnv({ PORT: '4010', SANDBOX_DEV_PORT: '3000' });
    expect(custom.PORT).toBe(4010);
    expect(custom.SANDBOX_DEV_PORT).toBe(3000);

    expect(() => parseEnv({ PORT: 'not-a-port' })).toThrow();
  });
});
