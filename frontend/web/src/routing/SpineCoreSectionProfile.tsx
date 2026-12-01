import type { SpineCoreProfile } from "./bundleOrderTypes";
import { CABLE_STYLES } from "./RouteStroke";

export function SpineCoreSectionProfile({ profile, reversed }: { profile: SpineCoreProfile; reversed: boolean }) {
  const { passage, tray, outer_family, inner_family, routed_spine_core_count, lc_count, cat6_count } = profile;
  const sides = [`Inner · ${inner_family}`, `Outer · ${outer_family}`];
  if (reversed) sides.reverse();
  const trunkColor = CABLE_STYLES.MPO_TRUNK_T2_T1_RO.color;
  return <section className="spine-core-profile" aria-label="Spine-to-Core design profile">
    <h5>{passage} · {tray === "UPPER" ? "Upper tray" : "Lower tray"} design profile</h5>
    <svg viewBox="0 0 280 112" role="img" aria-label="Qualitative section with LC above Spine-to-Core and Cat6 below">
      <rect x="8" y="5" width="264" height="102" fill="#f8fafc" stroke="#71869b" />
      <rect x="8" y="5" width="264" height="17" fill={lc_count ? "#dbeafe" : "#eef2f7"} />
      <rect x="8" y="22" width="264" height="68" fill={trunkColor} opacity={routed_spine_core_count ? 0.26 : 0.12} />
      <path d="M 8 22 H 272 M 8 90 H 272 M 140 25 V 87" stroke="#71869b" strokeDasharray="3 2" />
      <rect x="8" y="90" width="264" height="17" fill={cat6_count ? "#fee2e2" : "#eef2f7"} />
      <g textAnchor="middle" fill="#18364c" fontSize="10">
        <text x="140" y="17">{lc_count ? `LC · ${lc_count.toLocaleString()} cables` : "LC strip · no routed LC on this span"}</text>
        <text x="140" y="40" fontWeight="700">{routed_spine_core_count ? `S-C ROCE · ${routed_spine_core_count.toLocaleString()} cables` : "S-C ROCE · drawn, route unresolved"}</text>
        <text x="74" y="64">{sides[0]}</text><text x="206" y="64">{sides[1]}</text>
        <text x="140" y="102">{cat6_count ? `Cat6 · ${cat6_count.toLocaleString()} cables` : "Cat6 strip · no routed Cat6 on this span"}</text>
      </g>
    </svg>
    <small>Drawing profile · relative space only.{!profile.routed_by_family[inner_family] && ` Inner space reserved for ${inner_family}.`}</small>
    <small>Spine end: farther runs inward. Core end: farther runs below.</small>
  </section>;
}
