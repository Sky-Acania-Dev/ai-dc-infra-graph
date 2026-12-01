import type { Tier } from "./types";

/** Round caps consume one stroke-width of each SVG gap. Keep 6px of clear space. */
export function tierDash(tier: Tier, strokeWidth: number): string | undefined {
  if (tier === 1) return undefined;
  const dash = Math.max(0, 12 - strokeWidth), gap = 6 + strokeWidth;
  return tier === 2 ? `${dash} ${gap}` : `0 ${gap}`;
}

export function TierSample({tier}: {tier: Tier}) {
  return <svg className="routing-tier-sample" width="46" height="8" viewBox="0 0 46 8" aria-hidden="true">
    <line x1="2" y1="4" x2="44" y2="4" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeDasharray={tierDash(tier, 3)} />
  </svg>;
}
