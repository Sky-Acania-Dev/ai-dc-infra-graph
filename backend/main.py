import asyncio
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import GZipMiddleware

from backend.api.auth import router as auth_router
from backend.api.cable_progress import router as cable_progress_router
from backend.api.change_orders import router as change_orders_router
from backend.api.database import router as database_router
from backend.api.entity_groups import router as entity_groups_router
from backend.api.label_extraction import router as label_extraction_router
from backend.api.projects import router as projects_router
from backend.api.tasks import router as tasks_router
from backend.api.workforce import router as workforce_router
from backend.api.topology import router as topology_router
from backend.api.validation import router as validation_router
from backend.api.routing import router as routing_router
from backend.services.entity_group_filters import automatic_group_refresh_loop
from backend.core.config import use_postgresql_topology_storage


@asynccontextmanager
async def lifespan(app):
    refresh_task = asyncio.create_task(automatic_group_refresh_loop()) if use_postgresql_topology_storage() else None
    try:
        yield
    finally:
        if refresh_task is not None:
            refresh_task.cancel()
            with suppress(asyncio.CancelledError):
                await refresh_task


app = FastAPI(title="AI DC Infra Graph", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=4096)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://100.121.214.15:5173",
    ],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(database_router)
app.include_router(entity_groups_router)
app.include_router(label_extraction_router)
app.include_router(projects_router)
app.include_router(auth_router)
app.include_router(change_orders_router)
app.include_router(topology_router)
app.include_router(cable_progress_router)
app.include_router(tasks_router)
app.include_router(workforce_router)
app.include_router(validation_router)
app.include_router(routing_router)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
