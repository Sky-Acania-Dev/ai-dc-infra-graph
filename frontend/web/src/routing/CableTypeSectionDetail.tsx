import type { ReactNode } from "react";
import type { OrderUnit, PairGridRules, PairGridShape } from "./bundleOrderTypes";
import { pairKey } from "./pairGridLayout";
import {
  countSectionCables, cropSection, RackPairBundleContents, SectionGroupGrid, type SectionDrawing,
} from "./RackPairSection";
import { SectionCallout } from "./SectionCallout";
import type { SectionCableType } from "./sectionCableTypes";
import type { SectionRackPair } from "./sectionRackPairs";

const pairOrderLabels = { RACK_PAIR: "rack labels", SOURCE: "source rack position", DESTINATION: "destination rack position", ROW_DISTANCE: "row separation" };
const shapeLabel = (shape: PairGridShape) => `${shape.columns} × ${shape.layers ?? "auto"}`;

export function CableTypeSectionDetail({ group, pairs, activePair, drawing, rules, customized, selected, onSelectPair,
  onSelectUnit, onClose, arrangeButton, children }: {
  group: SectionCableType; pairs: SectionRackPair[]; activePair?: SectionRackPair; drawing: SectionDrawing;
  rules: PairGridRules; customized: boolean; selected: string | null;
  onSelectPair: (key: string) => void; onSelectUnit: (unit: OrderUnit) => void; onClose: () => void;
  arrangeButton?: ReactNode; children?: ReactNode;
}) {
  const localDrawing = cropSection(drawing, group.bounds);
  const rackPairs = pairs.filter(pair => pair.rackPair).length;
  const override = rules.overrides.find(entry => pairKey(entry.cabinet_uids) === activePair?.key);
  return <SectionCallout title={group.label}
    summary={`${rackPairs} ${rackPairs === 1 ? "rack pair" : "rack pairs"} · ${countSectionCables(group.units)}`} onClose={onClose}>
    {localDrawing ? <div className="rack-pair-section-enlarged">
      <SectionGroupGrid drawing={localDrawing} groups={pairs} activeKey={activePair?.key ?? null} onSelect={onSelectPair} level="rack-pair-detail" />
    </div> : <div className="rack-pair-bundle-list" aria-label="Rack pairs without in-grid positions">
      {pairs.map(pair => <button type="button" key={pair.key} onClick={() => onSelectPair(pair.key)} aria-pressed={activePair?.key === pair.key}>{pair.label}</button>)}
    </div>}
    {group.cableType && <fieldset className="cable-type-rules-summary">
      <legend>Arrangement rules</legend>
      <small>{customized ? "Type-specific rules" : "Section defaults"} · {rules.pairs_across} rack pairs across · {rules.max_block_rows ?? "auto"} block rows</small>
      <small>Pair order by {pairOrderLabels[rules.pair_order]}{rules.reverse_pairs ? " · reversed" : ""} · bundle grid {shapeLabel(rules.inner)}</small>
      <small>Bundle order by {rules.bundle_order === "LABEL" ? "label" : "type, then label"}{rules.reverse_bundles ? " · reversed" : ""}</small>
      {arrangeButton}
    </fieldset>}
    {activePair && <fieldset>
      <legend>{activePair.label}</legend>
      {activePair.rackPair && group.cableType && <small>{override ? "Pair override" : "Bundle grid"} · {shapeLabel(override ?? rules.inner)}</small>}
      <RackPairBundleContents group={activePair} drawing={drawing} selected={selected} onSelectUnit={onSelectUnit} />
      {children}
    </fieldset>}
  </SectionCallout>;
}
