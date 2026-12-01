# Cable progress

All endpoints use `/topology/cable-progress` and require an authenticated user.

The report (`GET ?project_uid=…`) and scoped dashboard (`POST /selection`) calculate the six milestones from active cable records. `PATCH /selection` applies a milestone value to each selected cable and requires an editor or manager. Milestone records preserve the change date, completion date, and reporter. Completing an already completed cable preserves its original date; historical completions with no recorded date remain undated.

## Editable report cells

`POST /cell` accepts `{scope, milestone}` and returns calculated totals, the current estimate, a project operation version, and an inventory token. A scope contains `project_uid`, `network`, `connection`, `location` (`all`, `inside`, or `cross`), `hall` (required for `inside`), and `cable_family`. Optional rack-pair fields are `switch_uid`, `peer_uid`, `cable_type`, `construction_phase`, and `fdp_face`. Pair fields must be supplied together; an FDP face is part of the pair's identity. Non-inside scopes normalize `hall` to an empty string.

`POST /cell/cables` accepts the same fields plus `search`, `incomplete_only`, `offset`, and `limit` (up to 100). It returns cable UIDs, physical endpoints, stored labels, and actual percentages for that milestone. Search treats wildcard characters literally. Pagination does not change the mutation scope.

`PATCH /cell` accepts:

```json
{
  "scope": {"project_uid": "LBB01", "network": "back_end", "connection": "t2-t1", "location": "inside", "hall": "DH1-1", "cable_family": "lc"},
  "milestone": "routed",
  "action": "estimate",
  "percent": 95,
  "exception_uids": [],
  "expected_version": 123,
  "expected_total": 1024,
  "scope_token": "32-character token from POST /cell",
  "request_uid": "49aa4ea2-77ae-44d4-bbdb-ef7d4c3aca4f"
}
```

- `estimate`: editors/managers can save 0–100% in `cable_progress_estimates`. This keeps the value tentative, including at 100%, and does not change individual cables. Reopening a tentative 100% cell offers both saving the estimate and marking all complete.
- `complete`: editors/managers explicitly complete the chosen milestone on every matching cable and remove that cell's estimate. This is the separate **Mark all complete** action.
- `resolve`: managers can supply unfinished `exception_uids`. Every other matching cable is completed for the chosen milestone. Exceptions retain existing partial progress; exceptions previously marked complete reopen at 0%. The estimate is removed and the report calculates progress from those records.
- `discard`: removes the estimate and returns to calculated progress without changing cables.

Estimates apply to an exact scope and milestone. Filtering to a different scope uses its own estimate, if present. Summary cards always use calculated cable records, so overlapping estimates are never added together. Earlier unreported milestones warn when a later milestone in the same table row has actual or tentative progress; future unreported milestones remain blank.

Saves check the current membership token, count, and cable/cell changes since `expected_version`. Conflicts return 409 without partial writes. Exceptions outside the scope return 422. A transaction locks the cell and, for resolutions, the cable records. Each changed cable and the cell action are audited. Reusing an identical `request_uid` and payload returns the previous receipt; changing that payload or actor returns 409. Use the same UID when retrying a lost response.

Successful cell saves return `cell_update` with the exact scoped milestone totals, recorded dates, and saved estimate (or null). The idempotency receipt stores the same confirmation for retries. This lets the browser update the saved cell immediately after the transaction commits, while recalculating project summaries in the background.

## Browser cache and loading feedback

The Progress tab stores reports and rack-pair summaries locally, keyed by user and project plus the relevant filters/page. It shows cached values immediately and refreshes from the database whenever the tab opens. Small cell spinners and a last-loaded timestamp distinguish cached values during refresh. Entries expire after seven days and the cache is capped at 24 entries. Storage failures fall back to memory without preventing saves.

Only acknowledged saves update the displayed cell. A late report cannot overwrite a newer report or a confirmed save; the confirmation remains until a report includes its operation version. Failed refreshes retain the last values with a retry message. Filters and cell controls remain usable while refreshing, and each editor validates a fresh scope before saving.

Pending saves show their action, scoped link count for cable updates, and elapsed time. Bulk operations advance the local operation cursor after acknowledgement and defer topology map refreshes until the user returns to the map.
