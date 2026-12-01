from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class RackEndpointFilter(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["all", "hall", "racks"] = "all"
    hall_id: str = ""
    rack_uids: list[str] = Field(default_factory=list)
    device_types: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_scope(self):
        self.hall_id = self.hall_id.strip()
        self.rack_uids = list(dict.fromkeys(uid.strip().upper() for uid in self.rack_uids if uid.strip()))
        if self.kind == "hall" and not self.hall_id:
            raise ValueError("Choose a data hall.")
        if self.kind == "racks" and not self.rack_uids:
            raise ValueError("Choose at least one rack.")
        return self


class CableGroupFilter(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Literal[1] = 1
    from_endpoint: RackEndpointFilter = Field(default_factory=RackEndpointFilter)
    to_endpoint: RackEndpointFilter = Field(default_factory=RackEndpointFilter)
    cable_types: list[str] = Field(default_factory=list)
    direction: Literal["either", "a_to_z"] = "either"


class CableGroupDefinition(BaseModel):
    filter: CableGroupFilter
    auto_update: bool = False
    included_cable_uids: list[str] = Field(default_factory=list)
    excluded_cable_uids: list[str] = Field(default_factory=list)
