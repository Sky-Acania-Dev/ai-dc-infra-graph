from typing import Annotated, Literal

from pydantic import Field, model_validator
from backend.schemas.routing import Record, Tier

Identifier = Annotated[str, Field(min_length=1, max_length=300)]
Chain = Annotated[list[Identifier], Field(max_length=4000)]


class RouteManeuver(Record):
    after_edge_index: Annotated[int, Field(strict=True, ge=0, le=3999)]
    kind: Literal['U_TURN', 'SLACK_STORAGE']
    uid: Identifier | None = None
    position_in: Annotated[int, Field(strict=True, ge=0, le=2147483647)] | None = None
    extra_length_in: Annotated[int, Field(strict=True, ge=0, le=2147483647)] | None = None
    host_start_in: Annotated[int, Field(strict=True, ge=0)] | None = None
    host_end_in: Annotated[int, Field(strict=True, ge=0)] | None = None
    notes: Annotated[str, Field(max_length=2000)] = ''


class ManualPreviewInput(Record):
    scope: Literal['pilot', 'hall'] = 'pilot'
    group_uid: Identifier
    prefix_segment_ids: Chain = Field(default_factory=list)
    topology_revision: str | None = None
    start_tier: Tier = 1
    end_tier: Tier = 1
    maneuvers: Annotated[list[RouteManeuver], Field(max_length=32)] = Field(default_factory=list)


class ManualGroupUpdate(Record):
    group_uid: Identifier
    expected_version: str | None
    segment_ids: Chain
    start_tier: Tier = 1
    end_tier: Tier = 1
    maneuvers: Annotated[list[RouteManeuver], Field(max_length=32)] = Field(default_factory=list)


class ReviewResponseOptions(Record):
    response_mode: Literal['full', 'changes'] = 'full'
    expected_review_revision: Identifier | None = None


class ManualBatchInput(ReviewResponseOptions):
    scope: Literal['pilot', 'hall'] = 'pilot'
    topology_revision: Identifier
    groups: Annotated[list[ManualGroupUpdate], Field(min_length=1, max_length=200)]
    notes: Annotated[str, Field(max_length=2000)] = ''

    @model_validator(mode='after')
    def unique_groups(self):
        if len({g.group_uid for g in self.groups}) != len(self.groups):
            raise ValueError('Select each cable group once per batch.')
        return self
