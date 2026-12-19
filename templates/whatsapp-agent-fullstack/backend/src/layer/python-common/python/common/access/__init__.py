"""Roles and permissions: who may see which page and do which action.

A role is a Cognito group (the user's membership travels in the token); what
the role may do lives in the access-control table, so it changes from the web
without a new sign-in:

    PK=ROLE#<role>  SK=META   {name, description, system, hidden}
                              (system=false: a role the project created from the web)
    PK=ROLE#<role>  SK=PERMS  {menu: [...], actions: [...]}

`developer` holds every permission in code, known or not: no table edit can
lock it out, and a brand-new page works for it with no registration.
A signed-in user with no role group has no access until an admin assigns one.

A page id is any string matching PAGE_ID_PATTERN (the `menu` id a frontend
section.tsx declares); MENUS only holds the labels of the known pages.

Without ACCESS_TABLE_NAME the defaults below apply: the same values the seed
writes on the first deploy. When the table cannot be read, a role keeps its
last good permissions, and a role never read grants nothing (fail closed:
an outage must not hand the admin defaults to a role an editor had narrowed).
"""
import os
import re
import time

DEVELOPER = "developer"
ADMIN = "admin"
SYSTEM_ROLES = (DEVELOPER, ADMIN)
# Only a developer sees, assigns or edits users of these roles.
HIDDEN_ROLES = (DEVELOPER,)

# A role the web creates is also a Cognito group named like its id, so the id
# has no underscore (`<pool-id>_<Provider>` groups are not roles, see roles_of).
ROLE_ID_PATTERN = re.compile(r"^[a-z][a-z0-9-]{1,29}$")
PAGE_ID_PATTERN = re.compile(r"^[a-z][a-z0-9_]{1,39}$")

ROLE_LABELS = {
    DEVELOPER: ("Developer", "Acceso técnico completo: configuración avanzada, roles y menú."),
    ADMIN: ("Administrador", "Gestiona usuarios, plantillas y roles."),
}

# Labels of the known pages. Any other page id that passes PAGE_ID_PATTERN is valid too.
MENUS = {
    "dashboard": "Dashboard",
    "whatsapp": "Bandeja WhatsApp",
    "templates": "Plantillas",
    "users": "Usuarios",
    "agent": "Agente IA",
    "voice": "Voz del agente",
    "agent_advanced": "Agente IA: técnico",
    "access": "Roles y permisos",
}

ACTIONS = {
    "whatsapp.reply": "Responder desde la bandeja",
    "whatsapp.agent_toggle": "Pausar o reanudar el agente en una conversación",
    "templates.send": "Enviar plantillas",
    "templates.manage": "Crear, editar y borrar plantillas",
    "users.manage": "Crear, editar, desactivar y resetear usuarios",
    "users.assign_roles": "Cambiar los roles de un usuario",
    "agent.edit": "Editar instrucciones y mensajes del agente",
    "agent.test": "Probar el borrador del agente",
    "agent.publish": "Publicar y volver a una versión anterior del agente",
    "agent.model": "Cambiar modelo, respaldos, temperatura y tokens",
    "agent.settings": "Cambiar la memoria y el límite de respuestas del agente",
    "agent.tools": "Activar herramientas y cambiar parámetros de negocio",
    "agent.guardrails": "Cambiar la protección del agente (guardrails) y publicar sus versiones",
    "knowledge.view": "Ver la base de conocimiento del agente",
    "knowledge.manage": "Subir, revisar, publicar y borrar conocimiento del agente",
    "access.manage": "Crear y editar roles y sus permisos",
}

DEFAULT_PERMISSIONS = {
    # The agent screen (prompt manager) is for developers only, for now.
    ADMIN: {
        "menu": ["dashboard", "whatsapp", "templates", "users", "voice", "access"],
        "actions": [
            "whatsapp.reply",
            "whatsapp.agent_toggle",
            "templates.send",
            "templates.manage",
            "users.manage",
            "users.assign_roles",
            "access.manage",
        ],
    },
}


def register_menu(menu_id: str, label: str, roles=(ADMIN,)) -> None:
    """Optional: gives a page of this project a label and default roles.

    A page works without it (see PAGE_ID_PATTERN); call it only to show a
    label in the Roles screen or to start the page for more roles than admin.
    """
    MENUS[menu_id] = label
    for role in roles:
        menu = DEFAULT_PERMISSIONS.setdefault(role, {"menu": [], "actions": []})["menu"]
        if menu_id not in menu:
            menu.append(menu_id)


CACHE_SECONDS = 60
RETRY_SECONDS = 10
_cache: dict[str, tuple[float, dict]] = {}
_custom_roles_cache: list[tuple[float, list[dict]]] = []
_layout_cache: list[tuple[float, dict | None]] = []
_table = None


def _access_table():
    global _table
    name = os.environ.get("ACCESS_TABLE_NAME", "")
    if not name:
        return None
    if _table is None:
        import boto3

        _table = boto3.resource("dynamodb").Table(name)
    return _table


def _clean(values, catalog) -> list[str]:
    return [value for value in (values or []) if value in catalog]


def _clean_pages(values) -> list[str]:
    return [value for value in (values or []) if isinstance(value, str) and PAGE_ID_PATTERN.match(value)]


def menu_rank(menu_id: str) -> tuple[int, int, str]:
    """Sort key: the known pages in catalog order, then the others by id."""
    known = list(MENUS)
    return (0, known.index(menu_id), "") if menu_id in known else (1, 0, menu_id)


def role_permissions(role: str) -> dict:
    """{menu, actions} of one role: the table's (cached 60 s) or the default."""
    if role == DEVELOPER:
        return {"menu": list(MENUS), "actions": list(ACTIONS)}
    cached = _cache.get(role)
    if cached and time.monotonic() - cached[0] < CACHE_SECONDS:
        return cached[1]
    default = DEFAULT_PERMISSIONS.get(role, {"menu": [], "actions": []})
    permissions = default
    cached_at = time.monotonic()
    table = _access_table()
    if table is not None:
        try:
            item = table.get_item(Key={"PK": f"ROLE#{role}", "SK": "PERMS"}).get("Item")
            if item:
                permissions = {"menu": list(item.get("menu") or []), "actions": list(item.get("actions") or [])}
        except Exception:  # noqa: BLE001 - an unreadable table keeps the last good value, or denies
            # Retry soon instead of waiting a whole CACHE_SECONDS.
            cached_at = time.monotonic() - (CACHE_SECONDS - RETRY_SECONDS)
            permissions = cached[1] if cached else {"menu": [], "actions": []}
    permissions = {"menu": _clean_pages(permissions["menu"]), "actions": _clean(permissions["actions"], ACTIONS)}
    _cache[role] = (cached_at, permissions)
    return permissions


def custom_roles() -> list[dict]:
    """The roles created from the web: [{id, name, description}], cached 60 s.

    Without the table, or when it cannot be read, there are none: only the
    system roles exist.
    """
    if _custom_roles_cache and time.monotonic() - _custom_roles_cache[0][0] < CACHE_SECONDS:
        return _custom_roles_cache[0][1]
    roles: list[dict] = []
    table = _access_table()
    if table is not None:
        try:
            kwargs = {"FilterExpression": "SK = :meta", "ExpressionAttributeValues": {":meta": "META"}}
            items = []
            while True:
                page = table.scan(**kwargs)
                items += page.get("Items", [])
                if not page.get("LastEvaluatedKey"):
                    break
                kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]
            for item in items:
                role = str(item.get("PK", "")).removeprefix("ROLE#")
                if role and role not in SYSTEM_ROLES and not item.get("system"):
                    roles.append(
                        {"id": role, "name": str(item.get("name") or role), "description": str(item.get("description") or "")}
                    )
            roles.sort(key=lambda role: role["name"].lower())
        except Exception:  # noqa: BLE001 - an unreadable table leaves only the system roles
            roles = []
    _custom_roles_cache[:] = [(time.monotonic(), roles)]
    return roles


def all_roles() -> list[str]:
    """Every role id: the system roles, then the ones created from the web."""
    return list(SYSTEM_ROLES) + [role["id"] for role in custom_roles()]


def role_label(role: str) -> tuple[str, str]:
    """(name, description) of a role."""
    if role in ROLE_LABELS:
        return ROLE_LABELS[role]
    for custom in custom_roles():
        if custom["id"] == role:
            return custom["name"], custom["description"]
    return role, ""


def roles_of(groups) -> list[str]:
    """The roles among the token's groups; none of them means no access.

    Cognito adds federated users to a `<pool-id>_<Provider>` group: it is not a role.
    """
    return [group for group in (groups or []) if group and "_" not in group]


def permissions_for(groups) -> dict:
    roles = roles_of(groups)
    menu, actions = [], []
    for role in roles:
        permissions = role_permissions(role)
        menu += [item for item in permissions["menu"] if item not in menu]
        actions += [item for item in permissions["actions"] if item not in actions]
    order_actions = list(ACTIONS)
    return {
        "roles": roles,
        "menu": sorted(menu, key=menu_rank),
        "actions": sorted(actions, key=lambda item: order_actions.index(item) if item in order_actions else len(order_actions)),
    }


def has(groups, permission: str) -> bool:
    """Whether any role of the user grants `permission` (a menu id or an action id); a developer holds any."""
    if DEVELOPER in roles_of(groups):
        return True
    permissions = permissions_for(groups)
    return permission in permissions["menu"] or permission in permissions["actions"]


def is_developer(groups) -> bool:
    return DEVELOPER in roles_of(groups)


def assignable_roles(groups) -> list[str]:
    """Roles this user may give or take away: every one for a developer, the visible ones otherwise."""
    if is_developer(groups):
        return all_roles()
    if has(groups, "users.assign_roles"):
        return [role for role in all_roles() if role not in HIDDEN_ROLES]
    return []


def caller_groups(event: dict) -> list[str]:
    """The groups the API Gateway Lambda authorizer passed on (comma-joined)."""
    authorizer = (event.get("requestContext") or {}).get("authorizer") or {}
    return [group for group in str(authorizer.get("groups") or "").split(",") if group]


def allowed(event: dict, permission: str) -> bool:
    return has(caller_groups(event), permission)


def menu_layout() -> dict | None:
    """The saved sidebar structure {nodes: [...], pageIcons: {...}}, cached 60 s; None when none is saved or the table is unreadable."""
    if _layout_cache and time.monotonic() - _layout_cache[0][0] < CACHE_SECONDS:
        return _layout_cache[0][1]
    layout = None
    table = _access_table()
    if table is not None:
        try:
            item = table.get_item(Key={"PK": "MENU", "SK": "LAYOUT"}).get("Item")
            if item and isinstance(item.get("nodes"), list):
                layout = {"nodes": item["nodes"]}
                if item.get("pageIcons"):
                    layout["pageIcons"] = item["pageIcons"]
        except Exception:  # noqa: BLE001 - an unreadable table means no saved layout
            layout = None
    _layout_cache[:] = [(time.monotonic(), layout)]
    return layout


def clear_cache() -> None:
    _cache.clear()
    _custom_roles_cache.clear()
    _layout_cache.clear()
