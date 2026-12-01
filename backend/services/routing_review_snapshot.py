"""Request-local routing inputs for the post-save response, never a cross-request cache."""
from dataclasses import dataclass, field
from sqlalchemy import select

from backend.persistence.postgresql.routing_models import RoutingManualCableRoute
from backend.services.routing_configuration import record


@dataclass
class RoutingReviewSnapshot:
    data: dict | None = None
    inventory: list = field(default_factory=list)
    routes: dict = field(default_factory=dict)

    def rebuild(self, session, layout_uid, scope, planner):
        """Refresh saved assignments over exactly the inventory/graph validated before writing."""
        manuals = [record(row) for row in session.scalars(select(RoutingManualCableRoute)
                   .where(RoutingManualCableRoute.routing_layout_uid == layout_uid))]
        if scope == 'hall':
            from backend.services.routing_inventory_review import build_inventory_review
            review = build_inventory_review(self.data, self.inventory, manuals, planner, route_cache=self.routes)
        else:
            from backend.services.routing_cable_review import build_cable_review
            review = build_cable_review(self.data, self.inventory, manuals, planner)
        from backend.services.routing_storage import attach_storage
        return attach_storage(session, layout_uid, review, planner)
