import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LLM_MASK_FIELDS: z.string().default('').transform(text =>
    text.split(',').map(field => field.trim()).filter(Boolean)),
  LLM_DRY_RUN: z.enum(['true','false']).default('false'),
  LLM_MAX_REQUEST_BYTES: z.coerce.number().int().positive().max(67108864).default(4194304),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  SERVER_API_KEY: z.string().min(24).max(512).regex(/^[A-Za-z0-9._~+/-]+=*$/),
  LOG_FORMAT: z.enum(['json', 'console']).default('json'),
  LOG_BODY_MODE: z.enum(['none', 'validated']).default('none'),
  NODE_TLS_REJECT_UNAUTHORIZED: z.literal('1').optional()
}).superRefine((config, ctx) => {
  if (config.LLM_DRY_RUN === 'true' && config.NODE_ENV !== 'test')
    ctx.addIssue({ code: 'custom', path: ['LLM_DRY_RUN'], message: 'Dry run requires test mode' });
  if (config.NODE_ENV === 'production' && config.LOG_FORMAT !== 'json')
    ctx.addIssue({ code: 'custom', path: ['LOG_FORMAT'], message: 'Production requires JSON' });
});

export type Config = z.infer<typeof schema>;

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success)
    throw new Error('Invalid configuration: ' + result.error.issues.map(i => i.path.join('.')).join(', '));
  return result.data;
}
