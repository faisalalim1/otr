import type { z } from 'zod';
import { AppError } from './app-error.js';

/** Validates input with a Zod schema; failures become 400 VALIDATION_FAILED with field details. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const r = schema.safeParse(input);
  if (!r.success) {
    const fields: Record<string, string> = {};
    for (const issue of r.error.issues) fields[issue.path.join('.') || '_'] = issue.message;
    throw new AppError('VALIDATION_FAILED', 'Some fields are missing or invalid.', { fields });
  }
  return r.data;
}
