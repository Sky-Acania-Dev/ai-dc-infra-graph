"""Logical coordinates inside a bundle box; these cells are not inches or tiers."""
from typing import Annotated, Literal
from pydantic import Field, model_validator
from backend.schemas.routing import Record

SectionEnd = Literal['SPAN', 'START', 'END']
Cell = Annotated[int, Field(strict=True, ge=1, le=64)]
CabinetUid = Annotated[str, Field(min_length=1, max_length=512)]


class PairGridShape(Record):
    columns: Cell = 2
    layers: Cell | None = None


class PairGridOverride(PairGridShape):
    cabinet_uids: tuple[CabinetUid, CabinetUid]


class PairGridRules(Record):
    inner: PairGridShape = Field(default_factory=PairGridShape)
    bundle_order: Literal['TYPE', 'LABEL'] = 'TYPE'
    reverse_bundles: bool = False
    pairs_across: Cell = 3
    max_block_rows: Cell | None = None
    pair_order: Literal['RACK_PAIR', 'SOURCE', 'DESTINATION', 'ROW_DISTANCE'] = 'RACK_PAIR'
    reverse_pairs: bool = False
    overrides: Annotated[list[PairGridOverride], Field(max_length=4096)] = Field(default_factory=list)

    @model_validator(mode='after')
    def unique_pairs(self):
        seen = set()
        for override in self.overrides:
            a, b = sorted(override.cabinet_uids)
            if a == b or (a, b) in seen:
                raise ValueError('Each rack-pair override needs two distinct cabinets and may appear only once.')
            seen.add((a, b))
            override.cabinet_uids = (a, b)
        return self


class CableTypeGridRule(Record):
    cable_type: Annotated[str, Field(min_length=1, max_length=200)]
    box: Literal[1, 2] = 1
    rules: PairGridRules


class PairGridRecipe(PairGridRules):
    version: Literal[1] = 1
    cable_types: Annotated[list[CableTypeGridRule], Field(max_length=4096)] | None = None

    @model_validator(mode='after')
    def unique_types(self):
        if self.cable_types is not None:
            types = {(entry.cable_type, entry.box) for entry in self.cable_types}
            if len(types) != len(self.cable_types):
                raise ValueError('Each cable type box may have only one arrangement rule.')
        return self


class ContentUnitInput(Record):
    kind: Literal['RACK_PAIR', 'CABLE_LIST']
    cable_uids: Annotated[list[Annotated[str, Field(min_length=1)]], Field(min_length=1, max_length=10000)] | None = None
    source_cabinet_uid: Annotated[str, Field(min_length=1)] | None = None
    destination_cabinet_uid: Annotated[str, Field(min_length=1)] | None = None
    cable_type: Annotated[str, Field(min_length=1, max_length=200)] | None = None
    layer: Cell
    position: Cell
    slot_width: Cell = 1
    slot_height: Cell = 1
    label: Annotated[str, Field(max_length=200)] | None = None
    section_box: Literal[2] | None = None

    @model_validator(mode='after')
    def selector(self):
        pair = (self.source_cabinet_uid, self.destination_cabinet_uid, self.cable_type)
        if self.kind == 'CABLE_LIST':
            if not self.cable_uids or any(v is not None for v in pair):
                raise ValueError('An explicit-list unit needs only a nonempty list of actual cable UIDs.')
            if len(set(self.cable_uids)) != len(self.cable_uids):
                raise ValueError('An explicit cable list must not repeat a cable UID.')
        elif self.cable_uids is not None or not all(pair) or pair[0] == pair[1]:
            raise ValueError('A rack-pair unit needs two different cabinet UIDs and one cable type.')
        return self


class BundleContentsInput(Record):
    expected_version: Annotated[str, Field(min_length=1)]
    grid_columns: Cell = 12
    grid_rows: Cell = 8
    units: Annotated[list[ContentUnitInput], Field(max_length=4096)] = Field(default_factory=list)
    notes: str | None = None
    pair_grid: PairGridRecipe | None = None

    @model_validator(mode='after')
    def cells(self):
        occupied = set()
        for unit in self.units:
            if unit.position + unit.slot_width - 1 > self.grid_columns or unit.layer + unit.slot_height - 1 > self.grid_rows:
                raise ValueError('A unit footprint is outside its bundle-local grid.')
            for y in range(unit.layer, unit.layer + unit.slot_height):
                for x in range(unit.position, unit.position + unit.slot_width):
                    if (x, y) in occupied:
                        raise ValueError('Bundle-local unit footprints overlap.')
                    occupied.add((x, y))
        return self
