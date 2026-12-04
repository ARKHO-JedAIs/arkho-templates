# Roles y permisos

Quién puede ver cada página de la web y hacer cada acción, y cómo se cambia sin redesplegar.

## Roles

| Rol | Qué ve y hace | Quién lo asigna |
|---|---|---|
| **developer** (oculto) | Todo, incluida **Configuración → Agente IA**. Tiene todos los permisos en el código, conocidos o no, así que nadie lo puede dejar sin acceso y una página nueva ya le funciona sin registrar nada. | Otro developer, o el despliegue con `DEVELOPER_EMAILS` |
| **admin** | Chat, Dashboard, Voz, Usuarios y Roles y permisos. Es el único rol con el que arranca el proyecto. | Un admin o un developer |
| **Los que crees** | Lo que marques en **Configuración → Roles y permisos**: cada uno es un grupo de Cognito con su propia lista de páginas y acciones. Nacen como una **copia de otro rol** (los permisos del rol elegido) y los ajustas después. | Un admin o un developer |

Los permisos de **admin** también se cambian desde esa pantalla; **developer** no, porque tiene todos en el código.

Reglas que la API aplica siempre, aunque el front ya las cumpla:

- Un admin **no ve a los developers** en Usuarios, no puede asignar ese rol y no puede editarlos, desactivarlos ni borrarlos.
- Nadie puede cambiar sus propios roles ni desactivar o borrar su propia cuenta.
- Al **cambiar los roles** de alguien, se cierran sus sesiones (`AdminUserGlobalSignOut`). En el siguiente inicio de sesión su token trae los roles nuevos.
- Un usuario **sin rol**, como alguien que entra por primera vez con Microsoft o Google, **no tiene acceso a nada** (ni páginas ni acciones) hasta que un admin le asigne un rol desde Usuarios. Crear un usuario sin roles es válido y queda en ese estado.

## La pantalla Roles y permisos

**Configuración → Roles y permisos** (permiso `access.manage`) tiene dos pestañas.

**Permisos:** una tabla con una fila por página y por acción, y una columna por rol. Marcas qué ve y qué hace cada rol, guardas, y se aplica en menos de un minuto sin desplegar.

- **Nuevo rol**: nombre, descripción y el rol del que parte. Se crea un grupo de Cognito con un identificador derivado del nombre (minúsculas y guiones, de 2 a 30 caracteres) con una copia de las páginas y acciones del rol elegido (el front las envía en `POST /admin/access/roles`). Después lo asignas desde Usuarios.
- **Eliminar**: solo los roles creados aquí, y solo si nadie los tiene asignados.
- La API (`/admin/access`) aplica siempre estas reglas, aunque la pantalla ya las cumpla:
  - nadie da un permiso que no tiene;
  - nadie quita `access` o `access.manage` a un rol del que forma parte;
  - **developer** se muestra a los developers y no se edita.

**Estructura del menú:** cómo se arma la barra lateral para todos.

- Creas **menús principales** (grupos con nombre e ícono) y arrastras las páginas adentro de un grupo o al mismo nivel que los grupos.
- La estructura guardada **manda sobre la del código**. **Restablecer** la borra y vuelve la que declara cada `section.tsx`.
- Las páginas nuevas que aparecen en el código quedan **al final del primer nivel** hasta que las ubiques.
- Cada usuario solo ve, dentro de esa estructura, las páginas que su rol tiene; un grupo sin páginas visibles no se muestra.

## Cómo se detectan las páginas

Las páginas **no se registran a mano**. El front las detecta de los `section.tsx`: cada sección declara `menu` (el identificador), `label`, `icon` y `path`. El `group` opcional solo define el menú por defecto cuando no hay estructura guardada.

Un identificador de página es cualquier texto que cumpla `^[a-z][a-z0-9_]{1,39}$`. El `MENUS` del backend es solo el catálogo de etiquetas de las páginas conocidas.

Una página nueva **arranca solo para admin y developer**. Al abrir **Roles y permisos**, el front llama a `POST /admin/access/pages` con los identificadores que detectó: la API anota en un registro (`PAGES` / `REGISTRY`) los que no conocía y los suma al menú del rol admin. Es idempotente: llamarla otra vez no agrega nada, y no vuelve a poner una página que un admin ya quitó. Desde ahí se reparte a los demás roles en la tabla.

## Dónde vive cada cosa

| Pieza | Dónde |
|---|---|
| Qué rol tiene cada usuario | **Grupo de Cognito** (`developer`, `admin` o uno creado en la pantalla), que viaja en el token. Sin grupo de rol, sin acceso. |
| Qué puede hacer cada rol | Tabla DynamoDB **`<prefix>-access-control`**: `ROLE#<rol>` / `PERMS` → `{menu: [...], actions: [...]}`. Los roles creados en la pantalla suman `ROLE#<rol>` / `META` con su nombre. Las APIs la leen con 60 s de caché. |
| Páginas ya registradas | Misma tabla: `PAGES` / `REGISTRY` → `{ids: [...]}` |
| Estructura del menú | Misma tabla: `MENU` / `LAYOUT` → `{nodes: [...], pageIcons?: {id: icono}}`, con elementos `{"type":"page","id"}` o `{"type":"group","id","name","icon","children":[ids]}`; `pageIcons` guarda el ícono elegido para cada página (si falta, la página usa el de su `section.tsx`) |
| Permisos por defecto | `backend/src/layer/python-common/python/common/access/__init__.py` (`DEFAULT_PERMISSIONS`). La semilla los escribe en la tabla al desplegar, solo donde faltan o donde nadie los editó. |
| Lo que ve el front | `GET /me/permissions` devuelve `{roles, menu, actions, layout}` (`layout` es `null` si no hay estructura guardada) |
| El chat en vivo (AppSync) | Un **authorizer Lambda** revisa que el rol del usuario tenga el permiso `chat` y le entrega su `sub` a AppSync; un resolver de la suscripción solo deja escuchar el canal `chat-<sub>` del propio usuario. Así cualquier rol con acceso al chat recibe las respuestas del agente en vivo, y solo las suyas. |

## Permisos

**Páginas (`menu`) conocidas:** `dashboard`, `chat`, `users`, `agent`, `voice` (solo si se despliega con voz), `agent_advanced` y `access`. Cualquier otro identificador válido que declare un `section.tsx` también es una página.

**Acciones (`actions`):**

| Acción | Qué permite |
|---|---|
| `users.manage` | Crear, editar, desactivar y resetear usuarios |
| `users.assign_roles` | Cambiar los roles de un usuario |
| `agent.edit` | Editar el borrador del agente |
| `agent.test` | Probar el borrador |
| `agent.publish` | Publicar, activar versiones y encender o apagar el agente |
| `agent.model` | Cambiar el modelo y sus parámetros |
| `agent.settings` | Cambiar la memoria y el límite de respuestas del agente |
| `agent.tools` | Activar herramientas y cambiar parámetros de negocio |
| `access.manage` | Crear roles y editar sus permisos (pantalla Roles y permisos) |

## El chat

El chat es una conversación directa entre el usuario con sesión y el agente de IA: no hay otra persona que tome la conversación ni un modo Persona.

- Todas las rutas `/chat/*` piden la página `chat` (si el rol no la tiene, `403`). El usuario sale siempre del token (`sub`): ningún campo del cuerpo ni de la consulta nombra a un usuario, y cada uno solo lee, escribe y borra sus propios chats.
- El canal en vivo es uno por usuario (`chat-<sub>`) y el backend es el único que publica en él.
- La pantalla **Voz** (`/admin/voice`, permiso `voice`), el **Dashboard → Uso y costos** (`/chat/usage`, permiso `dashboard`) y la pantalla **Agente IA** siguen sus propios permisos.
- Detalle de la API y de los eventos: [CHAT_API.md](CHAT_API.md).

## Tareas comunes

- **Hacerte developer:** pon tu correo en `DEVELOPER_EMAILS` de `backend/.env`, separado por comas si son varios. Despliega y, si tu usuario ya existe en Cognito, la semilla te agrega al grupo. Si entras por primera vez con Microsoft o Google (la cuenta se crea después del despliegue), un trigger **Pre Token Generation** (`pre-token`) te agrega al grupo `developer` en ese mismo inicio de sesión y el token ya trae el rol. Ese trigger existe solo para dejar developers al arrancar: no asigna ningún rol por defecto y cualquier otro usuario pasa sin cambios. Solo se despliega si `DEVELOPER_EMAILS` no está vacío.
- **Agregar una página propia del proyecto:**
  1. En el front, declara `menu: "reportes"` (con `label`, `icon` y `path`) en su `section.tsx`: la ruta y el menú siguen los permisos de ese identificador.
  2. En su Lambda, revisa el permiso con `access.allowed(event, "reportes")`.
  3. No hace falta registrarla en el backend. Al abrir Roles y permisos se sincroniza y empieza para admin y developer; el developer ya entra sin más. Opcional: `register_menu("reportes", "Reportes")` en `common/access/__init__.py` para darle una etiqueta en la pantalla o más roles por defecto (sin `roles`, solo admin).
- **Cambiar qué ve un rol sin desplegar:** hazlo en Configuración → Roles y permisos. (También vale editar el ítem `ROLE#<rol>` / `PERMS` de la tabla `access-control`.) Se aplica en menos de un minuto y la semilla ya no lo vuelve a tocar.
- **Darle acceso a alguien que acaba de entrar con Microsoft o Google:** asígnale un rol desde Usuarios. Hasta entonces no ve nada.
- **Revisar en una Lambda nueva:** `from common import access` y `access.allowed(event, "<página o acción>")`. Dale la tabla con `accessFactory.grantRead(fn)` en el CDK. Un developer pasa siempre.

## Archivos

| Archivo | Qué hace |
|---|---|
| `backend/lib/stack/access/index.ts` | Tabla, grupos admin y developer, semilla, `/me/permissions`, rutas de `/admin/access` y authorizer de AppSync |
| `backend/src/layer/python-common/python/common/access/__init__.py` | Catálogo, permisos por defecto, `has` / `allowed` / `assignable_roles` y `menu_layout` |
| `backend/src/lambda/access/seed/` | Semilla: permisos por defecto y `DEVELOPER_EMAILS` |
| `backend/src/lambda/access/pre-token/` | Trigger de Cognito (Pre Token Generation): agrega a `developer` a quien esté en `DEVELOPER_EMAILS` en su primer inicio de sesión; no toca a nadie más |
| `backend/src/lambda/access/me-permissions/` | `GET /me/permissions` (con la estructura del menú) |
| `backend/src/lambda/access/appsync-authorizer/` | Autoriza la suscripción en vivo según el permiso `chat` y le pasa el `sub` al resolver que limita el canal |
| `backend/src/lambda/access/roles-admin/` | API de la pantalla: `GET /admin/access` (incluye `layout`), crear, editar y eliminar roles, `POST /admin/access/pages` (sincroniza las páginas del front), `PUT` y `DELETE /admin/access/menu` (guarda o restablece la estructura del menú) |
| `backend/src/lambda/users/admin-users/` | API de Usuarios con las reglas de roles y `GET /admin/roles` (incluye los roles creados) |
| `frontend/src/lib/access/permissions.ts` | Carga `/me/permissions` y decide qué página se muestra (`useCan`, `isSectionAllowed`) |
| `frontend/src/router/guards.ts` · `src/app/sections.ts` | `requireSection` y el `menu` de cada página (`requiresAdmin` y `requiresDeveloper` quedan de respaldo) |
| `frontend/src/features/access/` | La pantalla Roles y permisos |
| `frontend/src/features/admin/` | Pantalla Usuarios: los roles que se ofrecen vienen de `GET /admin/roles` |
