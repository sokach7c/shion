import type { components } from './schema';

/**
 * Backend DTOs generated from the API's OpenAPI document (`pnpm gen:api`).
 * Use `Dto<'ClientRecord'>` instead of hand-writing response shapes.
 */
export type Dto<Name extends keyof components['schemas']> = components['schemas'][Name];
