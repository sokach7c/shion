from unittest.mock import Mock

from sqlalchemy import select
from support import SQLiteCase

from app.common.errors import Forbidden, Invalid
from app.models import User
from app.schemas.config import AuthConfig
from app.schemas.users import UserCreate, UserUpdate
from app.services.identity import users
from app.services.identity.auth import AuthState, create_builtin_admin


async def create_user(db, data):
    return (await users.create_user(db, UserCreate(**data))).model_dump()


async def update_user(db, uid, changes):
    return (await users.update_user(db, uid, UserUpdate(**changes))).model_dump()


class UserLoginEnabledTests(SQLiteCase):
    async def test_role_transitions_and_explicit_values(self):
        data = {"username": "login_user", "password": "Password123!", "role": "user", "enabled": True}
        user = await create_user(self.db, data)
        uid = user["id"]
        self.assertFalse(user["login_enabled"])
        self.assertTrue((await update_user(self.db, uid, {"role": "admin"}))["login_enabled"])
        with self.assertRaises(Invalid):
            await update_user(self.db, uid, {"login_enabled": False})
        self.assertFalse((await update_user(self.db, uid, {"role": "user"}))["login_enabled"])
        self.assertTrue((await update_user(self.db, uid, {"login_enabled": True}))["login_enabled"])
        self.assertTrue((await update_user(self.db, uid, {"nickname": "kept"}))["login_enabled"])
        self.assertTrue((await update_user(self.db, uid, {"login_enabled": None}))["login_enabled"])
        await update_user(self.db, uid, {"role": "admin"})
        self.assertTrue((await update_user(self.db, uid, {"role": "user", "login_enabled": True}))["login_enabled"])
        with self.assertRaises(Invalid):
            await create_user(self.db, {**data, "username": "denied_admin", "role": "admin", "login_enabled": False})
        admin = await create_user(self.db, {**data, "username": "allowed_admin", "role": "admin"})
        self.assertTrue(admin["login_enabled"])
        explicit = await create_user(self.db, {**data, "username": "explicit_user", "login_enabled": True})
        self.assertTrue(explicit["login_enabled"])

    async def test_builtin_admin_always_allows_password_login(self):
        auth = AuthState(AuthConfig(secret_key="database-test-secret-" * 4), self.db, Mock(), Mock())
        await create_builtin_admin(auth, password="StrongPassword123!")
        async with self.db.session() as session:
            user = await session.scalar(select(User).where(User.builtin.is_(True)))
            assert user is not None
            uid = user.id
            self.assertTrue(user.login_enabled)
        for changes in ({"login_enabled": False}, {"enabled": False}, {"role": "user"}):
            with self.assertRaises(Forbidden):
                await update_user(self.db, uid, changes)
