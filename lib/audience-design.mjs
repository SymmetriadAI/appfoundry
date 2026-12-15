import { audienceMarkets, inferMarket } from './product-modules.mjs';

// Scores describe preferences between usable designs. The playback, access,
// readability and signed behavior checks remain independent of these weights.
export const designProfiles = {
  toc: {
    weights: { originality: 30, beauty: 25, character: 20, delight: 15, clarity: 10 },
    intent: 'Start with a surprising, beautiful image or interaction specific to this product. Build the composition around the real object of the task. Shape typography, materials and negative space together. Make the signature visible on first open at both widths, even with zero records. Give the empty state a distinctive invitation to act without inventing data. Carry the idea into the populated view by giving the object the user cares about most visual prominence. A logo, palette or detail hidden in a dialog alone is insufficient. Give success an emotional payoff that also works with reduced motion. A shorter path or more obvious button alone cannot compensate for interchangeable design.',
  },
  tob: {
    weights: { structure: 25, precision: 25, modernity: 20, innovation: 20, consistency: 10 },
    intent: 'Let a professional identify the object, evidence, decision and consequence at a glance. Design a contemporary spatial and typographic system with precise alignment, purposeful density and restrained color. Invent a useful way to compare, inspect or act in context. Keep the selected identity, permissions, recovery, keyboard path and audit trail unequivocal. A generic table with a new skin lacks interaction innovation.',
  },
  auto: {
    weights: { composition: 20, hierarchy: 20, craft: 20, identity: 20, fit: 20 },
    intent: 'The audience is unresolved. Use the confirmed task, content and constraints. Seek a distinctive composition, coherent hierarchy, fine craft and recognizable identity. Avoid assumptions about professional or personal use.',
  },
};

const classified = tag => tag === 'toc' || tag === 'tob';

export function designMarkets(brief, run) {
  const { market, audiences } = audienceMarkets(brief, run);
  const actors = new Map(brief.audiences.map(a => [a.id, a]));
  const planned = new Map(run.modulePlan?.audiences?.map(a => [a.id, a.market]));
  return new Map(audiences.map(({ id, market: tag }) => {
    const actor = actors.get(id);
    const own = [actor.market, run.market, planned.get(id), tag].find(classified);
    // Never lend the only classified actor's market to a different actor.
    const fallback = audiences.length === 1 && classified(market) ? market : inferMarket((actor.needs ?? []).join(' '));
    return [id, own ?? (classified(fallback) ? fallback : 'auto')];
  }));
}

export function audienceGuidance(tasks) {
  const markets = [...new Set(tasks.map(task => task.market).filter(Boolean))];
  if (!markets.length) return {};
  return { audiences: Object.fromEntries(markets.map(key => [key, designProfiles[key]])),
    refinement: 'Apply the relevant intent per actor, including on shared pages. Preserve the winning composition, expressive detail or interaction through refinement. Fix local contrast, focus, collisions or clipping at their source. Never sacrifice a signature for a stylistic preference. Unreadable critical content, inaccessible actions, wrong objects, broken permissions, lost data and blocked tasks must be fixed.' };
}
