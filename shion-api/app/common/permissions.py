"""角色权限；接口与会话响应使用同一映射。"""

CONSOLE = "console"
USERS_MANAGE = "users.manage"
PROFILE_VIEW = "profile.view"
SYSTEM_MANAGE = "system.manage"
ROLE_PERMISSIONS = {
    "admin": frozenset({CONSOLE, USERS_MANAGE, PROFILE_VIEW, SYSTEM_MANAGE}),
    "user": frozenset({PROFILE_VIEW}),
}


def permissions_for(role: str) -> list[str]:
    return sorted(ROLE_PERMISSIONS.get(role, frozenset()))
