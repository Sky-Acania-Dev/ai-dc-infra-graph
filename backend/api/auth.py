from __future__ import annotations

from enum import StrEnum
import os
import secrets

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field


class UserRole(StrEnum):
    MANAGER = "manager"
    EDITOR = "editor"
    VIEWER = "viewer"


class AuthUser(BaseModel):
    uid: str
    display_name: str
    role: UserRole
    is_dev_default: bool = False


class UserAuthRecord(BaseModel):
    uid: str
    display_name: str
    role: UserRole


class UpdateUserRoleRequest(BaseModel):
    role: UserRole


class PendingChange(BaseModel):
    uid: str
    requested_by: str
    target: str
    action: str
    status: str = "pending"
    payload: dict[str, object] = Field(default_factory=dict)


router = APIRouter(prefix="/auth", tags=["auth"])

_USERS: dict[str, UserAuthRecord] = {
    "dev": UserAuthRecord(uid="dev", display_name="Developer", role=UserRole.MANAGER),
}
_PENDING_CHANGES: list[PendingChange] = []


@router.get("/me", response_model=AuthUser)
def current_user(
    x_user_uid: str | None = Header(default=None),
    x_user_role: str | None = Header(default=None),
    x_auth_token: str | None = Header(default=None),
) -> AuthUser:
    mode = os.environ.get('AUTH_MODE', 'development')
    if mode != 'development':
        # A trusted reverse proxy authenticates users, strips incoming identity headers,
        # and supplies this secret. Roles come from PostgreSQL, never the request.
        token = os.environ.get('AUTH_PROXY_SECRET', '')
        if mode != 'trusted_proxy' or not token or not x_auth_token or not secrets.compare_digest(token.encode(), x_auth_token.encode()) or not x_user_uid:
            raise HTTPException(401, 'Authenticated proxy identity is required.')
        from backend.persistence.postgresql.models import User
        from backend.persistence.postgresql.session import session_factory
        with session_factory()() as session:
            account = session.get(User, x_user_uid)
            if account is None or not account.active or account.deleted_at is not None:
                raise HTTPException(401, 'User account is not provisioned or is inactive.')
            return AuthUser(uid=account.uid, display_name=account.display_name, role=UserRole(account.role))
    if x_user_uid and x_user_uid in _USERS:
        user = _USERS[x_user_uid]
        return AuthUser(uid=user.uid, display_name=user.display_name, role=user.role)

    if x_user_role:
        try:
            role = UserRole(x_user_role)
        except ValueError as exc:
            raise HTTPException(401, 'Unknown user role.') from exc
        return AuthUser(
            uid=x_user_uid or "header-user",
            display_name=x_user_uid or "Header User",
            role=role,
        )

    return AuthUser(uid="dev", display_name="Developer", role=UserRole.MANAGER, is_dev_default=True)


@router.get("/users", response_model=list[UserAuthRecord])
def list_users(user: AuthUser = Depends(current_user)) -> list[UserAuthRecord]:
    require_manager(user)
    from backend.core.config import use_postgresql_topology_storage
    if use_postgresql_topology_storage():
        from sqlalchemy import select
        from backend.persistence.postgresql.models import User
        from backend.persistence.postgresql.session import session_factory
        with session_factory()() as session:
            return [UserAuthRecord(uid=r.uid, display_name=r.display_name, role=r.role)
                    for r in session.scalars(select(User).where(User.deleted_at.is_(None)).order_by(User.uid))]
    return sorted(_USERS.values(), key=lambda item: item.uid)


@router.patch("/users/{user_uid}", response_model=UserAuthRecord)
def update_user_role(
    user_uid: str,
    request: UpdateUserRoleRequest,
    user: AuthUser = Depends(current_user),
) -> UserAuthRecord:
    require_manager(user)
    from backend.core.config import use_postgresql_topology_storage
    if use_postgresql_topology_storage():
        from backend.persistence.postgresql.models import User
        from backend.persistence.postgresql.session import session_factory
        with session_factory()() as session, session.begin():
            account = session.get(User, user_uid)
            if account is None:
                account = User(uid=user_uid, display_name=user_uid, role=request.role.value)
                session.add(account)
            else:
                account.role = request.role.value
            if os.environ.get('AUTH_MODE', 'development') == 'development':
                _USERS[user_uid] = UserAuthRecord(uid=user_uid, display_name=account.display_name, role=request.role)
            return UserAuthRecord(uid=account.uid, display_name=account.display_name, role=account.role)
    existing = _USERS.get(user_uid)
    if existing is None:
        existing = UserAuthRecord(uid=user_uid, display_name=user_uid, role=request.role)
    else:
        existing.role = request.role
    _USERS[user_uid] = existing
    return existing


@router.get("/pending-changes", response_model=list[PendingChange])
def list_pending_changes(user: AuthUser = Depends(current_user)) -> list[PendingChange]:
    require_manager(user)
    return _PENDING_CHANGES


def require_editor(user: AuthUser) -> None:
    if user.role not in {UserRole.MANAGER, UserRole.EDITOR}:
        raise HTTPException(status_code=403, detail="Editor or manager role is required.")


def require_manager(user: AuthUser) -> None:
    if user.role != UserRole.MANAGER:
        raise HTTPException(status_code=403, detail="Manager role is required.")
