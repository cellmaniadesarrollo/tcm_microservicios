# Runbook de Configuración y Operación: Shopify (ERP NestJS + Astro)

Guía paso a paso para replicar la configuración de **Shopify** desde desarrollo hasta producción, incluyendo obtención de credenciales, scopes, canal Headless, variables de entorno y solución de errores frecuentes.

---

## 1. Arquitectura General

La integración está compuesta por dos componentes principales:

### Backend (`ms-shopify-sync` en NestJS)

Se comunica con **Shopify Admin API (GraphQL)** para:

- Sincronizar productos.
- Sincronizar variantes.
- Consultar y actualizar stock.
- Gestionar inventario por ubicación.
- Consultar pedidos.
- Procesar eventos y webhooks.

### Frontend (Astro)

Se comunica con **Shopify Storefront API** mediante el canal **Headless** para:

- Consultar el catálogo de productos.
- Consultar variantes y disponibilidad de stock.
- Gestionar carritos de compra.
- Redirigir al cliente al checkout mediante `checkoutUrl`.

### Regla de seguridad clave

Nunca exponer los siguientes datos en Astro ni en el navegador:

- Token de administrador (`shpua_...` / `shpat_...`).
- `Client secret`.

El frontend únicamente debe utilizar el **Public access token** de Storefront API.

---

## 2. Backend: App en Shopify Dev Dashboard (Admin API)

### 2.1 Crear la aplicación

1. Ingresar al [Shopify Dev Dashboard](https://dev.shopify.com/dashboard).
2. Crear una aplicación con un nombre claro por entorno:
   - Desarrollo: `erp-connector-dev`.
   - Producción: `erp-connector-prod`.
3. Configurar la versión de API:

   `2026-10`

   Esta versión debe coincidir con la configurada en el ERP y en las peticiones GraphQL.

4. Configurar las URLs iniciales utilizando una URL `https://` válida.
5. Evitar utilizar `http://localhost` en campos que exijan HTTPS.
6. Para recibir webhooks durante el desarrollo local, utilizar un túnel HTTPS.

### 2.2 Configurar permisos (Scopes) por versión

**Importante:** Los scopes no se editan en la pantalla general de credenciales (`Credentials`). Se configuran dentro de `Versions`.

Pasos:

1. En el menú lateral de la aplicación en Dev Dashboard, ingresar a **Versions**.
2. Seleccionar **New version** o editar una versión en borrador.
3. En **Select scopes (Admin API)**, seleccionar los siguientes permisos:

| Categoría | Scope | Finalidad |
|---|---|---|
| Locations | `read_locations` | Consultar bodegas y ubicaciones mediante `getLocationId`. |
| Products | `read_products` | Consultar productos. |
| Products | `write_products` | Crear y modificar productos y variantes. |
| Inventory | `read_inventory` | Consultar inventario. |
| Inventory | `write_inventory` | Ajustar existencias por ubicación. |
| Orders | `read_orders` | Consultar pedidos. |
| Publications (opcional) | `read_publications` | Consultar canales de publicación. |
| Publications (opcional) | `write_publications` | Gestionar publicaciones en canales de venta. |

4. Guardar los cambios.
5. Crear y liberar la nueva versión.
6. Instalar o actualizar la aplicación en la tienda correspondiente:
   - Desarrollo: `teamcellmania-test`.
   - Producción: tienda real.

**Nota:** Los permisos deben corresponder a las operaciones que realmente ejecuta el ERP. Si se necesitan permisos adicionales, deben agregarse a la versión correspondiente.

### 2.3 Dónde obtener las credenciales de Admin API

En el **Shopify Dev Dashboard**:

1. Seleccionar la aplicación.
2. Ingresar a la tarjeta **Credentials**.

Allí se encuentran las siguientes credenciales:

| Credencial | Descripción |
|---|---|
| Client ID | Identificador de la aplicación. |
| Client secret | Secreto de la aplicación. |
| Admin API access token | Token utilizado para realizar peticiones a Admin API. |

#### Client ID

Es el identificador público de la aplicación. Se utiliza junto con el Client secret para solicitar tokens.

#### Client secret

Se utiliza para dos propósitos:

1. Solicitar tokens mediante el flujo `client_credentials`.
2. Configurarlo como secreto de webhook en el ERP cuando corresponda al mecanismo de registro de webhooks utilizado.

**Importante sobre los webhooks:**

Si un webhook se crea manualmente desde Shopify Admin → Settings → Notifications → Webhooks, se debe utilizar el secreto de firma correspondiente a ese mecanismo de configuración.

No se debe asumir que todos los webhooks utilizan automáticamente el mismo secreto.

#### Token de administrador (`shpua_...` / `shpat_...`)

Se obtiene mediante una petición HTTP POST a:

```text
https://{dominio}.myshopify.com/admin/oauth/access_token
```

Enviando los siguientes parámetros:

- `grant_type=client_credentials`
- `client_id`
- `client_secret`

El prefijo `shpua_` es válido para el header `X-Shopify-Access-Token`, al igual que el formato `shpat_` cuando corresponde al tipo de token emitido.

**Vigencia del token:**

Los tokens obtenidos mediante `client_credentials` tienen una vigencia de aproximadamente 24 horas.

La respuesta incluye:

```json
{
  "access_token": "shpua_xxxxxxxxx",
  "scope": "read_products,write_products",
  "expires_in": 86399
}
```

En desarrollo se puede renovar mediante un script `.bat`.

En producción se recomienda:

- Implementar renovación automática.
- Controlar el tiempo de expiración.
- Renovar el token antes de que expire.
- Contemplar la renovación y reintento controlado ante respuestas `401`.

### 2.4 Campos del formulario de integración en el ERP

Configurar los siguientes valores en el formulario de integración:

| Campo | Valor de desarrollo | Valor de producción |
|---|---|---|
| Dominio de la tienda | `teamcellmania-test.myshopify.com` | Dominio `.myshopify.com` real |
| Versión de API | `2026-10` | `2026-10` |
| Token de administrador | Token completo `shpua_...` / `shpat_...` | Token de producción |
| Secreto de webhook | Client secret correspondiente | Client secret correspondiente |
| Integración activa | Activado | Activado |

**Importante:** Nunca utilizar las credenciales de desarrollo en producción.

---

## 3. Frontend: Canal Headless y Storefront API (Astro)

### 3.1 Crear el canal Headless y obtener el token público

1. Ingresar al Admin de Shopify:

   ```text
   https://{tienda}.myshopify.com/admin
   ```

2. En el menú lateral izquierdo, ingresar a **Sales channels**.
3. Entrar en **Headless**.
4. Seleccionar el storefront correspondiente.

   Ejemplo:

   `Teamcellmania Test Headless`

5. Buscar la tarjeta **Manage API access**.
6. Hacer clic en **Manage** junto a Storefront API.
7. Seleccionar los siguientes permisos:

| Categoría | Scope | Finalidad |
|---|---|---|
| Products | `unauthenticated_read_product_listings` | Leer productos, variantes y colecciones. |
| Products | `unauthenticated_read_product_inventory` | Consultar disponibilidad de inventario. |
| Checkout | `unauthenticated_read_checkouts` | Consultar información de checkout cuando corresponda. |
| Checkout | `unauthenticated_write_checkouts` | Permitir operaciones de checkout según el flujo utilizado. |

8. Guardar los cambios.
9. Copiar el **Public access token**.

**Scopes que deben permanecer desactivados si no son necesarios:**

- Customers.
- Content.
- Bulk operations.
- Selling plans.
- Bundles.
- Shop Pay.
- Metaobjects.

Se pueden habilitar posteriormente si el proyecto requiere funcionalidades adicionales.

### 3.2 Asignar productos al canal Headless

Para que los productos sincronizados desde el ERP sean visibles en Astro, deben estar publicados en el canal Headless.

Pasos:

1. Ingresar al Admin de Shopify.
2. Ir a **Products**.
3. Seleccionar los productos que se desean publicar.
4. Abrir el menú de opciones `...`.
5. Seleccionar **Include in sales channels**.
6. Marcar el canal correspondiente:

   `Teamcellmania Test Headless`

7. Guardar los cambios.

**Importante:** Que un producto exista en Shopify no significa que automáticamente esté disponible en Storefront API. Debe estar publicado en el canal de ventas correspondiente.

Opcionalmente, se puede automatizar este proceso desde el ERP utilizando los permisos de Publications correspondientes.

### 3.3 Variables de entorno en Astro (`.env`)

Astro utiliza el prefijo `PUBLIC_` para permitir que las variables estén disponibles en el navegador.

Configurar:

```env
PUBLIC_SHOPIFY_STORE_DOMAIN=teamcellmania-test.myshopify.com
PUBLIC_SHOPIFY_STOREFRONT_API_VERSION=2026-10
PUBLIC_SHOPIFY_STOREFRONT_ACCESS_TOKEN=tu_public_access_token_aqui
```

**Importante:**

Estas variables contienen exclusivamente información destinada al acceso público de Storefront API.

Nunca colocar aquí:

- `SHOPIFY_CLIENT_SECRET`.
- `SHOPIFY_ADMIN_ACCESS_TOKEN`.
- Tokens `shpua_...`.
- Tokens `shpat_...`.

Las credenciales administrativas deben permanecer exclusivamente en el backend NestJS.

---

## 4. Pruebas de Pago en Desarrollo (Dev Store)

### 4.1 Contraseña de la tienda de desarrollo

En desarrollo, Shopify puede bloquear el checkout mostrando el siguiente mensaje:

```text
This store is password protected
```

Este comportamiento es normal en las tiendas de desarrollo protegidas por contraseña.

#### Cómo consultar o cambiar la contraseña

1. Ingresar al Admin de Shopify.
2. Ir a **Online Store**.
3. Seleccionar **Preferences**.
4. Buscar la sección **Password protection**.
5. Consultar o modificar la contraseña configurada.

#### En producción

Al utilizar un plan de pago y desactivar la protección por contraseña, los clientes podrán acceder directamente a la tienda y continuar con el proceso de compra.

### 4.2 Pasarela de pruebas (Test Payment Gateway)

Para simular pagos sin realizar cobros reales, se puede utilizar la pasarela de pruebas correspondiente.

Números de tarjeta de prueba:

| Número de tarjeta | Resultado |
|---|---|
| `1` | Transacción aprobada. |
| `2` | Transacción rechazada. |
| `3` | Fallo de pasarela. |

Datos adicionales:

- **Fecha de vencimiento:** Cualquier fecha futura.
- **CVV:** Cualquier número de 3 dígitos.

**Nota:** Estos valores corresponden al escenario de pruebas descrito para la pasarela configurada. No deben utilizarse como tarjetas reales ni en producción.

---

## 5. Solución de Problemas Frecuentes (Troubleshooting)

### 5.1 Errores de Shopify

| Error / Síntoma | Causa | Solución |
|---|---|---|
| `Access denied for locations field.` | El token actual no tiene el scope `read_locations`, o se agregó el permiso sin instalar la nueva versión y renovar el token. | 1. Ir a Dev Dashboard → Versions. 2. Crear una nueva versión con Locations activo. 3. Instalar o actualizar la aplicación en la tienda. 4. Generar un token nuevo. 5. Reiniciar `ms-shopify-sync`. |
| Productos sincronizados no aparecen en Astro. | Los productos existen en Shopify, pero no están asignados al canal de ventas Headless. | Ir a Admin → Products e incluir los productos en el canal `Teamcellmania Test Headless`. También se puede automatizar mediante el scope Publications. |
| `This store is password protected`. | La tienda de desarrollo está protegida con contraseña. | Introducir la contraseña ubicada en Online Store → Preferences → Password protection. En producción se debe desactivar la protección. |
| Error `401 Unauthorized`. | El token administrativo expiró, es incorrecto o no corresponde a la tienda. | Verificar las credenciales, generar un token nuevo y comprobar su vigencia. |

### 5.2 Errores de comunicación entre microservicios

#### Error

```text
There is no matching message handler defined in the remote service.
```

**Causas posibles:**

- Desajuste entre el patrón enviado por el emisor y el `@MessagePattern` que escucha `ms-shopify-sync`.
- Cola o tópico diferente en el broker.
- Controlador no registrado en el módulo.
- Microservicio no iniciado correctamente.

**Solución:**

1. Verificar que el emisor envíe exactamente el patrón esperado:

   ```typescript
   { cmd: 'shopifyProducts.publish' }
   ```

2. Verificar que el microservicio receptor tenga el mismo patrón:

   ```typescript
   @MessagePattern({ cmd: 'shopifyProducts.publish' })
   async publishProducts(data: any) {
     // Lógica de publicación
   }
   ```

3. Comprobar que ambos microservicios utilicen la misma configuración de transporte y cola.
4. Verificar que el controlador esté registrado en `controllers` dentro del módulo correspondiente.
5. Reconstruir y reiniciar el contenedor de `ms-shopify-sync`.

---

## 6. Checklist Rápido para Paso a Producción

Utilizar esta lista antes de habilitar la integración en la tienda real.

### 6.1 Backend: Admin API

- [ ] Crear la aplicación de producción en Shopify Dev Dashboard.
- [ ] Configurar la versión de API `2026-10`.
- [ ] Configurar los scopes necesarios en Versions.
- [ ] Incluir `read_locations`.
- [ ] Incluir permisos de Products.
- [ ] Incluir permisos de Inventory.
- [ ] Incluir permisos de Orders.
- [ ] Configurar Publications si se automatizará la publicación de productos.
- [ ] Crear y liberar la versión.
- [ ] Instalar o actualizar la aplicación en la tienda real.
- [ ] Guardar Client ID.
- [ ] Guardar Client secret.
- [ ] Configurar el secreto de webhook correspondiente.
- [ ] Configurar la renovación automática del token administrativo de 24 horas.
- [ ] Verificar la conexión desde `ms-shopify-sync`.

### 6.2 Frontend: Storefront API

- [ ] Crear o configurar el canal Headless de producción.
- [ ] Configurar los cuatro scopes de Storefront API.
- [ ] Guardar los cambios.
- [ ] Obtener el Public access token.
- [ ] Configurar el dominio real de Shopify.
- [ ] Actualizar `PUBLIC_SHOPIFY_STORE_DOMAIN`.
- [ ] Actualizar `PUBLIC_SHOPIFY_STOREFRONT_API_VERSION`.
- [ ] Actualizar `PUBLIC_SHOPIFY_STOREFRONT_ACCESS_TOKEN`.
- [ ] Verificar la consulta de productos desde Astro.
- [ ] Verificar la consulta de variantes y disponibilidad de inventario.
- [ ] Verificar la creación y actualización del carrito.
- [ ] Verificar la redirección mediante `checkoutUrl`.

### 6.3 Publicación y pagos

- [ ] Asignar los productos al canal Headless de producción.
- [ ] Verificar que los productos estén publicados.
- [ ] Verificar la configuración de inventario por ubicación.
- [ ] Desactivar Password protection.
- [ ] Configurar la pasarela de pagos real.
- [ ] Realizar una compra de prueba controlada.
- [ ] Verificar la recepción de webhooks.
- [ ] Verificar la sincronización de pedidos con el ERP.

---

## 7. Recomendaciones de Seguridad y Operación

### 7.1 Separación de credenciales

Mantener credenciales independientes para desarrollo y producción.

| Credencial | Backend NestJS | Frontend Astro |
|---|---|---|
| Client ID | Sí | No |
| Client secret | Sí | No |
| Admin API access token | Sí | No |
| Storefront Public access token | No es necesario | Sí |

### 7.2 Gestión de variables de entorno

En NestJS utilizar variables privadas:

```env
SHOPIFY_STORE_DOMAIN=teamcellmania-test.myshopify.com
SHOPIFY_API_VERSION=2026-10
SHOPIFY_CLIENT_ID=tu_client_id
SHOPIFY_CLIENT_SECRET=tu_client_secret
SHOPIFY_ADMIN_ACCESS_TOKEN=tu_admin_access_token
```

En Astro utilizar únicamente:

```env
PUBLIC_SHOPIFY_STORE_DOMAIN=teamcellmania-test.myshopify.com
PUBLIC_SHOPIFY_STOREFRONT_API_VERSION=2026-10
PUBLIC_SHOPIFY_STOREFRONT_ACCESS_TOKEN=tu_public_access_token
```

### 7.3 Renovación de tokens

Implementar un mecanismo automático para:

1. Obtener el token administrativo mediante `client_credentials`.
2. Registrar la fecha de expiración.
3. Renovarlo antes de su vencimiento.
4. Mantener el token actualizado en memoria o en un almacenamiento seguro.
5. Evitar que las peticiones simultáneas generen múltiples renovaciones innecesarias.
6. Reintentar de forma controlada las peticiones que fallen por expiración.

### 7.4 Separación de entornos

Mantener configuraciones independientes:

| Configuración | Desarrollo | Producción |
|---|---|---|
| Shopify Store | `teamcellmania-test` | Tienda real |
| Aplicación | `erp-connector-dev` | `erp-connector-prod` |
| Canal Headless | Test Headless | Production Headless |
| Credenciales | Desarrollo | Producción |
| Astro `.env` | Variables de desarrollo | Variables de producción |
| Pagos | Pasarela de pruebas | Pasarela real |

---

**Fin del documento.**