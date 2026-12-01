# Cable group filters

The Groups panel defaults silently to cable entities. A group can select From and To racks, cable types, and optional endpoint device types (the inventory's `device_model_name`). Endpoint scopes support all racks, explicit rack UIDs, or a data-hall ID. A hall shorthand such as `DH1` includes `DH1-1`, `DH1-2`, etc., but excludes `DH10`. Endpoint filters apply together to the same end of a cable. Either-direction matching is the default; directional matching binds From to A and To to Z.

Both endpoint editors provide **Add map selection**. Select racks on the map (use Multi for several racks), then add them to From or To. This appends distinct racks to an explicit rack list; a broad All racks or hall scope switches to the selected individual racks. Only racks available in the selected project are imported. Opening Add Group preserves the map selection. Imported racks remain a draft until the group filters are applied.

The existing `entity_groups` and `entity_group_members` tables remain authoritative; no migration is needed. Definitions and individual membership adjustments are stored under `metadata_json.cable_group_definition`:

```json
{
  "filter": {
    "version": 1,
    "from_endpoint": {"kind": "hall", "hall_id": "DH1", "rack_uids": [], "device_types": []},
    "to_endpoint": {"kind": "all", "hall_id": "", "rack_uids": [], "device_types": []},
    "cable_types": ["LC-TO-LC SMF"],
    "direction": "either"
  },
  "auto_update": false,
  "included_cable_uids": [],
  "excluded_cable_uids": []
}
```

| Operation | API |
| --- | --- |
| Load rack, cable-type, and device-type choices | `GET /entity-groups/cable-filter-options?project_uid=...` |
| Preview matching count and final membership count, without writes | `POST /entity-groups/preview-cable-filter` with `project_uid`, `cable_filter`, and optional `group_uid` |
| Create and populate a cable group | Existing `POST /entity-groups` accepts `cable_filter` and optional `auto_update` |
| Apply updated filters | Existing `PATCH /entity-groups/{uid}` accepts `cable_filter` and optional `auto_update` |
| Toggle automatic updates | `PATCH /entity-groups/{uid}` with only `auto_update` |
| Add individual cables | Existing `POST /entity-groups/{uid}/members` with `member_uids` |
| Remove individual cables | `DELETE /entity-groups/{uid}/members` with `member_uids`; full-list replacement remains supported |

Applying filters materializes the full matching set without a result cap. Individual additions and exclusions remain effective across Apply and automatic refreshes. Invalid, deleted, or foreign-project cables cannot enter through manual additions. Filters resolve only active cables with active endpoints, racks, and rooms in the selected project. Existing manual groups retain their membership when editing their name or description; applying their first filter explicitly replaces the base membership.

Automatic updating is off by default. Enabling it refreshes immediately. A backend lifespan worker refreshes automatic groups every 30 seconds, including when no browser is open. Group reads also refresh automatic membership, and the frontend polls while automatic groups exist. Disabling the toggle freezes membership until the next explicit Apply. Updates lock the group row and change only added/removed member rows, preserving the existing rows and their sequence. API tests use an isolated database; no live groups are altered for verification.

LBB01's Cable Progress work groups use the dashboard's network and endpoint-tier classification. They have stable `LBB01:CABLE-PROGRESS:` UIDs and store their membership in `entity_group_members`. Run `python scripts/sync_cable_progress_groups.py` to preview membership or add `--apply` to refresh it after topology changes. The catalog returns the generated groups' counts and associated cabinets. Consumers can page through their cables with `GET /entity-groups/{uid}/cables?limit=50&offset=0`.
