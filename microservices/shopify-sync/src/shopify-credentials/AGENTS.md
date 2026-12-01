# AGENTS.md — shopify-credentials

> Reglas de mantenimiento: ver **sección 0 del AGENTS.md raíz del MS**.

## 1. Contenido
`ShopifyCredential` (una fila por compañía y entorno), `ShopifyCredentialsService`,
`CredentialsCryptoService` (AES-256-GCM), controlador RPC.
`ShopifyCredentialsModule` **exporta** `ShopifyCredentialsService`.

## 2. Reglas
- Secretos (`adminAccessToken`, `webhookSecret`, `storefrontToken`) siempre
  cifrados en BD. Nunca se devuelven por RPC; solo flags `has*`.
- `getDecrypted()` es solo para uso interno entre módulos.
- Unicidad: `(companyId, environment)`. Entornos: `development | production`.
- Clave de cifrado en `SHOPIFY_CREDENTIALS_ENCRYPTION_KEY` (64 hex). Si se
  pierde o cambia, los secretos guardados no se pueden descifrar.

## 3. Relaciones
FK `companyId` → `CompanyReplica` (ON DELETE CASCADE).

## 4. Estado y pendientes
[ENTREGADO, SIN PROBAR]. Pendiente: módulo `shopify-client` (GraphQL) y
validación HMAC de webhooks usando `getDecrypted()`.