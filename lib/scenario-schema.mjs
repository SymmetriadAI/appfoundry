import { z } from 'zod';

export const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
export const factValue = z.union([z.boolean(), z.number().int(), slug]);
export const factsSchema = z.record(slug, factValue)
  .refine(facts => Object.keys(facts).length > 0 && Object.keys(facts).length <= 32);

export const featureDecisions = {
  view: ['empty', 'failure'],
  create: ['validation', 'duplicates', 'failure'],
  edit: ['permission', 'validation', 'conflict', 'failure'],
  delete: ['permission', 'confirmation', 'retention', 'recovery'],
  search: ['empty', 'filters', 'reset', 'failure'],
  async: ['permission', 'progress', 'retry', 'cancellation', 'conflict'],
  cancel: ['permission', 'confirmation', 'retention', 'conflict', 'recovery'],
  upload: ['permission', 'limits', 'duplicates', 'failure', 'retention'],
  access: ['permission', 'visibility', 'denial'],
  action: ['failure', 'duplicates'],
};

export const passiveKinds = ['view', 'search'];

export const usesScenarios = run => run.protocolVersion >= 15 &&
  (run.requirementsPolicy >= 2 || run.requirements?.version === 2);
