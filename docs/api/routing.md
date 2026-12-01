# LBB01 schematic routing API

Routing describes technician-facing cold-aisle pathways in local integer inches. It uses existing PostgreSQL `Room` and `Cabinet` entities and stores routing domain tables, including optional manual segment markings, bundle occupations/contents/connections, junction working areas, cabinet attachments and manual cable-group routes. Generated graph nodes and edges are never persisted. Existing cable topology and halls without routing layouts continue to work independently.

## Local U-turn / slack storage V1

### Ordered route maneuvers

The batch route editor accepts an ordered list of **Pass through**, **Slack storage · keep direction**, and **U-turn · reverse direction** stops, including segments outside the current route. Local A* constructs each group's own approach and continuation on enabled tier pathways. A U-turn includes the selected incoming edge and its opposite return traversal; the next stop continues from that return endpoint. Repeat clicks append separate visits. Use Remove, Undo or reorder controls to change the list. Up to eight shared stops are supported; complete chains accept at most 4,000 edge occurrences and 32 maneuvers. Invalid or incomplete drafts never send a save request.

Shared planning also handles tier-only edits with no required stops. It retains each group's current route when endpoint tiers are unchanged and maps the same physical chain to a common selected tier where possible. Otherwise it proposes a shortest path on the selected endpoint tiers. Existing maneuver routes that cannot be mapped intact require explicit rebuilding rather than silently losing their stops. Each group retains its own optimistic version; saving remains explicit and atomic. A* reads never change saved routes.

**Start over with A* shortest path** explicitly discards the existing route intent in every selected group's local draft, clears shared stops and maneuvers, and computes fresh paths using each group's selected endpoint tiers. Add new stops or save the shortest proposals; Cancel preserves all saved assignments. This is distinct from restoring inventory-policy defaults and does not send a write until **Save manual batch**. The original shared-click list was not persisted for existing routes, so it cannot be reconstructed exactly from their saved full paths; the editor explains this when reopening a manual batch.

Manual save/preview inputs accept `maneuvers: [{uid?, after_edge_index, kind, position_in?, extra_length_in?, host_start_in?, host_end_in?, notes?}]` per group/prefix. Index zero means after the first edge occurrence. Kinds are `U_TURN` and `SLACK_STORAGE`. U-turns must immediately return along the same horizontal edge. Ordinary loops, unmarked backtracking, storage on a vertical opening, invalid dimensions and duplicate occurrences/identities are rejected. Slack storage does not permit a flow reversal. Optional positions are integer-inch offsets from the hosting interval's low-coordinate end; extra stored length is per cable. Blank length remains unknown.

Maneuvers persist as explicit domain markers between existing `RoutingManualCableRoute.legs` intervals, including stable pathway owner, tier, hosting bounds and measurements. Generated edge IDs are not persisted. Repeated directed legs remain distinct and resolve after harmless graph subdivision. This extends the existing JSON domain representation without a migration or rewriting old manual records. `route.maneuvers` returns resolved occurrence indices and labels. Each cable is counted once in segment membership, while repeated traversals contribute separately to **Planar pathway length**. Extra stored length and its unknown count are separate metrics. Map markers and rack-pair/type cards expose the stops.

Turnaround is **schematic at the selected graph segment end**, not a surveyed turn position or measured curve. Optional position annotates the hosting interval and does not shorten the graph traversal or define bend radius. Position/slack-length optimization remains future work. Standalone V1 annotations below keep their old contract; choose **Plan route with multiple / off-route storage stops** from that form for actual route reversals. Existing annotations are not silently promoted into route maneuvers.

Validation on a restored live database covered 732,035 LBB01 cables, 9,526 route groups and 413 saved manual routes. A three-group U-turn/slack batch returned 7,365 bytes, matched a complete reload, survived a simulated graph subdivision, and preserved unique segment membership. The production TypeScript engine, compact merger and summary-cache round trip accepted the saved repeated visits. Every audit write was rolled back. Browser checks additionally saved tier-only changes without map clicks, then an off-route U-turn and slack stop for CAT6a/LC/MPO on 011–012; repeat clicks appended another visit, explicit removal worked, and the saved map/details showed both maneuvers. Temporary browser routes were reset and the 413 original manual records retained their fingerprint. All 134 backend routing tests, 158 frontend tests, TypeScript and the production build passed.

In **Topology → Conceptual routes**, select rack-pair/type checkboxes and choose **Assign U-turn / slack storage**. Choose a shared segment/tier in the form or click that pathway on the map. Position and extra stored length are optional and accept integer inches or feet/inches. The allowed position range is the intersection actually used by the selected routes; absent values stay unknown. The assignment applies the same extra length to each cable in each selected group. A badge annotates the hosting interval, with explicit unknown-position labeling rather than an inferred turn location.

`POST /routing/layouts/{layout_uid}/cable-storage/batch` requires manager access:

```json
{
  "scope": "hall",
  "topology_revision": "current review topology_revision",
  "groups": [{"group_uid": "review-group:…", "expected_version": null, "expected_manual_version": null}],
  "segment_id": "physical segment_id from planning_segments",
  "tier": 1,
  "kind": "SLACK_STORAGE",
  "position_in": null,
  "extra_length_in": 192,
  "notes": "Store an additional 16 feet per cable here"
}
```

`kind` is `U_TURN` or `SLACK_STORAGE`. `position_in` is the offset from the physical segment's low-coordinate end. It must lie inside both the hosting segment and every selected group's used portion on that tier. Openings cannot host storage. `extra_length_in` is additional stored length, independent of **Planar pathway length**; null means unknown and zero means explicitly zero. No total cable length, bend radius, packing footprint or physical turning position is inferred.

The response is `{updated_group_uids, review}` using the existing indexed encoding for hall scope. Selected groups have a `storage_assignment` containing its own version, kind, stable pathway owner, integer-inch bounds/tier/direction, optional position/extra length, notes and `VALID`/`NEEDS_REVIEW` status. The persisted position is an owner-axis station (a local length offset for rack-tray links); subtract `start_in` for a relative display. Reads do not write or reroute. Disabled pathways, direction changes or removed route coverage retain the assignment as `NEEDS_REVIEW` until explicitly reassigned or removed. Saved metadata survives harmless graph subdivision.

V1 supports one storage assignment per rack-pair/type group. Saving replaces that assignment only; it never changes manual route legs, revision, editor identity or version, and never promotes defaults to manual routes. All 1–200 batch members are validated before any mutation. Stale topology, storage or manual-route versions return 409. Invalid dimensions, tiers or route membership return 422. Submit `remove: true` with the same versioned group list to remove assignments without needing a valid hosting segment or changing a route.

Migration `c53b02e7f901` adds only `routing_cable_storage`, with a layout FK, group uniqueness, integer dimension/tier/position constraints and downgrade support. It does not modify existing manual routing records. This is a local storage annotation; graph-level out-and-back routes remain a later extension. The known sectional placement and physical capacity of the detour remain unassigned.

## Map gestures and batch route editing

Check cable-type boxes across cards or pages. Set/Change on any selected card edits the entire checked selection; the sticky batch toolbar shows its total scope. Multi-group editing starts with shared required segments, and each group retains its own endpoints and locally validated complete chain. The storage action appears both in that toolbar and on every selected card. Opening/canceling either editor never changes a saved route.

Phone pinch requires two touches inside the layout map. Trackpad pinch is handled with non-passive wheel listeners on the map element, preventing simultaneous browser/page zoom. WebKit gesture events use the same local scope, without double-applying touch-pointer zoom. The ordinary cabinet map also accepts phone/trackpad pinch while retaining normal wheel scrolling. Header and side-panel gestures are not intercepted.

Multi/Remove mode and Shift/Ctrl/Command selection gestures on the cabinet map accept cabinet targets only. Row backgrounds, pathways, junctions, cabinet attachments and blank space cannot replace or clear a rack selection. Pointer mode still opens their normal inspectors. Route construction and storage hosting-segment editing explicitly accept pathway clicks regardless of the rack selection mode. The row inspector shows the row's section, A/B pair position, linked cabinets and cold-side route; it does not bulk-select the row's cabinets.

Manual batch saves now reuse a request-local `RoutingReviewSnapshot`: the validated layout, cabinet inventory/counts and derived planner are read/built once. The response updates saved assignments over that snapshot; unchanged group paths are reused, while new manual versions and reset assignments are resolved again. There is no cross-request routing cache: the next request still reads current inventory/configuration. Atomic validation, layout locking and per-group optimistic versions are unchanged. Hall mutation responses use the same direct JSON serialization as the existing indexed hall-review GET. Current clients request compact responses as described below.

`python -m tests.performance.check_routing_manual_save` runs only on a `junction_test_*` database and rolls back all route edits. One comparison on the 699,243-cable / 9,482-group test copy saved 12 groups in 19.346 seconds with legacy rebuilding/serialization and 10.215 seconds after optimization (47.2% faster). Inventory aggregation, layout reads and graph builds dropped from two to one. Both responses matched fresh reads and rejected stale saves; the manual-route fingerprint was unchanged after rollback. The benchmark now also compares compact saves using real bottom-tier changes. `node --experimental-strip-types tests/performance/check_review_changes.mjs` verifies the production TypeScript merger and overview-cache round trip against its generated API fixture.

## Compact mutation responses

Hall reviews include an opaque `review_revision` covering graph-table ordering, groups, metadata, membership and storage assignments; volatile build timing is excluded. Manual save/reset and storage batches accept optional `response_mode: "changes"` and `expected_review_revision` copied from the loaded review. Legacy requests retain the complete `{updated_group_uids, review}` response.

When the loaded review matches the current validated snapshot, the response is `{updated_group_uids, review_patch}`. The patch has `encoding: "review-changes-v1"`, base/new review revisions, topology revision, graph/group table sizes, `group_updates: [{index, value}]`, `load_updates: [{edge_index, value}]`, and refreshed summary counters. Group values use existing indexed route references. Load values use existing global group/edge table indices; null removes an empty load. Graph tables, cabinet lists, unaffected groups and individual cable records are omitted. Storage-only edits normally have no load updates.

If another technician changed an unselected group, storage, inventory, or graph metadata since the loaded review, the server returns a complete authoritative review rather than an unsafe patch. Selected-group version conflicts and invalid topology still reject the write normally. The frontend validates indices, connected paths, memberships and counts before merging; unchanged graph/group/load objects are retained. If a late response no longer matches the browser's current revision, the client makes a fresh GET rather than retrying the successful write. Updated summaries persist the new revision so subsequent saves continue to negotiate compact replies.

On the 699,243-cable / 9,482-group test copy, changing 12 groups to bottom-tier paths returned 14,479 bytes instead of 13,398,908 bytes (99.89% smaller), including 12 group updates and eight pathway membership updates. The production TypeScript merger took 3.41 ms and matched a fresh complete review, including the overview-cache round trip. Server validation still processes the current review; measured compact/full saves took 13.321/11.651 seconds in that run, so this change reduces transfer and browser work rather than eliminating server calculation. Browser verification also saved and reset three groups using compact replies; all five original manual routes retained their fingerprint after temporary edits were cleared. Validation passed 84 backend routing tests, 151 frontend tests, TypeScript and the production build. Docker was not updated.

## Setup

Apply `python -m alembic upgrade head`, start the backend, and open **Routing** in the web app. A manager can initialize LBB01 DH1 with `POST /routing/initialize-lbb01` and `{ "building_id": "A" }`. Initialization requires an existing LBB01 `DH1` or `DH1-1` Room and links each section to the corresponding `DH1-1` through `DH1-5` Room when available. Repeat initialization preserves existing configuration.

The user-confirmed arrangement is ten cabinets per row, north cabinets 801–1600 and south cabinets 1–800. Each section has sixteen rows/eight pairs per side. The initializer creates 80 pairs, 160 rows, 160 cold-side routes and four section-gap routes. It creates no pathway tiers or vertical openings. Cabinet ranges link to existing numeric LBB01 inventory; they do not create duplicate Cabinet records. Later row/pair changes are explicit configuration, never automatic renumbering.

## Endpoints

| Endpoint | Behavior |
| --- | --- |
| `GET /routing/layouts?project_uid=LBB01&building_id=A&hall_code=DH1` | Find the physical hall's layout; returns an empty list when uninitialized |
| `POST /routing/layouts` | Create a layout anchored to an existing Room, with five sections, five bands and four gap routes |
| `GET /routing/layouts/{uid}` | Domain configuration and backend-resolved geometry |
| `PATCH /routing/layouts/{uid}` | Edit dimensions, name and cabinets per row |
| `DELETE /routing/layouts/{uid}` | Remove the layout and its routing records |
| `GET /routing/layouts/{uid}/graph` | Deterministic derived graph |
| `POST /routing/layouts/{uid}/route-preview` | Route between `start_node_id` and `end_node_id` |
| `GET /routing/layouts/{uid}/placement-sources` | Existing building cable bundles and project cable/bundle groups eligible for sectional placement |
| `GET, POST /routing/layouts/{uid}/{resource}` | List/create configuration records |
| `GET, PATCH, DELETE /routing/layouts/{uid}/{resource}/{record_uid}` | Read/edit/remove a configuration record, subject to domain invariants |

Resources are `sections`, `bands`, `row-pairs`, `cabinet-rows`, `cross-routes`, `cross-route-tiers`, `passage-tiers`, `vertical-transitions`, `segment-annotations`, `bundle-placements`, `bundle-connections`, and `cabinet-attachments`. Writes require the existing manager role. Resource payloads are validated by the Pydantic schemas in `backend/schemas/routing.py`; IDs use the repository's `uid` convention. Foreign routing references must belong to the same layout. Duplicate configuration returns 409; invalid dimensions, missing openings and disconnected routes return 422; missing records return 404.

Five sections, the ordered five-band structure, and the associated cross routes are required scaffold. Individual deletion of sections, bands or cross routes is rejected. Cross routes can be disabled; deleting a cabinet row or pair cascades its associated cold-side routes and tiers. Deleting a whole layout removes the scaffold. Reimports preserve routing Room/Building anchors and all routing configuration.

## Geometry and routing

Ordered band widths are 34, 336, 24, 360, 34 inches. The backend derives boundaries, centers 17/382/771, width 788, and cross-route lengths 365/389. The 264-inch module is cold aisle 0–120, A row 120–144, hot aisle 144–240, B row 240–264. Row centers alternate 120/144 inches apart. A/B identifies members of a shared hot aisle; row-field association identifies which side of the hall contains the pair.

North/south pairs occupy parallel longitudinal slots. Each section consumes the larger of its configured north/south pair counts times the module width. LBB01 Building A has a field-measured 32-ft hot-aisle-to-hot-aisle bay at each boundary, compared with 22 ft in a normal bay. The layout adds 120 inches at each of the four boundaries. Empty intermediate sections retain their gaps. A final 120-inch cold-aisle context accommodates the last B row's outward-facing route without changing section offsets or gap stations.

For existing LBB01 Building A layouts still using the original 216-inch gap, `python -m scripts.apply_lbb01_section_spacing` previews the update. Add `--apply` to save it. The update rebases saved passage intervals to their moved anchors and validates each route before committing.

Width/depth/gap dimensions whose centers must stay in integer inches are even-valued. Configured face offsets and stations may be any nonnegative integer inch. The backend derives the module when row/aisle dimensions change. Existing explicit route widths and MANUAL/FIELD_MEASURED stations are preserved. The backend rejects route placement outside the associated cold aisle or section gap.

Every enabled cross-route tier intersects compatible enabled passage tiers at one shared junction node per physical position and tier, including NORTH and SOUTH. There are no overlapping cross/passage nodes or artificial JUNCTION edges. Nodes expose `roles` (JUNCTION, TIER_OPENING, ENDPOINT, STATION), all cross-route/row associations and configured bundle connection IDs. A node can serve both a junction and an opening. CROSS_ROUTE edges join adjacent passages only; missing CENTRAL never produces a NORTH–SOUTH shortcut. PASSAGE edges join sorted stations continuously through all five sections. Each enabled opening creates one bidirectional adjacent-tier VERTICAL edge, and requires both configured passage tiers to be enabled. VERTICAL edges have zero planar length; disabling an opening removes that connectivity. Passage node IDs retain the previous `passage:{band}:station:{station}:tier:{tier}` convention; clients must reload any former cross-node selections.

Route preview minimizes, in order: vertical transition count, planar length, edge count, then the ordered stable edge-ID sequence. It returns ordered nodes and edges, compressed technician instructions, opening labels, `vertical_transition_count`, `planar_length_in`, and `length_label: "Planar pathway length"`.

Each derived `PASSAGE` and `CROSS_ROUTE` edge carries integer-inch `planar_length_in`, `width_in`, optional `elevation_in`, and a resolved label. Width comes from the persisted passage band or cross route; length comes from the backend-resolved centerlines/stations. Route-preview edges retain these values. Vertical edges have zero planar length and `width_in: null` because no separate opening width has been measured. Junctions are shared nodes. Optional elevations describe height above finished floor (AFF); they are metadata, not a graph Z coordinate or a vertical cable-length calculation. The generated graph remains transient.

Row labels derive from explicit section/pair ordering and A/B position, preserving parallel north/south slots. The 021–030 row is **Row 3** on the south side; the aligned 821–830 row is also **Row 3** on the north side. A route label never comes from parsing an arbitrary cabinet name. Passage spans use backend station tokens, such as **South R1–2**, **Central R3–4**, or **North R1–3**. Opening and section-gap endpoints retain their explicit labels.

## Frontend workflow

**Routing** displays all five sections together. Use **Focus section**, the zoom buttons, and the mouse wheel to inspect details. Drag anywhere on either routing map to pan, or click or tap infrastructure to select it. T1/T2/T3 use solid/dashed/dotted styles, with shared SVG definitions for the map and legend. Rounded ends retain 6px of clear gap space. Dash-dot is reserved for possible future T4/T5 styling; those tiers are not currently implemented. Screen offsets and stroke widths affect rendering only. Select infrastructure for details; select a graph node to inspect its roles, incident edges and configured bundle continuations.

The topology cabinet map offers an on/off **Conceptual routes** checkbox. Its subway-style presentation reuses the original cabinet glyphs, category fills, ID/type labels, selection frames, connection badges and progress controls. Small cabinet spacing and wider cold-side gaps make room for routing strokes. Hot aisles are narrower unlabeled gaps. It is explicitly **not to scale**: no physical-width envelopes or dimension annotations appear on this map. SOUTH is left, CENTRAL middle, NORTH right, matching the cabinet-map convention. Cabinet selection continues to drive the existing device and connection panels. The toggle survives section changes. The combined view starts at the selected DH1 section and offers **All sections** / **Fit / reset view** for the continuous global map. **Focus selected cabinet** zooms to nearby row pairs. Segment selection displays actual model length and width independently of screen spacing.

**Geometric routing map** opens the dedicated Routing workspace, whose proportional geometry and default longitudinal orientation are preserved. It retains physical-width envelopes, dimension context, route preview and configuration. Conceptual coordinates are a frontend-only projection of the same domain IDs and graph stations; they never enter pathfinding, persisted geometry or cable-length calculations. Physical openings remain explicit adjacent-tier records on both views.

Resolved layouts include a read-only `cabinets` projection from the existing inventory and `geometry.sections[].data_hall_id`. Each row's cabinet range is scoped to its linked section Room (or the layout's anchor Room when no section Room is configured). Deleted inventory and cabinets in unrelated halls are excluded. Tiles use imported source columns to retain serpentine ordering; missing cabinets leave empty slots. Ambiguous ordering leaves the row context visible without inventing individual positions. Cabinet slots are schematic subdivisions of the row field, not surveyed cabinet footprints. The conceptual map loads the standard cabinet-layout metadata for each section, preserving existing progress displays. The geometric workspace retains its simplified inventory layer, with narrow category strips and a **Cabinets** toggle.

**Configure routing** manages dimensions, band widths, section names, row pairs, A/B rows, pathway tiers and physical openings. Choose an explicit pathway type to add a tier. Disabled tiers remain configurable. Physical-opening forms accept integer inches or feet/inches such as `33'-4"` and show the proposed station before saving. Enable **Route preview**, then select start/destination nodes in the SVG or endpoint selectors. A configuration change clears stale previews.

Vite and nginx both proxy `/routing`. For a separate local validation backend, set `ROUTING_API_TARGET` before launching Vite; the default is `http://127.0.0.1:8000`.

## V1 schematic assumptions

- NORTH/SOUTH measured 34-inch widths may later be confirmed as nominal 36 inches; V1 preserves 34.
- Cold-route envelopes default to touching the cold cabinet face, with configurable face offsets. This is schematic placement.
- DERIVED section-gap routes default to the midpoint of the configured extra spacing. At LBB01 Building A this is 60 inches into the measured 120-inch extra gap. The pathway station itself remains schematic.
- Confirmed LBB01 DH1 measurements are 98 inches AFF for the bottom basket tier on all routes and 116 inches AFF for the top tier on NORTH/SOUTH passages (18 inches higher). Other elevations remain unknown. Vertical distance, rack drops, slack, service loops and exact cable length remain outside V1.

Before field use, configure confirmed tier availability, pathway types and physical opening locations. The route preview validates configured topology and is not construction-design approval.

## Validation

```powershell
python -m pip install -e '.[test]'
python -m unittest tests.unit.test_routing -q
$env:RUN_ROUTING_POSTGRESQL_TESTS='1'
python -m unittest tests.integration.test_routing_postgresql -q
cd frontend/web
npm run test:routing
npm run build
```

PostgreSQL routing tests create and remove their own isolated schema, exercise full migration upgrade, routing downgrade/re-upgrade, initializer idempotency, graph/pathfinding persistence and cutsheet reimport preservation. They do not replace production data. The frontend tests exercise the shared integer-inch parser and formatter; browser validation exercises initialized/uninitialized rendering, tier configuration, opening forms, section focus and route highlighting.
## Conceptual segment markings

The main topology view reuses the standard cabinet graphics and controls, with display spacing independent of physical inches. Hot aisles appear as narrow unlabeled gaps. The geometric Routing page remains proportional and uses its original orientation.

`GET/POST /routing/layouts/{uid}/segment-annotations` and `GET/PATCH/DELETE /routing/layouts/{uid}/segment-annotations/{annotation_uid}` manage manual design markings. Writes require manager access.

A marking references either a `passage_band_uid` with integer `start_station_in` / `end_station_in`, or a `cross_route_uid` with adjacent `from_passage_band_uid` / `to_passage_band_uid` (NORTH–CENTRAL or CENTRAL–SOUTH). Optional `tier` limits it to one tier; null applies to all. `usable=false` excludes covered generated edges from route previews, including coincident cross-route representations at the same station. Overlapping markings on the same physical span/tier are rejected. Passage spans split derived edges at their boundaries. No generated graph records are persisted.

`cable_classes` supports `LC`, `CAT6`, `MPO`, `MPO_TRUNK_T2_T1_RO`, `LC_TRUNK_T2_T1_RO`, `CROSS_SECTION_CAT6`, and `CROSS_SECTION_LC`. The inventory legend also identifies LC RoCE Spine-to-Core cables, including the installed switch-to-FDP legs, separately from ordinary LC and cross-section LC. Unmarked spans are dark gray. Unusable spans are light gray. Multiple classes use separate colored lanes.


Selecting a conceptual segment or cabinet connector opens **ten compact metadata lines and tier/section diagrams on the left**, with **cable summaries on the right**. The tier overview shows known AFF elevations, cable-type markings, bundle placements and explicit adjacent-tier opening records in the selected span (including its endpoints). Each tier has an ordinal grid, with layer 1 at the bottom and position 1 innermost, plus a physical rectangle view when dimensions are entered. A saved viewing/inner-side reference defines what "inner" means. These are bundle occupation envelopes, without tray-fill or structural calculations. Rack-pair summaries share the cabinet connection-card presentation. Each cable type has a **View cables** action that opens the existing sortable, filterable, paginated cable-detail table instead of an inline list. Inventory details are loaded from the existing cabinet connection API and filtered to the selected segment/bundle's exact member IDs and cable type. The routing table is read-only; selecting a table row highlights its route. Closing routing details or selecting a cabinet restores the normal cabinet and connection panels.


## Tier heights and sectional placements

Migration `b5f63c9e0214` adds nullable `elevation_in` to passage and cross-route tiers, nullable `section_reference` to segment annotations, and `routing_bundle_placements`. It is additive and supports downgrade. Heights accept feet/inches in the UI and persist nonnegative integer inches; blank means unknown. Known enabled tier heights must increase with tier number on the same pathway. No elevations are seeded by initialization.

Open **Configure heights / bundle sections** in the left inspector to configure confirmed tiers, save AFF heights, define the section viewing reference, and create/edit/disable/delete bundle placements. An enabled placement requires a usable segment and an explicitly enabled pathway tier. Overlapping occupations and mismatched annotation tiers are rejected.

`source_kind` is `MANUAL`, `BUNDLE`, or `GROUP`. Manual entries need a label. Existing `CableBundle` and cable/bundle `EntityGroup` records are reused through scoped source UIDs; no duplicate inventory entities are created. This uses the application's polymorphic-reference convention. A deleted/reimported source leaves its placement visible as unresolved rather than silently changing its identity; unchanged retired references can be disabled. Optional `cable_class` colors the sectional block and covered route span but does not assign inventory cables. Source lookup loads only when configuration opens.

## Multi-cell and rectangular occupations

Migration `c73a91de4826` extends existing placements instead of replacing them. A section definition defaults to `grid_columns=12`, `grid_rows=8`; both are configurable from 1–64. Older placements remain single-cell footprints. Migration expands a section's default grid when necessary to preserve existing positions outside 12×8.

A placement can have a grid footprint, a physical rectangle, or both:

| Representation | Fields | Origin |
| --- | --- | --- |
| Grid | `layer`, `position`, `slot_width`, `slot_height` | 1-based layer from bottom; position from inner side |
| Physical rectangle | `offset_across_in`, `offset_up_in`, `occupied_width_in`, `occupied_height_in` | Inner edge across the pathway; tray bed upward |

Each set must be entirely specified or entirely null. At least one representation is required. Grid spans must fit the section grid; physical rectangles must fit the pathway width and optional `section_height_in`. The latter is a sectional height above the tray bed, separate from tier AFF elevation. Unknown section height remains null; the drawing labels its vertical extent as auto-fit. Touching rectangle edges are allowed; enabled footprints may not overlap within their respective representation. Grid and physical coordinates are independent; changing the grid does not rescale physical dimensions or infer inch measurements for a cell.

The UI accepts integer inches or feet/inches and converts them to canonical integer inches before saving. Derived millimeter readouts use 25.4 mm/in; metric values are not persisted. No floating-point feet enter domain geometry. **Grid / Physical** switches the sectional display; only one representation is shown at a time. Empty pathways still show an empty section. An unconfigured pathway shows an unassigned-tier section, without manufacturing a saved tier.

`GET /routing/layouts/{uid}` includes `section_occupations`: one entry per configured section/tier, with `cells[row][column]`, where row 0 is bottom, column 0 is the reference edge (inner where applicable; North on CENTRAL), and 0 means empty. Positive integers reference the entry's `occupants` lookup (`value → placement_uid`). One bundle repeats its integer across every occupied cell. Physical-only rectangles do not manufacture grid cells. Arrays and rectangle projections are derived from placement records, rather than redundantly persisted. Graph edges carry covered `bundle_placement_uids` and `cabinet_attachment_uids`.

### Recorded field measurements

| Reported date | Scope | Measurement | Exact inches | Millimeters | Source |
| --- | --- | --- | --- | --- | --- |
| 2026-11-27 | LBB01 FDP 24-trunk LC bundle | Bundle diameter | 2-3/8 in = 19/8 in = 2.375 in | 60.325 mm | User-provided field measurement |

Preserve the fractional-inch diameter exactly. The current physical-placement fields accept whole inches; do not round this measurement into those fields or infer a grid-cell size from it. Applying it to physical sectional packing requires fractional-inch support. This record describes the complete 24-trunk LC bundle's diameter.

## Actual cable membership and sectional selection

Existing `CableBundleCable` links a `CableBundle` to actual `Cable.uid` values. `RoutingBundlePlacement` references that bundle (`source_kind=BUNDLE`) or an existing cable/bundle `EntityGroup` (`source_kind=GROUP`); it stores the footprint independently of membership. MANUAL labels do not imply actual cables. Cable type, count and rack-pair summaries are derived from cable members and their port/cabinet references.

`GET /routing/layouts/{uid}/bundle-placements/{placement_uid}/cables` returns `placement_uid`, `label`, `source_available`, actual `cables` (UID, type, group, cabinet IDs/UIDs, port IDs/names, endpoint labels and notes), and a `summary` grouped by cable type and endpoint cabinet pair. It expands groups of bundles, deduplicates cable IDs, excludes retired sources/cables and enforces layout/project/building scope. Missing placements return 404; manual placements return empty member lists. This read-only endpoint is available to viewers.

Selecting an occupation rectangle or grid footprint filters the right panel to its exact member IDs, opens an enlarged bundle footprint above the main sections and leaves configuration closed. **Show all segment cables** clears the filter and enlarged view. Per-cable positions inside a bundle remain unrecorded; the enlarged view does not invent their packing.

## Cardinal section directions

Migration `e95f41c7a320` adds nullable layout `longitudinal_direction` (EAST/WEST) and annotation `section_inner_direction` (NORTH/SOUTH/EAST/WEST). The confirmed LBB01 Building A DH1 cabinet-map top is West, so increasing station / Section 1→5 is East. Other halls remain unconfirmed. Layout configuration allows changing the longitudinal direction.

Inner is the cabinet/hot-aisle-facing side: NORTH passage inner is South, SOUTH passage inner is North, row A inner is increasing X and row B inner is decreasing X. CENTRAL has no inner/outer side and uses North/South labels; setting an inner side on CENTRAL is rejected. Section gaps have cardinal sides and leave inner unassigned unless explicitly configured. Passage section overrides must be North/South; cross-route overrides must be East/West.

**Reverse view** mirrors all sectional footprints and swaps cardinal labels/view direction while keeping the tray bed at the bottom. It does not change stored grid cells, rectangles, cable membership, graph coordinates or lengths. Grid column 1 and rectangle across offsets remain anchored to their canonical reference edge.

## Bundle junction connections and cabinet attachments

`bundle-connections` records reference `from_placement_uid`, `from_end` (START/END), `to_placement_uid`, `to_end`, optional `vertical_transition_uid`, notes and enabled state. The placements' span endpoints must meet at the same physical point. A connection continues the same referenced bundle/group; manual placements can be explicitly connected. Crossing tiers requires the matching enabled adjacent-tier opening. Duplicate reversed connections are rejected. These are saved design continuations; topology preview remains independent of individual bundle assignments. Resolved results provide endpoint coordinates and generated node IDs. Curve generation and bend-length corrections remain future work.

`cabinet-attachments` records reference a span annotation, existing `cabinet_uid`, integer `offset_in` from span START, optional tier, label, notes and enabled state. START means increasing X on a passage or NORTH→SOUTH on a cross route. Offsets must fit the span; a specified enabled tier must exist. Cabinet scope is the physical hall. Retired cabinet identities remain visible as unresolved and can be disabled, matching existing import-preservation behavior. Attachments do not insert nodes or split graph edges, and do not invent cabinet drop length.

The geometric Routing configuration has a **Connections / attachments** tab for both resources. Occupations, connections and attachments reference domain spans/placements rather than transient edge IDs, so graph regeneration can split edges without losing saved associations. LBB01 has no internal turning-point attachments; no changes are made to MSK01 routing data or its legacy ladder-rack models.

Downgrade preserves old single-slot records. Rectangle/multi-cell occupations must be explicitly converted or removed before rolling back to the older schema, which cannot represent them.

## Full DH1 inventory stress test (feature branch)

**Actual cable review** loads all five DH1 sections automatically when opening the LBB01 DH1 conceptual map. It can still be turned off explicitly. Refreshing the same layout retains loaded cables while showing loading/error status; changing layout never shows the previous inventory. Failed loads offer Retry. Global/section zoom is independent of inventory scope. The searchable rack-pair list renders 40 cards per page. Cable details use the existing inventory table and load actual records on demand. Fake cable samples, demo sectional placements and the pilot-scope/setup controls have been removed from this map.

The conceptual map selects physical pathways and junctions once, across their graph tiers. Colored tier strokes are display-only and do not add tier-specific hit targets. One segment opens its cable groups across all tiers; one junction includes routes passing its plan location on any tier. Cabinet attachments also have one target per cabinet. Tier availability, heights, visibility controls and distinct physical openings remain explicit. In the manual editor, a physical click groups coincident tier candidates and uses local A* to choose a valid tier with the fewest transitions, then planar length, edge count and stable IDs. Unreachable tiers are skipped; no opening is manufactured and the complete tier-specific chain is still validated before Save.

`GET /routing/layouts/{uid}/cable-review?scope=hall` aggregates live project/building cable rows in PostgreSQL by cabinet pair, actual cable type and construction phase. It returns all mapped inter-cabinet groups, separate same-cabinet/unmapped counts, policy and unrouted reasons, and the enabled planning graph. It avoids loading all individual Cable ORM objects. The `indexed-v1` response represents group routes by a starting point and ordered `edge_indices` into `planning_segments`; loads reference the same edge table and group indices. The client validates and hydrates shared references. HTTP compression reduces transfer size. Full-scope detail requests resolve live inventory membership from actual cabinet UIDs and cable type.

`POST /routing/layouts/{uid}/inventory-test-profile` is an explicit manager-only, idempotent configuration action, limited to LBB01 DH1:

| Pathway | T1 AFF | T2 AFF | T3 AFF |
| --- | --- | --- | --- |
| Cabinet row / CENTRAL | 98 in | 110 in | 122 in |
| NORTH / SOUTH | 98 in | 116 in | absent |
| Section gaps (test assumption) | 98 in | 116 in | absent |

Existing construction types and disabled pathways are retained. New bottom pathways use basket tray; new upper pathways use ladder rack as a test assumption. Gap upper-tier availability/height is a test assumption, not a field measurement. Manual assignments and sectional footprints are never overwritten.

Migration `074ca9e2b613` adds nullable `RoutingVerticalTransition.cross_route_uid`. A linked row-end opening connects the upper row tier to the adjacent lower passage tier. Its effective station follows the row. The user confirmed openings at every row's NORTH or SOUTH end: row T3 connects to outer passage T2; row T2 also joins passage T2. Graph generation creates an upper landing and one explicit VERTICAL edge, without a third longitudinal outer tier, a bottom-tier opening, or invented vertical cable length. Ordinary passage openings retain their behavior. Bundle endpoint connections and the opening editor support linked landings.

Default policies are read-only test suggestions:

| Inventory group | Default |
| --- | --- |
| Same-row RoCE | T1 |
| Same-row LC/Cat6/Y and confirmed same-row FE MPO | T2 |
| Cross-row FE | Row T3 → explicit opening → NORTH/SOUTH T2 → destination opening → row T3. Cross-hall travel uses a gap T2 route; no longitudinal CENTRAL travel. INNER occupation is intent only, without an invented footprint. |
| Cross-row RoCE network T0–T1 | T1; minimize the source T0-row exit distance before the remaining distance. |
| Cross-row RoCE T0–node MPO/MTP | T1 only. Prefer CENTRAL longitudinal travel when at most 10% longer than the shortest enabled bottom-tier route; otherwise keep the shortest route. |
| Cross-row RoCE network T1–T2 | Stable rack-pair distribution over T2/T3; all passages permitted where configured, with explicit tier openings. |
| Unmatched/mixed-phase groups | Unrouted with a reason; manual assignment remains available. |

Construction phase and authoritative imported cabinet categories (`T0-RO-*`, `T1-RO-*`, `T2-RO-*`, `*-FE-*`) identify network roles; arbitrary cabinet name strings are not parsed. Actual MTP types retain their labels and use the MPO visual family. Group UIDs match the pilot, preserving manual precedence. Manual preview/batch/reset accepts `scope: "hall"`; omitted scope retains pilot compatibility. Complete local validation and optimistic atomic updates apply to both scopes.

Selecting cabinets keeps the union of incoming/outgoing cable groups colored and greys unrelated groups, including other types on a shared segment. Shift/Multi adds cabinets; clearing selection restores colors. Rack-pair and individual-cable focus remain available. Cabinet graphics sit above padded route targets so a cabinet click does not select its attachment. Section zooms omit offscreen cabinets, graph elements and cable strokes. Tier offsets/patterns are visual only; opening labels compact at overview scale.

Local validation on 2026-10-18 loaded 699,243 live cables, 9,482 mapped inter-cabinet groups, 6,047 planning subsegments and 3 preserved manual assignments. The confirmed rules route 612,550 inter-cabinet cables; 57,307 stay within cabinets, 29,378 lack a supplied policy and 8 have unmapped endpoints. All 8,999 routed groups passed complete chain validation. One local HTTP run took 5.57 seconds and transferred 681,408 compressed bytes. Local parse/hydration took 80 ms; 30 long-route local A* samples had a 2 ms p95 / 5 ms maximum. These are development measurements. Cross-row node↔RoCE-T0 and other unmatched groups remain pending-policy cases.

NORTH/SOUTH widths are 34 inches. Cold-route placement against the cabinet face and the midpoint placement of derived gap routes remain schematic. AFF heights do not supply measured vertical cable travel, cabinet drops, bends or slack. Default routes do not generate sectional footprints.

## Original actual-cable pilot

The API retains the original pilot scope for compatibility and automated validation: real inventory cable IDs with both ends in cabinets 001–020 / 801–820. Same-cabinet cables remain local and are counted separately; endpoints outside this scope are excluded. The conceptual map now uses full-hall inventory exclusively.

`GET /routing/layouts/{uid}/cable-review` requires all 40 test cabinets to be mapped and returns actual inter-rack cable records, type/rack-pair groups, effective routes, used subsegments, a topology revision and all enabled tier-specific planning segments. Reads never write assignments. Each group identifies `route_source` (DEFAULT/MANUAL), manual version/revision/status, endpoint tiers and a validated ordered route with points, segment chain, planar length and vertical-transition count. An invalid saved manual route has no effective route and an explicit error; A* never silently replaces it. Selecting a used subsegment finds the rack pairs using that precise part; each pair card shows all its cable types so their complete routes can be compared. **View cables** opens the existing table for a rack pair and cable type, with real inventory status, group, ports and optics.

Default same-row routes follow their configured cold-side tier directly. Cross-row defaults and continuations use deterministic A*: minimize vertical-transition count, then integer-inch planar length, edge count and stable IDs. The Manhattan heuristic excludes unknown vertical distance. Planning reuses the existing derived tier graph and temporarily splits cross-route edges at equal-slot cabinet takeoffs. It never invents missing tiers, openings or hot-aisle routes. Tier changes require explicit enabled adjacent-tier openings and add zero planar length, with their count reported separately. Cabinet ordering follows authoritative source columns; each row field is divided into the configured cabinet count, with integer-inch centers.

Manual/default routing does not create CableBundle/EntityGroup memberships or sectional packing. Path lengths exclude cabinet drops, vertical travel, slack and bend corrections; they are planar pathway lengths, never measured cable lengths. Manual assignment applies to the selected rack-pair/type definition and its actual current inventory members, including future matching members, rather than copying inventory cable records.

## Batch manual route editing

Migration `f16b72c8d431` adds `routing_manual_cable_routes`, unique by layout/source cabinet/destination cabinet/cable type. It stores endpoint tiers, ordered directed domain intervals (passage/cross-route owner, tier, start/end integer inches), explicit vertical-opening references, revision, optimistic version token, operator, timestamps and notes. Generated nodes/edges are not persisted. Cabinet identities use the existing attachment convention so project-scoped cutsheet replacement can retain manual intent. Harmless graph subdivisions regenerate the saved chain; disabled/removed pathways or openings mark it invalid.

Manager write endpoints under `/routing/layouts/{uid}`:

- `POST /manual-routes/batch`: `{topology_revision, notes, groups: [{group_uid, expected_version, segment_ids, start_tier, end_tier}]}`. Every group must be in the current test-row inventory and every ordered chain must be complete, contiguous, loop-free, enabled, tier-valid and start/end at its own cabinet takeoffs. The server revalidates the whole batch before any mutation. Geometry/configuration writes share a layout lock; version and topology conflicts return 409. Successful responses contain `updated_group_uids` and the refreshed review.
- `POST /manual-routes/reset`: the same envelope, with empty `segment_ids`, explicitly removes selected manual assignments using their current tokens. Only this explicit operation restores default routing; reads and suggestions never overwrite manuals.
- `POST /manual-routes/test-tiers`: explicitly adds missing T1 basket-tray records for the test layout's passages/cross routes. It is idempotent, preserves existing records, creates no higher tiers/openings and is never called by reads. The original pilot profile uses bottom Tier 1 (98 inches AFF). This is test configuration, not confirmation of all physical tray types.
- `GET /manual-routes`: lists saved domain assignments for the layout, including identities no longer present in the active pilot inventory.
- `POST /manual-route-preview`: optional API for programmatic prefix validation/continuation. The browser editor does **not** call it while building routes.

Click a rack-pair card to focus its complete set of cable types; unrelated routes turn grey, including unrelated cable classes sharing the same pathway. A card expands all types for that pair even when the selected segment carries only some of them. Small per-type selection squares appear on the focused card. Selecting types reveals **Set route** for first-time manual assignments or **Change route** when any selected type already has a manual assignment. The card action edits its selected types; a selection bar supports one batch across multiple rack-pair cards. **View cables** keeps the existing cable detail table. **Show all routes** clears map focus without clearing type selections.

The route editor uses the downloaded enabled tier graph for local validation, collapsed next-path choices, and A* continuation from the current endpoint and tier. Teal paths are valid next choices, orange is the chosen prefix, and dashed cyan suggests the remainder. Each click updates suggestions without network requests. **Fill remainder with A*** appends the current suggestion; **Undo last choice**, **Start over** and endpoint-tier controls support corrections. Different rack pairs have independent drafts in one batch; a completed chain can be copied to selected cable types sharing a rack pair. **Save manual batch** is disabled until all selected chains are locally valid and complete, then sends one atomic batch request. Existing routes can be loaded explicitly; drafts do not alter saved assignments until Save.

**Shared required segments:** select cable-type checkboxes across rack-pair cards, or use **Select filtered groups on this page**, then **Route selected via shared segments**. The left overview's cable-type legends and route-status filters limit the selectable groups, including Shift-selected type unions. Search and pagination retain the current explicit selection. A batch supports up to 200 groups.

Click up to eight common pathway segments in their order along the intended route. Their numbered markers match the list in the editor. Click again to remove a segment, reorder the list, or restrict an entry to one of its selected physical tiers. Each group keeps its own source/destination takeoffs and endpoint tiers; **Use these endpoint tiers for all selected groups** explicitly applies the active group's tier choices to the batch. Local A* joins the common segments and each group's endpoints, allowing reverse traversal of the shared sequence where appropriate. It retains a bounded set of alternatives; an unsuccessful search requires adjusting the constraints, rather than silently dropping a required segment. Tier changes use existing enabled adjacent-tier openings. Physical openings are not separate click targets in this mode.

Batch planning runs in a local web worker with progress and cancellation when constraints change. A queued fallback yields between groups where workers are unavailable. Preview selection emphasizes one proposed route and shows the other proposals on the map. Invalid groups show their own errors and prevent the entire save. Only complete, locally validated chains are sent to the existing atomic, version-checked batch endpoint. Required segments are drafting constraints; saved assignments remain complete domain pathway intervals. Editing and cancelling a batch never replace existing manual assignments. **Individual chains** retains the original route-building workflow.

Clicking a non-connected enabled segment compares local A* approaches to both of its endpoints, using the same tier-change/planar-length/edge-count/stable-ID priority. It adds the best reachable bridge followed by the clicked segment, preserving the earlier draft. Approaches cannot cross the clicked segment, touch its exit first, revisit the chosen prefix or pass the final destination. An unreachable click leaves the draft unchanged with an explanation. The remainder suggestion refreshes from the new endpoint; **Undo last choice** removes the bridge and clicked segment together. These clicks make no API requests and do not change saved assignments.

## Confirmed elevation references

Migration `d84e30b6f219` adds nullable hall measurements `bottom_basket_elevation_in` and `north_south_top_elevation_in`, plus a tier's optional `elevation_reference`. The LBB01 Building A DH1 initializer now records the user-confirmed 98/116-inch references without creating pathway tiers. Other projects/buildings receive no measurement defaults.

New explicitly configured T1 basket trays use `BOTTOM_BASKET` when no manual elevation is supplied. `NORTH_SOUTH_TOP` must be explicitly selected for the actual physical top tier (T2 or T3) on NORTH or SOUTH; it is rejected on CENTRAL and cross routes. A higher enabled tier cannot sit above a tier designated as physical top. This avoids assigning the top measurement to an assumed tier number. Manual elevations remain available.

Resolved tier records expose `effective_elevation_in`; the graph's `elevation_in` uses that value. Known effective elevations must increase with tier number. Referenced measurements update consistently when the hall reference changes, without persisting duplicate height values. Heights and tier numbers do not create connectivity or add invented vertical cable length. Downgrading the reference revision materializes effective values into the older manual-height field.

### Physical pathway selection and complete-route focus

Selecting a physical segment or junction filters the cable list to the groups passing through it across configured tiers. The map keeps each matching group's complete end-to-end route and cabinet takeoffs in color; unrelated cable types are grey even on shared segments. A selected empty segment greys all cables. Clearing the pathway selection restores all colors. Rack-pair cards and individual cable selection can narrow this focus further. Tier visibility remains independent and no route assignment is changed by inspection.

### Pre-merge stability and performance audit (2026-10-18)

Read-only validation covered the complete live LBB01 inventory: 699,243 cables, 9,482 rack-pair/type groups, 6,047 planning segments and 4,083 used segments. All 8,999 routed groups passed ordered-chain, endpoint-tier, integer-length, explicit-opening and membership/count validation. Graph generation and review results were deterministic. All seven configured passage tiers remain continuous through all five sections. Domain configuration and all three manual assignments retained their original fingerprints. The 29,386 unrouted cables remain explicit: 29,378 need a routing policy and eight have unmapped endpoints; 57,307 same-cabinet cables stay local.

The four-reader test reproduced PostgreSQL shared-memory exhaustion with Docker's default 64-MiB `/dev/shm`. Inventory aggregation now disables parallel query workers **locally to its transaction**, avoiding parallel hash allocations without changing PostgreSQL's global configuration. An isolated PostgreSQL regression verifies aggregation and setting restoration. Repeating the four-reader test succeeded in both the development backend and the production image. The production startup smoke test also exposed and fixed a missing `func` import in the existing source-cable-group endpoint; its real 382 groups now load successfully.

| Check | Result |
| --- | --- |
| Routing backend tests | 63 passed |
| Source-group startup regression | 1 passed |
| PostgreSQL migration/persistence tests | 12 passed, including upgrade/downgrade and pool-setting isolation |
| Frontend routing tests | 66 passed |
| TypeScript and production build | Passed locally and in the frontend image |
| Production container API/proxy | Health, layout, graph and full review returned 200 |
| Production full review | 9.51 s, 653,413 compressed bytes |
| Four simultaneous production reviews | All 200; 15.14–16.73 s |
| Development sequential full reviews | 7.93–8.80 s |
| Development four-reader test | All 200; 18.49–26.74 s; health probe 9 ms |
| Client parse/hydration / local graph setup | 93 ms / 21 ms |
| Local A* continuation, 100 long routes | p95 4 ms; maximum 7 ms |
| Local distant-segment bridge, 100 long routes | p95 33 ms; maximum 38 ms |

Measurements are from this workstation, without a tablet hardware run. The full global SVG remains dense (about 57,000 elements including 1,600 cabinet graphics); Section 1 has about 12,700 elements. A three-sample server-render-only benchmark measured a global cable-layer median of 414 ms and a section median of 74 ms; these exclude browser layout/paint. Section views remain the practical inspection mode, and the global overview is retained. Initial inventory loading is the principal remaining performance cost; no automatic refresh or persistent graph cache was added.

Browser checks exercised global/section navigation, complete-route focus, cabinet/rack-pair filtering, real cable details, physical targets across tiers, local North-passage bridging, complete-batch Save gating, and cancellation without writing assignments. The production smoke containers use read-only database transactions and are separate from the live services.

The full pre-existing backend suite ran 158 tests with 151 passes and seven failures, all reproduced from an exported `main` checkout: four depend on the unavailable external `OVERHEAD.ods`, and three assert outdated ingestion/default-project expectations. These were kept outside the routing change. `npm audit` also reports seven existing build-tool advisories (five high, one moderate, one low); a separate dependency refresh remains due. The tested static frontend image contains built assets and nginx, rather than the Node build toolchain.

Repeat the read-only inventory audit from the repository root with `python -m tests.performance.check_routing_inventory --api-base http://127.0.0.1:8001`. It writes metrics plus indexed review and resolved-layout artifacts under `tmp/`. Then, from `frontend/web`, run `node --experimental-strip-types tests/routing-performance.mjs`. Neither command creates fixtures or changes assignments. Integration migrations run only in a generated isolated test schema.

For rollout, retain a database backup, merge the tested branch, build backend/frontend, apply `alembic upgrade head` using the new backend image, and recreate only backend/frontend. The database already reports routing revision `074ca9e2b613` on this workstation. Existing hall data requires no routing layout. An application rollback can retain the additive routing tables; do not downgrade away saved manual routes as an automatic rollback step.

### T0–node bottom-tier defaults and integrated viewport (2026-10-19)

The `ROCE_T0_NODE` policy covers cross-row RoCE MPO/MTP connections between authoritative `T0-RO-*` categories and the current `HD-GB3*` / `VR-NVL72*` node families. It compares the unrestricted shortest T1 route with the shortest route using CENTRAL for longitudinal travel. NORTH/SOUTH remain valid on the unrestricted candidate; unavailable CENTRAL falls back to that candidate. The CENTRAL candidate is accepted at exactly 110% of the shortest planar length or less, using integer arithmetic. It never changes tier, creates missing pathway records, changes another category's defaults, or replaces a saved manual assignment.

Full-data validation on 2026-10-19 routes all 28,800 affected cables across 194 rack-pair/type groups on T1. The hall now has 641,350 routed inter-rack cables, 57,307 cabinet-local cables and 586 unrouted cables (578 still need policy and eight have unmapped endpoints). All 9,193 routed groups pass chain validation, and the three saved manual assignments retain their original fingerprint. Backend regressions pass 68 tests; frontend regressions pass 76 tests, with TypeScript and production build validation.

The integrated conceptual SVG now fills the same map body as the cabinet view. Zoom/Fit controls float above it, with section/focus options in a compact disclosure. Tier toggles sit beside the hall title. Full-hall inventory counts, color legend, cached/loading status and default-policy notes appear in the left pathway summary when no specific pathway/cabinet attachment is selected. Section focus and Fit clear pathway selection to restore that summary. Left summary visibility is independent of the right cable inspector, so closing cable details does not remove the hall summary. The redundant geometric-map and cable-review buttons are removed from the integrated toolbar; the Routing tab retains the geometric page. SVG batching and section culling remain unchanged.

### Local bundle-overview summaries

The left overview presents routed/unrouted cable totals and default/manual rack-pair/type route counts as primary cards. Manual means explicitly saved, not a separate confirmation/approval status; invalid saved assignments are labeled. The larger color key has one row per display cable class with all-inventory counts, including cabinet-local and unmapped cables in their base type families. Known cross-section and RoCE trunk groups are subtracted from their base family and shown separately, so each cable is counted once. Description/policy notes and the pathway guide are collapsed by default. All totals use bundle metadata, without loading individual cable records.

The full-hall review is already metadata-only: rack-pair/type group IDs, counts, endpoint cabinets, tier paths and manual-assignment versions. Actual cables and their port details load through the existing detail API only when requested. The browser now stores an indexed summary in IndexedDB, explicitly removing all individual cable records and cable-member IDs. It retains at most two hall summaries for 24 hours and verifies the complete resolved layout/configuration signature before using one. Geometry, tiers, markings, occupation, cabinet ordering or layout changes invalidate that saved view. Storage denial, quota errors and corrupt entries fall back to the live request.

Opening the map can display the saved summary while a current review refreshes in the background. Its timestamp and pending verification are visible. Cached data permits inspection; route changes and resets require a successful current response. Fresh network results outrank late disk results, scope changes discard old loads, and successful manual saves/reset results replace the stored summary. No authoritative assignments are written from cached data. A cold first load still requires the backend calculation; this is not a server graph cache or a full offline layout store.

Below overview scale, cable strokes are grouped into native SVG paths by color, tier dash, width and focus state. Every segment remains an independent `M/L` subpath, preserving gaps and route topology. Muted paths draw underneath selected routes. Physical segment/junction and cabinet-attachment hit targets remain available; zooming into a section restores detailed strokes and tooltips. Cabinet graphics and backend integer-inch geometry retain their existing representation.

### Junction model and inspector (2026-10-23)

Migration `187a4f03c852` adds optional domain-anchored junction working areas and explicit bundle over/under relations. Existing `bundle-connections` accept `junction_area_uid`, `from_turn_start_in` and `to_turn_start_in`. The latter are a nullable pair of nonnegative integer-inch distances measured inward from the two port boundaries. Straight and tier-opening movements leave them unset. Inconsistent circular tangents are rejected; legacy connections with unknown physical geometry continue to resolve as unknown.

New manager-only configuration resources use the existing GET/POST/PATCH/DELETE patterns under `/routing/layouts/{uid}`:

- `junction-areas`: `passage_band_uid`, either `cross_route_uid` or `station_in`, `tier`, four cardinal `*_extension_in` values (default zero), nullable `usable_height_in`, `provenance`, `label`, `notes`, `enabled`. A single enabled area occupies each physical location/tier. Only existing tray arms can be extended. Row/gap anchors follow their derived station. Changing a boundary preserves saved tangent positions or rejects an edit that excludes them.
- `junction-crossings`: `above_connection_uid`, `below_connection_uid`, nullable `clearance_in`, `notes`, `enabled`. Both enabled movements must share one node/tier. Cycles and contradictions with saved endpoint heights/clearance are rejected. These records do not create vertical openings or an assumed crossover hump.

Read-only endpoints:

- `GET /junction-preview?node_id={stable-node-id}&actual_groups=false`: resolved area/ports, saved movements with LINE/ARC primitives and SVG paths, intersection statistics and crossing orders. A missing node returns 404.
- `GET /junction-preview?node_id=…&actual_groups=true`: real inventory groups and their existing default/manual routes, with **display-only schematic occupations**. The 2 × 1 inch rectangles, stacking and suggested turn starts are not saved. Actual cable members still load lazily through the existing group detail action. Manual assignments and their version tokens remain unchanged.
- `GET /junctions`: derived graph nodes with count/status/scope fields. `/graph` includes those fields as well.

`cable_intersection_point_count` counts distinct proper centerline crossing locations; `bundle_pair_crossing_count` counts pair/location events. A triple crossing is one point and three pairs. Shared endpoints, tangencies and coincident runs are excluded; overlaps are reported separately. Method `LINE_CIRCULAR_ARC_V1` solves lines/circular arcs analytically. Different routing tiers do not cross each other in this metric. Graph counts have scope `CONFIGURED_MOVEMENTS`; unconfigured nodes are unknown. Actual-group previews have scope `ACTUAL_GROUPS_SCHEMATIC` and estimated counts. Incomplete geometry returns null/`UNKNOWN` plus observed counts, not an optimistic zero. Filters and mirrored viewing never recompute a reduced node total.

The app renders the square tray and curved bundle envelopes in plan or underside view. Clicking any connected sectional bundle emphasizes it and filters the right cable panel while keeping the plan and all connected sections visible. The grid/physical section toggle and existing passage-tier section diagrams remain available. Working areas, turn starts and above/below relations can be managed without changing routes.

Read-only validation on an isolated full database clone covered 699,243 cables, 9,482 groups and nine junctions (up to 105 movements). All five manual records retained SHA256 `1fafd248ee725aef06835f3eacd19d8c5676fe4579ab72ea80ec45b61bb739c0`. A NORTH Row 2 preview has 37 movements, including three manual groups, with 10 estimated points / 22 pair crossings. CENTRAL Row 2 has 69 movements and 62 estimated points / 2,012 pair crossings. One cold HTTP preview took 5.86 s; another node using the bounded 30-second metadata cache took 0.40 s on this workstation. Physical packing, minimum manufacturer bend radii and unknown vertical travel remain unchecked. Junction curves do not change planar pathway length.

Repeat the isolated read-only audit with `python -m tests.performance.check_routing_junctions` after setting `DATABASE_URL` to a migrated test copy. It writes node previews and a manual-route fingerprint under `tmp/`; it does not create fixtures or save assignments.

Final checks: 79 routing/junction/manual/inventory/group backend tests and 91 frontend routing tests pass; TypeScript and the production build pass. Migration upgrade/downgrade/upgrade, backend startup and rollback-only junction-area CRUD pass against the isolated PostgreSQL copy. Browser checks verify the actual 801↔811 four-cable LC detail table, retained connection sections after mouse selection, plan/underside invariance and navigation from a physical opening to its junction. Upper-tier previews correctly report unknown geometry for explicit vertical-opening traversals. Production remains on `074ca9e2b613`, with the original manual-route fingerprint and Docker containers unchanged.

### Bundle-local atomic-unit ordering (2026-10-23)

Migration `2b6e9a1c4d70` adds `routing_bundle_contents`, keyed by existing bundle placement and section end. Each record stores a configurable **12-column × 8-layer ordinal grid** inside that placement's occupation box, plus actual-unit selectors and footprints. This is a second coordinate level: pathway placement locates the outer box; bundle-local positions locate units inside it. Internal layers are not routing tiers, feet/inches, cable diameters or a capacity calculation.

An atomic unit is either:

- `RACK_PAIR`: actual `source_cabinet_uid`, `destination_cabinet_uid` and one `cable_type`. Both A/Z directions are included, using existing cabinet identities. Membership follows the live matching inventory; no cable rows are copied.
- `CABLE_LIST`: a nonempty, duplicate-free `cable_uids` array. One ID is a single-cable unit; several IDs remain **one unit with one footprint**, even if they have different pairs/types. Input list order is retained as metadata. The stable unit identity depends on membership, independent of list ordering or view direction. Lists currently accept at most 10,000 IDs.

Each unit has 1-based `layer`, `position`, `slot_width` and `slot_height`. Footprints may span multiple cells; they must fit and cannot overlap. A cable cannot occur in two units in the same arrangement, including overlap between a rack-pair selector and an explicit list. Every member must be an active cable with active endpoints in the layout's hall/building. For an outer box referencing an existing GROUP/BUNDLE, contents must be subsets of that authoritative membership. Partial assignment is allowed and its unassigned count is explicit. A labeled MANUAL outer box gets its actual membership from its defined units; existing entity-group/bundle memberships are never rewritten.

Column 1 begins at the outer placement's section-reference side: INNER toward cabinets/hot aisle where defined, otherwise a cardinal reference. CENTRAL uses NORTH and has no INNER side. Layer 1 is the bottom of the **bundle box**. Responses include the reference frame, a 2D integer `cells` array (row zero = layer 1/bottom), stable unit IDs, labels, counts and membership status. Nonzero cells reference unit ordinals, not individual cables. Quantities never create extra stack layers automatically; four units can all be at layer 1 if their declared footprints fit. Physical packing remains unverified.

Endpoints under `/routing/layouts/{layout_uid}`:

- `GET /bundle-placements/{placement_uid}/contents?section_end=SPAN`: read the grid, units, coverage, errors and optimistic `version`. `section_end` also accepts `START` or `END`.
- `PUT` on the same URL: atomically replace that entire arrangement with `{expected_version, grid_columns, grid_rows, units, notes}`. Use the version from GET. All units are validated before any write, so swaps do not fail against intermediate positions. Stale parent/configuration/inventory versions return 409; invalid footprints, references or duplicate members return 422. Manager access is required.
- `DELETE` on the same URL with `expected_version` and optional `section_end`: remove that arrangement. Manager access is required. Deleting an endpoint override restores inheritance from SPAN.
- `GET /bundle-placements/{placement_uid}/contents/units/{unit_uid}/cables?section_end=SPAN`: lazily read only that unit's real cable records, using the existing cable-detail fields. Rack-pair units do not expand member IDs in the global/resolved-layout metadata.
- `GET /bundle-connections/{connection_uid}/unit-order`: return the effective FROM/TO endpoint arrangements and links matched by actual cable membership. Links include their cable counts; split/partial memberships remain explicit through unmatched counts. Status `ORDINAL_ONLY` means no physical internal cable curve or bend length has been generated.

SPAN is the default arrangement at both ends. A START or END record is a **complete endpoint override**, not a per-unit merge. Missing or unpositioned units are never silently packed into spare cells. Retired references retain their stored positions and return `STALE`; reads do not delete them. Parent membership references cannot change until their existing local arrangements are explicitly cleared.

Example PUT body (replace placeholder UIDs and use a current version):

```json
{
  "expected_version": "version-from-GET",
  "grid_columns": 12,
  "grid_rows": 8,
  "units": [
    {"kind": "RACK_PAIR", "source_cabinet_uid": "cabinet-a-uid", "destination_cabinet_uid": "cabinet-b-uid", "cable_type": "MPO12-SMF", "layer": 1, "position": 1, "slot_width": 3},
    {"kind": "CABLE_LIST", "cable_uids": ["actual-cable-uid-1", "actual-cable-uid-2"], "layer": 1, "position": 4, "slot_width": 2}
  ]
}
```

These APIs do not optimize or automatically repack the current schematic preview. Bundle-centerline intersection statistics retain their existing scope; sub-unit physical paths/crossing counts need a later resolver. Manual route assignments, enabled topology, tiers and planar pathway lengths are unchanged. The resolved layout includes only `bundle_contents` revision/grid metadata, excluding unit selectors and explicit cable IDs; detailed arrangements are loaded through the selected-placement endpoints.

Validation: 90 targeted backend tests passed, including 11 bundle-contents tests. PostgreSQL upgrade, downgrade and re-upgrade passed on an isolated full database copy. `python -m tests.performance.check_routing_bundle_contents` exercised four units containing 131 actual cables (two rack-pair/type units, a two-cable list and a single-cable list), all on layer 1, with endpoint overrides and membership-matched connections. It rejected duplicated membership and rolled back every temporary record; all five saved manual routes retained the same fingerprint. This audit refuses database names outside `junction_test_*`. Production Docker containers and the production schema were not changed.

### Section and junction ordering editor (2026-10-23)

**Nested rack-pair grids.** From the section order editor or a junction arm, choose **Open rack-pair grids**. Set the inner bundle preset (such as `2 × 2`, `2 × 4`, `4 × 2`, or automatic layers) and order by cable type or label. Set the outer rack pairs across, optional block-row limit, and ordering by rack labels, source/destination rack position, or rack-row separation. Both sort directions are reversible. Row separation is the difference between the two modeled row stations; it is not routed cable length. Click a pair in the map callout to set its own preset and inspect its constituent units.

Each outer row and column is sized to its tallest or widest block, respectively. The preview preserves existing unit footprints and reports the required grid size and unplaced units. A list can join a rack-pair block only when every cable in it has the same two actual cabinet endpoints; mixed-pair lists remain usable in the flat editor. Multiple same-type bundles use distinct, nonoverlapping explicit cable lists. The editor does not split or move cable membership automatically.

**Apply to section draft** stages the flattened cell positions for the existing crossing preview. **Save this end’s order** persists those positions and the optional version-1 `pair_grid` recipe in the same record. Recipes inherit with the section order and are not reapplied on inventory changes. A flat sort clears the recipe. The saved flat positions still drive the routing diagrams. Migration `6e429ad182cf` adds the nullable recipe field; old arrangements are unchanged. All grid sizes are ordinal and do not establish physical packing or clearance.

The Topology segment section groups units by inventory cable type. A type opens its rack-pair sub-boxes and effective rules in the map callout. The optional `pair_grid.cable_types` array stores `{cable_type, rules}` entries for individual types. Applying a type rule arranges that type in a contiguous free box while preserving the positions of the other types. Direct cell edits clear the affected type rules. Existing flat coordinates remain authoritative for junction previews.

One box is the default for a type. From its callout, a manager can select a rack pair and move it to Box 2. The move stages membership and preserves existing cell coordinates. The rules editor can then arrange either box in a free rectangle. The optional unit `section_box: 2` and rule entry `box: 2` persist the split with the section order.

### LBB01 Spine-to-Core drawing routes

DH1-3 has ten field-confirmed rack-to-rack tray links at Tier 1: 1181–1180, 390–371, 1201–1200, 410–391, 1221–1220, 430–411, 1241–1240, 450–431, 1261–1260, and 470–451. Each end has a jumper between enabled row Tiers 1–2 and 2–3. Longitudinal travel along the added tray stays on Tier 1. The graph uses the schematic distance between row pathway centerlines. Width is unmeasured.

The DH1 drawing transcription matches actual RoCE MPO12-SMF rack pairs. Upper SOUTH (A) and upper NORTH (C) routes use enabled row branches and existing Tier 2–3 row-end openings. Their DH3 Spine branches use row Tier 3 and their unlabeled Core branches use the upper passage's same-level row connection as a schematic takeoff. Lower-tray cross-hall paths and DH3–DH5 rows show an unresolved route until their intermediate geometry and tiers can be represented. Inventory outside the drawings continues to use the existing default policy.

`python -m scripts.apply_lbb01_spine_core_routes` previews validated routes on the configured database. Add `--apply` to save those paths with drawing provenance. The import never changes an existing manual assignment, creates an opening, or replaces an unresolved route with a shortest-path guess. Topology's North and South design profiles show the relative LC, S-C and Cat6 regions, with actual counts where a route traverses the selected span. The SVG dimensions are qualitative.

Select a pathway to open **Actual cable group section**. Choose a tier and **Default · both ends**, **Start end only**, or **End end only**. Start is the lower-X passage end or the northward cross-route end; End is the higher-X/southward end. These are domain ends, independent of the section viewing-direction switch. A complete START/END override stays independent from the other end. **Use inherited / generated order** removes an override and restores SPAN inheritance or the generated rack-position default.

Each junction shows an ascending/descending rack-position toggle for each applicable connected end. A source/destination basis selector is also available in its expanded editor. Defaults reuse the existing authoritative serpentine cabinet mapping, including missing rack slots; they sort by positions within each row, rather than numeric cabinet IDs or graph IDs. When one endpoint is constant, the varied rack endpoint supplies the useful default sort key. Initial units fill horizontally before continuing on the next layer. Rack-pair/type counts do not imply additional vertical stack layers.

Select a rectangle to open its enlarged detail above the section. Edit layer, position or multi-cell footprint, click a spare cell, or swap two positions. Explicit cable-ID lists remain one unit. The existing right-side cable cards and detail tables load exactly the selected list's members, while a whole rack-pair/type unit retains the existing group view. Section mode and viewing reversal affect rendering only.

Valid drafts update the junction plan and analytical intersection counts after a short debounce; **Save this end’s order** is the explicit write. Invalid footprints stay local with Save disabled. Crossing counts are estimated plan intersections of schematic line/circular-arc centerlines, including tangent S transitions for offset straight runs. They are not physical clash or minimum-bend certification. Missing, stale or partially assigned units remain unresolved, rather than being silently placed. Parent above/below rules continue to apply to their expanded unit movements. No route legs, tier openings, planar pathway lengths or manual assignments are changed.

Additional endpoints under `/routing/layouts/{layout_uid}`:

- `POST /section-order/preview`: `{span, section_end, contents?}` reads an actual-group section or validates a read-only draft. `span` uses existing segment-marking fields with an explicit tier. Optional `contents` is the versioned bundle-contents input documented above.
- `PUT /section-order`: the same payload with required `contents` explicitly saves the selected arrangement; manager access is required. Stale versions return 409. Endpoints and actual membership are validated before any write.
- `POST /junction-preview`: `{node_id, overrides: [{span, section_end, contents}]}` returns the junction with read-only draft overrides. GET continues to return saved/default arrangements.
- `POST /unit-cables`: accepts an atomic-unit selector/footprint and lazily resolves its actual cable details. It also supports an unsaved explicit list; reads never create inventory or membership records.

Migration `3a7c0d9e5f21` adds `is_section_container` to existing bundle placements. Whole-section ordering uses a logical container without an invented outer physical rectangle, plus the existing `routing_bundle_contents` records. Existing placements remain ordinary boxes. Containers are excluded from the outer occupancy diagrams. Saving reuses a compatible segment annotation where available; graph and inventory data are not persisted redundantly. Downgrade removes only these new containers/their contents before restoring the previous footprint constraint; ordinary placements and manual routes remain intact.

Validation: 97 backend tests, 96 frontend routing tests, TypeScript and the Vite production build passed. `python -m tests.performance.check_routing_section_order` tested the full 699,243-cable / 9,482-group copy. Editing 32 actual units at the SOUTH junction beside Rack 020 changed 66 intersection points to 50, with no unresolved movements; save/reload matched the draft and the opposite end stayed unchanged. The optimized draft requests took 0.23–0.25 seconds in repeated audits. Browser checks verified the flip, Save, and the same saved arrangement in the segment inspector. Temporary edits were restored; all five manual routes retained their original fingerprint. Physical packing and bend limits remain unverified, and production Docker was not updated.

With the full inventory, the browser global view dropped from 57,010 to 24,943 SVG elements; the cable layer dropped from 37,591 to approximately 5,409 elements, using 15 batched paths in the unfocused view. Saved summaries appeared in 0.88 s on reopening and 1.28 s after a page reload in browser automation (including control round trips). A repeat three-sample server-render-only benchmark measured 256 ms median for detailed global cable strokes and 36 ms for the compact summary, excluding browser paint. Summary encoding took 14 ms and persisted zero individual cables. The 74 frontend routing tests cover summary round trips, invalidation/expiry, missing storage, response races, disconnected subpaths and focused-route colors; TypeScript and the production build pass. Browser checks confirmed cached inspection is read-only until current data restores editing controls.
