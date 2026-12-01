"""Local maneuver annotations; optional dimensions remain unknown when omitted."""
from typing import Annotated, Literal
from pydantic import Field, model_validator
from backend.schemas.routing import Record, Tier
from backend.schemas.routing_manual import Identifier, ReviewResponseOptions

Inches = Annotated[int, Field(strict=True, ge=0, le=2147483647)]


class StorageGroupInput(Record):
    group_uid: Identifier
    expected_version: Identifier | None
    expected_manual_version: Identifier | None


class StorageBatchInput(ReviewResponseOptions):
    scope: Literal['pilot', 'hall'] = 'hall'
    topology_revision: Identifier
    groups: Annotated[list[StorageGroupInput], Field(min_length=1, max_length=200)]
    remove: bool = False
    segment_id: Identifier | None = None
    tier: Tier | None = None
    kind: Literal['U_TURN', 'SLACK_STORAGE'] = 'SLACK_STORAGE'
    # Distance from the physical segment's low-coordinate end, in integer inches.
    position_in: Inches | None = None
    extra_length_in: Inches | None = None
    notes: Annotated[str, Field(max_length=2000)] = ''

    @model_validator(mode='after')
    def valid_selection(self):
        if len({g.group_uid for g in self.groups}) != len(self.groups):
            raise ValueError('Select each cable group once per batch.')
        if not self.remove and (self.segment_id is None or self.tier is None):
            raise ValueError('Choose a hosting segment and tier.')
        return self
