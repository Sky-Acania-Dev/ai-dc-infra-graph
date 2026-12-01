from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timezone
from decimal import Decimal

from backend.persistence.postgresql import models as db

MILESTONES = ("printed", "labeled", "layout", "routed", "patched", "dressed")
STEP_MILESTONES = {
    "printed": "printed", "labeled": "labeled", "layout": "layout", "pulled": "routed",
    "a_side_terminated": "patched", "z_side_terminated": "patched", "dressed": "dressed",
}
_LOAD_RECORD = object()


def milestone_values(progress, phase, status):
    progress, phase = progress or {}, phase or {}
    tasks = phase.get("task_values", {})
    prep = tasks.get("preparation", {}).get("value") if phase.get("name") == "preparation" else None
    endpoints = [tasks.get(side + "_side", {}).get("value") for side in ("a", "z")]
    patched = sum(value in ("terminated", "dressed") if value is not None
                  else progress.get(side + "_side_terminated") == "complete"
                  for side, value in zip(("a", "z"), endpoints)) * 50
    dressed = tasks.get("routing_dress", {}).get("value") if phase.get("name") == "dress_termination" else None
    return {
        "printed": 100 if progress.get("printed") == "complete" else 0,
        "layout": 100 if progress.get("layout") == "complete" else 0,
        "labeled": 100 if progress.get("labeled") == "complete" or prep == "labeled" else 0,
        "routed": 100 if progress.get("pulled") == "complete" or prep == "pulled" or status in
            ("Cable Is Ran: Complete", "Cable Is Ran: Not Terminated") else 0,
        "patched": 100 if phase.get("name") == "validation" else patched,
        "dressed": 100 if phase.get("name") == "validation" else float(dressed) if isinstance(dressed, (int, float))
            else 100 if progress.get("dressed") == "complete" else 0,
    }


def record_milestone(session, cable_uid, milestone, percent, *, previous_percent, user_uid, when=None, force=False, record=_LOAD_RECORD):
    if record is _LOAD_RECORD:
        record = session.get(db.CableMilestone, (cable_uid, milestone))
    percent = Decimal(str(percent))
    old_percent = record.percent if record else Decimal(str(previous_percent))
    if old_percent == percent and not force:
        return None
    when = when or datetime.now(timezone.utc)
    before = milestone_payload(record) if record else None
    previous_completion = record.completed_at if record else None
    if record is None:
        record = db.CableMilestone(cable_uid=cable_uid, milestone=milestone)
        session.add(record)
    record.percent = percent
    record.changed_at = when
    if percent == 100:
        record.completed_at = previous_completion if old_percent == 100 else when
    else:
        record.completed_at = None
    record.reported_by = user_uid
    return before, milestone_payload(record)


def milestone_payload(record):
    return {"percent": float(record.percent), "changed_at": record.changed_at.isoformat(),
            "completed_at": record.completed_at.isoformat() if record.completed_at else None,
            "reported_by": record.reported_by}


def apply_milestone(cable, milestone, percent, side=None):
    progress = dict(cable.progress or {})
    step = "pulled" if milestone == "routed" else milestone
    if milestone != "patched":
        progress[step] = "complete" if percent == 100 else "not_started"
    phase = deepcopy(cable.current_phase or {})
    if milestone in ("patched", "dressed"):
        if phase.get("name") != "dress_termination":
            old = milestone_values(cable.progress, phase, cable.import_status)
            phase = {"name": "dress_termination", "task_values": {
                "routing_dress": {"task_type": "percent", "value": old["dressed"]},
                "a_side": {"task_type": "enum", "value": "terminated" if old["patched"] == 100
                           or progress.get("a_side_terminated") == "complete" else "not_terminated"},
                "z_side": {"task_type": "enum", "value": "terminated" if old["patched"] == 100
                           or progress.get("z_side_terminated") == "complete" else "not_terminated"},
            }}
        tasks = phase.setdefault("task_values", {})
        if milestone == "dressed":
            tasks["routing_dress"] = {"task_type": "percent", "value": float(percent)}
        else:
            for end in ("a", "z"):
                value = "terminated" if percent == 100 or (percent == 50 and end == side) else "not_terminated"
                if value == "terminated" and tasks.get(end + "_side", {}).get("value") == "dressed":
                    value = "dressed"
                tasks[end + "_side"] = {"task_type": "enum", "value": value}
                progress[end + "_side_terminated"] = "complete" if value != "not_terminated" else "not_started"
        cable.current_phase = phase
    elif milestone in ("labeled", "routed") and percent == 100 and phase.get("name") in (None, "preparation"):
        values = ("ordered", "received", "labeled", "bundled", "pulled")
        target = "labeled" if milestone == "labeled" else "pulled"
        current = phase.get("task_values", {}).get("preparation", {}).get("value", "ordered")
        if current not in values or values.index(current) < values.index(target):
            cable.current_phase = {"name": "preparation", "task_values": {
                "preparation": {"task_type": "enum", "value": target}}}
    elif phase.get("name") == "preparation" and percent == 0:
        prep = phase.get("task_values", {}).get("preparation", {})
        if (milestone, prep.get("value")) in (("labeled", "labeled"), ("routed", "pulled")):
            prep["value"] = "received" if milestone == "labeled" else "bundled"
            cable.current_phase = phase
    cable.progress = progress


def track_cable_change(session, cable, before, after, *, user_uid, progress_keys=()):
    old_values = milestone_values(before.get("progress", cable.progress), before.get("current_phase", cable.current_phase),
                                  before.get("status", cable.import_status))
    new_values = milestone_values(cable.progress, cable.current_phase, cable.import_status)
    explicit = {STEP_MILESTONES[key] for key in progress_keys if key in STEP_MILESTONES}
    if "status" in after:
        explicit.add("routed")
    if "current_phase" in after:
        phase = cable.current_phase or {}
        if phase.get("name") in ("dress_termination", "validation"):
            explicit.update(("patched", "dressed"))
    changed = explicit | {key for key in MILESTONES if old_values[key] != new_values[key]}
    old_tasks = (before.get("current_phase", cable.current_phase) or {}).get("task_values", {})
    new_tasks = (cable.current_phase or {}).get("task_values", {})
    endpoint_changed = any(old_tasks.get(side + "_side", {}).get("value") != new_tasks.get(side + "_side", {}).get("value")
                           or before.get("progress", cable.progress).get(side + "_side_terminated") != cable.progress.get(side + "_side_terminated")
                           for side in ("a", "z"))
    for key in changed:
        result = record_milestone(session, cable.uid, key, new_values[key], previous_percent=old_values[key],
                                  user_uid=user_uid, force=key == "patched" and new_values[key] == 50 and endpoint_changed)
        if result:
            before.setdefault("milestones", {})[key], after.setdefault("milestones", {})[key] = result
