AGENTS.md: Integración Shopify (ms-shopify-sync + gateway)
Contexto para cualquier IA o desarrollador. Lee esto antes de tocar código. Si algo contradice al código real, manda el código: avisa y corrige este documento.
1. Qué hace el sistema
Integra el ERP de TeamCellMania con una tienda Shopify (landing headless, checkout hospedado por Shopify):
1.  Publica productos del ERP en Shopify (crear, editar, retirar, sincronizar stock).
2.  Recibe y gestiona órdenes de Shopify: listado, detalle, confirmar pago manual y despachar.
Idioma del negocio y de los mensajes de error: español. Zona horaria operativa: America/Guayaquil.
2. Arquitectura
Pieza	Tecnología	Rol
Gateway	NestJS + Fastify, HTTP, JWT (@Auth(), @Groups(), @User(), @Public())	Expone la API al front. Valida DTOs y reenvía al microservicio. Sin lógica de negocio.
ms-shopify-sync	NestJS microservicio	Toda la lógica y el acceso a Shopify. Solo habla por mensajería.
RabbitMQ (RPC)	ClientProxy, patrón { cmd: '...' }	Gateway ↔ microservicio (solicitud/respuesta). En el gateway: ShopifySyncServiceClient.send(cmd, payload, timeoutMs).
Kafka	Eventos	Réplicas desde inventory (product.upserted, lot.upserted, company.*) y la solicitud automática product.publish.requested al hacer un ingreso de inventario.
Postgres + TypeORM		Réplicas, links, órdenes, eventos.
Shopify Admin GraphQL	ShopifyGraphqlService.request(companyId, env, query, vars)	Único cliente a Shopify. Versión de API y token vienen de la credencial.
Convenciones obligatorias
• Los handlers RPC lanzan new RpcException(new XxxException('mensaje')). Las excepciones HTTP normales deben envolverse (if (e instanceof HttpException) throw new RpcException(e)).
• Todos los controllers del microservicio usan @UseInterceptors(InternalAuthInterceptor) y @MessagePattern({ cmd: 'dominio.accion' }).
• La compañía sale siempre del token (user.companyId), nunca del body.
• Casi todo recibe environment: 'development' | 'production'. Cada empresa tiene una credencial por entorno.
• Dinero: string con 2 decimales. Fechas: ISO UTC.
• Un solo lector/escritor por recurso sensible: locks en memoria (withLock, busy, running). Solo valen con una instancia del microservicio.
• No exponer secretos. Las credenciales se cifran (AES-256-GCM) y solo getDecrypted las descifra.
3. Estructura del microservicio (src/)
aws-s3/                    URLs firmadas (getPresignedUrl)
companies/                 réplica de empresas/sucursales
kafka/                     consumer/producer/orquestador
products-replica/          réplica de productos (+ imágenes, specs, models)
lots-replica/              réplica de lotes
shopify-client/            ShopifyGraphqlService
shopify-credentials/       credenciales cifradas por empresa+entorno
shopify-products/          publicación (service, controller, link entity, InventoryStockService, ShopifyMetaService)
shopify-publish-requests/  worker/listener Kafka de publicación automática
shopify-orders/            órdenes, webhooks, sync, acciones (ver §6)
Gateway: src/shopify-sync/ con subcarpetas shopify-products, shopify-credentials, shopify-orders, shopify-webhooks, dto.
4. Credenciales (ShopifyCredential)
Única por (companyId, environment). Campos: shopDomain, apiVersion, adminAccessTokenEnc, webhookSecretEnc (es el Client Secret de la app, firma los webhooks), storefrontTokenEnc, isActive, manualGatewayNames (default ['Bank Deposit'], nombres de pasarelas que cuentan como pago manual).
• getDecrypted(companyId, env) y getDecryptedById(id) (para el receptor de webhooks). Lanzan excepciones HTTP.
• Endpoints: PUT/GET /shopify/credentials, PATCH /shopify/credentials/active.
Scopes del token Admin: write_products, read_locations, write_inventory, read_publications, write_publications, read_orders, write_orders, read_fulfillments, write_merchant_managed_fulfillment_orders. Al agregar scopes hay que reautorizar la app y actualizar el token en la credencial.
5. Módulo de productos
Modelo
• ProductReplica: réplica del ERP (sku, name, description, upc, productType, color, quality, models jsonb, specs jsonb, defaults jsonb con basePrice/hasTax, status). No tiene costo ni peso directo; el peso se busca en specs con código PESO o WEIGHT (WEIGHT_SPEC_CODES, ajustar al real) y unidad g/kg.
• ShopifyProductLink (único por empresa+entorno+producto): shopifyProductId, shopifyVariantId, inventoryItemId, locationId, publishStatus (PUBLISHED | DRAFT | UNPUBLISHED | INCOMPLETE), missing (description/images), handle, lastSyncedAt, lastPayload jsonb { form, images: [{ mediaId, erpImageId }] }.
• Un producto del ERP = un producto de Shopify con una sola variante (Default Title). Variantes/matriz no están implementadas (requerirían agrupar productos del ERP).
• Los productos creados a mano en Shopify no interesan; solo se gestiona lo publicado desde aquí (metafield erp.product_id, SKU = SKU del ERP, no editable).
Endpoints (gateway, prefijo /shopify/products)
Método y ruta	Función
GET /	Lista lo que existe en Shopify (PUBLISHED/DRAFT/UNPUBLISHED), filtros, imagen de Shopify (imageSource: SHOPIFY/ERP/null, miniaturas por nodes(ids:)) con respaldo a la del ERP firmada en S3
GET /search?environment&search&limit	Buscador de candidatos: activos y sin link o con link ≠ PUBLISHED. Sin texto: últimos 20 creados (máx. 50). Con texto: cada palabra (AND) en sku/nombre/tipo/color/calidad/modelos (OR), ILIKE, orden libre
POST /status	Estado de publicación de varios productos (NOT_PUBLISHED si no hay link; requestState de la última solicitud Kafka)
GET /:productId/publish-form?environment	Prefill: product, erp (stock, precio, imágenes con inGallery), gallery, published, form, options (locations, publications, collections, enums)
POST /:productId/publish	Multipart: campo payload (JSON validado con PublishShopifyProductDto, whitelist + forbidNonWhitelisted) + archivos. Crea o edita (idempotente)
POST /:productId/unpublish?environment	Pasa a DRAFT y retira de canales. No borra
Reglas de publicación (publishFromForm)
• Valida: precio, compareAtPrice > price, costo, ubicación/canales/colecciones existentes en Shopify (vía ShopifyMetaService, caché 5 min), stock entero entre 0 y el stock del ERP (editable solo hacia abajo), máx. 10 imágenes.
• Descripción HTML sanitizada con sanitize-html (lista blanca). Si queda vacía, no se envía (no borra la de Shopify).
• Handle: se envía solo si cambió; en productos existentes con redirectNewHandle.
• Imágenes: form.images es la galería final y ordenada (la primera es portada). Cada ref es erp {erpImageId}, shopify {mediaId} o upload {fileIndex}. images ausente = no tocar; [] en producto existente = borrar todas. Cada publicación manda la galería completa (files de productSet se trata como lista completa). Se guarda el mapeo en lastPayload.images.
• Un producto ya publicado no baja a INCOMPLETE mientras se edita. El link se guarda apenas existe el producto en Shopify; si falla algo después, el reintento actualiza en vez de duplicar.
• Ubicación y canales por defecto: constantes TEST_LOCATION_ID y TEST_PUBLICATION_IDS (TODO: moverlas a la credencial). Sin fallback a locations(first:1).
• Stock: InventoryStockService.getAvailable() hoy devuelve un valor fijo (TEMP_INVENTORY_STOCK, default 10) y registra un warn. Pendiente: conectarlo por RabbitMQ al handler de ms-inventory ({ companyId, productId } → { available }).
Blindaje de Kafka
publish() (usado por el worker de solicitudes automáticas) nunca edita: solo procede si no hay link o el link está INCOMPLETE; en otro caso lanza ConflictException. Pendiente: que el worker trate ese conflicto como no reintentable y que el listener lo filtre al encolar.
6. Módulo de órdenes (shopify-orders/)
Flujo de datos
Shopify ──webhook──► gateway (público, rawBody) ──RPC──► ms: verifica HMAC, deduplica, procesa ──► shopify_orders
Shopify ◄──GraphQL── conciliación diaria / botón "Actualizar ahora" ──► mismo upsert
Webhooks (vía principal)
• Se registran por API con POST /shopify/webhooks/register?environment (idempotente: crea/actualiza/deja igual). Temas: ORDERS_CREATE, ORDERS_PAID, ORDERS_UPDATED, ORDERS_CANCELLED. GET /shopify/webhooks/status devuelve ACTIVE | INCOMPLETE | INACTIVE.
• Receptor público: POST /shopify/webhooks/incoming/:credentialId (@Public(), sin JWT). Seguridad = HMAC SHA256 del cuerpo crudo con el Client Secret (rawBody: true en main.ts), más coincidencia de X-Shopify-Shop-Domain. La verificación ocurre en el microservicio (el secreto no sale de él).
• Deduplicación por X-Shopify-Event-Id en shopify_webhook_events (único). Guarda el payload, procesa aparte y marca PROCESSED/FAILED. Un duplicado solo se reprocesa si el anterior falló.
• URL de entrega: PUBLIC_WEBHOOK_BASE_URL + /shopify/webhooks/incoming/<credentialId>. En pruebas es la URL de ngrok apuntando al gateway, sin barra final. Si cambia, reiniciar el microservicio y pulsar Registrar otra vez.
• Requiere que la app tenga aprobado el acceso a datos protegidos de clientes; sin él el registro falla con “not approved to subscribe to webhook topics containing protected customer data”.
Upsert de órdenes (ShopifyOrdersService.upsertFromWebhook)
• Idempotente y tolerante al desorden: lock pg_advisory_xact_lock por orden y guard por shopifyUpdatedAt.
• Regla clave: un dato del cliente (email, nombre, teléfono, dirección) que llega vacío nunca pisa uno existente. Un evento más viejo tampoco toca el estado, pero completa datos de cliente faltantes. El estado, totales y líneas se actualizan siempre.
• Las líneas se reemplazan en cada upsert y se enlazan al ERP por SKU (productId null = producto no del ERP, hasUnlinkedLines).
• isManualPayment = alguna pasarela coincide con manualGatewayNames (hoy “Bank Deposit”).
• financialStatus en minúsculas tal cual Shopify.
Sincronización por GraphQL (respaldo)
• Conciliación diaria a las 7:00 America/Guayaquil (@Cron, @nestjs/schedule), más botón manual POST /shopify/orders/sync. Ya no hay polling periódico.
• Cursor por empresa+entorno en shopify_sync_state (ordersCursor, solape de 5 min, primera corrida 14 días, 20 páginas de 50). Con fallos no avanza el cursor.
• Intenta primero la consulta con datos del cliente; si Shopify la rechaza usa la básica y marca protectedFields: 'BLOCKED' (reintenta cada hora). Gracias a la regla de no-borrado, esto no destruye datos del webhook.
• refreshOne relee una orden (lo usan confirmar pago y despacho).
Acciones (ShopifyOrderActionsService)
Patrón: mutación en Shopify → guardar quién/cuándo → releer orden → devolver detalle. Lock busy contra doble clic.
• Confirmar pago (orderMarkAsPaid): solo si financialStatus = pending y no cancelada. Guarda paymentConfirmedAt/By.
• Despachar (fulfillmentCreate): solo si pagada, no cancelada y sin despachar o parcial. Despacha todo lo pendiente (sin parcial por línea). Guarda guía, transportista, URL, fulfilledAt/By.
• Si solo falla la relectura, no se reporta como fallo de la acción.
Endpoints (gateway, /shopify/orders)
Método y ruta	Función
GET /?environment&filter&search&limit&offset	Listado. filter: AWAITING_PAYMENT, PAID, TO_FULFILL, CANCELLED, REFUNDED. Devuelve counts que ignoran filtro y búsqueda
POST /sync	Conciliación manual
GET /sync-status	Última sincronización, cursor, protectedFields, running
GET /:id	Detalle (id = uuid interno, no el gid). Incluye actions.canConfirmPayment/canFulfill
POST /:id/confirm-payment	Confirma pago manual. Devuelve el detalle
POST /:id/fulfill	Body opcional { trackingNumber, trackingCompany, trackingUrl, notifyCustomer }. Devuelve el detalle
paymentState (prioridad): CANCELLED > REFUNDED > AWAITING_PAYMENT > PAID > OTHER. Registrar :id después de rutas fijas como sync-status.
7. Variables de entorno (ms-shopify-sync)
PUBLIC_WEBHOOK_BASE_URL, TEMP_INVENTORY_STOCK (temporal), clave de cifrado de credenciales, conexión a Postgres/RabbitMQ/Kafka, config de AWS S3.
8. Dependencias añadidas
sanitize-html (+ @types/sanitize-html), @nestjs/schedule (con ScheduleModule.forRoot() en app.module.ts).
9. Pendientes conocidos
1.  getAvailable real por RabbitMQ (hoy valor fijo).
2.  Probar en development el comportamiento de productSet con files: que reemplace la galería, que { id } conserve la imagen y que el orden se respete.
3.  Worker Kafka: ConflictException no reintentable.
4.  Mover TEST_LOCATION_ID/TEST_PUBLICATION_IDS a la credencial; definir el código real de la spec de peso.
5.  Rellenar órdenes que quedaron sin datos de cliente reprocesando el último evento de shopify_webhook_events.
6.  Reprocesado manual de eventos FAILED y limpieza de eventos viejos.
7.  Aviso de órdenes nuevas (correo, WhatsApp o front), y cancelación/alerta de pagos manuales vencidos (el stock queda bloqueado en Shopify).
8.  Decisiones de negocio abiertas: descuento de stock en el ERP al vender (al crear o al pagar), facturación automática de órdenes pagadas, y dónde se recibe el comprobante de depósito.
9.  Si se escala a varias instancias: los locks en memoria y el cron deben pasar a locks distribuidos.
10. Trampas frecuentes
• El HMAC falla si no se usa el cuerpo crudo o si el secreto guardado no es exactamente el Client Secret.
• ValidationPipe global usa forbidNonWhitelisted: el payload de publicación no admite campos extra, y handle: "" falla (omitirlo o null).
• El multipart de publicación exige que cada upload tenga su archivo y que no sobren archivos sin referenciar. El nombre del campo de archivos depende de parseAndProcessMultipart (confirmar).
• Las URLs firmadas de S3 vencen (30 min para listas, 60 min al enviar a Shopify). No persistirlas.
• ILIKE '%x%' no usa índices normales; si crece el catálogo, usar pg_trgm.
• Cada cambio de contrato debe actualizarse también en los tipos TypeScript del front.2312