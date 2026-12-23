// device-intakes/services/device-intakes.service.ts
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { createHash, randomUUID } from 'crypto';
import { DataSource, In } from 'typeorm';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AuditAction } from '../../audit-log/enums/audit-action.enum';
import { AwsS3Service } from '../../aws-s3/aws-s3.service';
import { MainBranchService } from '../../companies/main-branch.service';
import { OrderReplica } from '../../orders-relay/entities/order-replica.entity';
import { OutboxService } from '../../outbox/services/outbox.service';
import { ProductName } from '../../product-catalogs/entities/product-name.entity';
import { DEVICE_INTAKE_EVENTS, DEVICE_INTAKE_TOPICS } from '../constants/device-intake.topics';
import { CreateDeviceIntakeDto, IntakePurchaseData } from '../dto/create-device-intake.dto';
import { DeviceIntakeItem } from '../entities/device-intake-item.entity';
import { DeviceIntake } from '../entities/device-intake.entity';
import { IntakeComponent } from '../entities/intake-component.entity';
import { ComponentCondition, ImeiStatus, IntakeMode } from '../enums/device-intake.enums';
import { DeviceIntakeStockService } from './device-intake-stock.service';
import { IntakeProductResolver } from './intake-product-resolver.service';
import { IntakeSupplierService } from './intake-supplier.service';
import { normalizeSpecs } from '../../products/helpers/product-spec.helpers';
import { TrackingMode } from '../../products/enums/product.enums'; // CAMBIO
import { Receipt } from '../../receipts/entities/receipt.entity';

const bad = (m: string) => new RpcException(new BadRequestException(m));
const conflict = (m: string) => new RpcException(new ConflictException(m));

/** Lote creado por el ingreso para una pieza; el frontend lo usa para asignarla a una orden. */
export interface CreatedIntakeItem {
    productNameId: string;
    productId: string;
    sku: string;
    lotId: string;
    lotCode: number;
}

@Injectable()
export class DeviceIntakesService {
    constructor(
        private readonly dataSource: DataSource,
        private readonly stock: DeviceIntakeStockService,
        private readonly resolver: IntakeProductResolver,
        private readonly intakeSuppliers: IntakeSupplierService,
        private readonly outbox: OutboxService,
        private readonly audit: AuditLogService,
        private readonly mainBranch: MainBranchService,
        private readonly s3: AwsS3Service,
    ) { }

    async create(
        dto: CreateDeviceIntakeDto,
        purchase: IntakePurchaseData,
        companyId: string,
        userId: string,
    ) {
        const { clientRequestId, ...content } = dto;
        const hash = createHash('sha256').update(JSON.stringify(content)).digest('hex');

        // Todos los IMEI del equipo (1 o 2), normalizados y sin repetidos
        const imeis = [
            ...new Set(
                (purchase.imeis?.length ? purchase.imeis : [purchase.imei])
                    .map((s) => String(s ?? '').trim().toUpperCase())
                    .filter(Boolean),
            ),
        ].slice(0, 2);
        if (!imeis.length) throw bad('El equipo no tiene IMEI');

        // Reintento idempotente
        const prev = await this.dataSource.manager.findOne(DeviceIntake, {
            where: { companyId, clientRequestId },
        });
        if (prev) {
            if (prev.requestHash !== hash) throw conflict('Ese clientRequestId ya se usó con datos distintos');
            const prevItems = await this.dataSource.manager.find(DeviceIntakeItem, {
                where: { intakeId: prev.id },
            });
            return {
                ok: true,
                intakeId: prev.id,
                replayed: true,
                items: prevItems
                    .filter((i) => i.lotId)
                    .map((i) => ({
                        productNameId: i.productNameId,
                        productId: i.productId,
                        sku: i.sku,
                        lotId: i.lotId,
                        lotCode: i.lotCode,
                    })) as CreatedIntakeItem[],
            };
        }

        // ── Catálogo ──
        const catalog = await this.dataSource.manager.find(IntakeComponent, {
            where: { companyId, isActive: true },
        });
        const byName = new Map(catalog.map((c) => [c.productNameId, c]));

        const parts = dto.components.map((c) => {
            const cat = byName.get(c.productNameId);
            if (!cat) throw bad('Hay un componente que no está habilitado para el ingreso');
            return { c, cat };
        });
        const good = parts.filter((p) => p.c.condition === ComponentCondition.GOOD);

        // Fotos obligatorias y pertenencia a la empresa
        const photoPrefix = `device-intakes/${companyId}/`;
        for (const { c, cat } of parts) {
            if (cat.requiresPhoto && !c.photoKey) throw bad('Una de las partes requiere foto');
            if (c.photoKey && !c.photoKey.startsWith(photoPrefix)) throw bad('Foto inválida');
        }

        // El tope de 100 solo aplica a los componentes que miden en porcentaje.
        // Los que miden en GB (memoria: 64, 128, 256...) no tienen ese tope.
        for (const { c, cat } of parts) {
            if (c.percentage != null && cat.measureUnit !== 'GB' && c.percentage > 100) {
                throw bad('El porcentaje no puede ser mayor a 100');
            }
        }

        // Entran a stock solo en modo PARTES: buenos, con valor y que registran stock
        const stockable = dto.mode === IntakeMode.FULL
            ? []
            : good.filter((p) => p.cat.hasValue && p.cat.registersStock);

        // ── Reglas de negocio ──
        if (dto.mode === IntakeMode.FULL) {
            if (dto.imeiStatus === ImeiStatus.LOST) {
                throw bad('Un equipo con IMEI LOST solo puede ingresar por partes');
            }
            if (dto.totalValue == null || dto.totalValue <= 0 || !dto.deviceProductNameId || !dto.deviceProductTypeId) {
                throw bad('Indica el producto y el valor del equipo');
            }
        } else {
            if (!good.length) throw bad('Marca al menos un componente en buen estado');
            if (stockable.some((p) => p.c.value < 0)) throw bad('Cada parte buena necesita un valor mayor o igual a 0');
        }

        const enteredCents = dto.mode === IntakeMode.FULL
            ? Math.round(dto.totalValue! * 100)
            : stockable.reduce((s, p) => s + Math.round(p.c.value * 100), 0);

        // ── Proveedor: se busca o crea fuera de la transacción ──
        const supplierId = await this.intakeSuppliers.resolve(companyId, purchase.supplier);

        // ── Productos: se resuelven FUERA de la transacción (products.create abre la suya) ──
        const wanted = dto.mode === IntakeMode.FULL
            ? [{
                productNameId: dto.deviceProductNameId!,
                productTypeId: dto.deviceProductTypeId!,
                colorId: dto.deviceColorId,
                qualityId: dto.deviceQualityId,
                conditionId: dto.deviceConditionId,
                basePrice: dto.totalValue!,
                specs: normalizeSpecs(dto.deviceSpecs).filter((s) => s.value !== null),
                // CAMBIO: el equipo completo siempre entra serializado (lleva IMEI)
                trackingMode: TrackingMode.SERIAL as TrackingMode | undefined,
            }]
            : stockable.map((p) => ({
                productNameId: p.cat.productNameId,
                productTypeId: p.cat.productTypeId,
                basePrice: p.c.value,
            }));

        const productByKey = new Map<string, string>();
        for (const w of wanted) {
            const key = `${w.productNameId}:${w.productTypeId}`;
            if (productByKey.has(key)) continue;
            productByKey.set(
                key,
                await this.resolver.resolve(companyId, userId, {
                    ...w,
                    modelId: dto.deviceModelId,
                    usageIds: dto.usageIds,
                    attachModelImage: dto.mode === IntakeMode.FULL,
                }),
            );
        }

        let outboxIds: string[] = [];
        let intakeId = '';
        let createdItems: CreatedIntakeItem[] = [];
        let photosToAttach: { productId: string; photoKey: string }[] = [];

        try {
            await this.dataSource.transaction(async (em) => {
                await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
                    `device_intake:${companyId}:${dto.orderId}`,
                ]);

                if (await em.exists(DeviceIntake, { where: { companyId, orderId: dto.orderId } })) {
                    throw conflict('La orden ya fue ingresada a inventario');
                }

                const order = await em.findOne(OrderReplica, {
                    where: { id: dto.orderId, company_id: companyId },
                });
                if (!order) throw bad('La orden no existe o aún no se sincroniza');
                // TODO: restaurar cuando se manejen estados (ORDER_STATUS.TO_WAREHOUSE)

                intakeId = randomUUID();
                const branchId = await this.mainBranch.getMainBranchId(companyId, em);

                await em.insert(DeviceIntake, {
                    id: intakeId,
                    companyId,
                    supplierId,
                    orderId: dto.orderId,
                    devicePurchaseId: null, // se paga después en inventario
                    deviceId: purchase.deviceId,
                    imei: imeis[0],   // primer IMEI (compatibilidad)
                    imeis,            // todos los IMEI
                    imeiStatus: dto.imeiStatus,
                    mode: dto.mode,
                    purchaseAmount: null,
                    enteredValue: (enteredCents / 100).toFixed(2),
                    note: dto.note ?? null,
                    clientRequestId,
                    requestHash: hash,
                    createdById: userId,
                });

                // Qué entra a stock
                const entries = dto.mode === IntakeMode.FULL
                    ? [{
                        lineRef: randomUUID(),
                        productNameId: dto.deviceProductNameId!,
                        productTypeId: dto.deviceProductTypeId!,
                        productId: productByKey.get(`${dto.deviceProductNameId}:${dto.deviceProductTypeId}`)!,
                        quantity: 1,
                        unitCost: dto.totalValue!,
                        percentage: undefined as number | undefined,
                        serials: imeis as string[] | undefined,
                        photoKey: undefined as string | undefined,
                    }]
                    : stockable.map((p) => ({
                        lineRef: randomUUID(),
                        productNameId: p.cat.productNameId,
                        productTypeId: p.cat.productTypeId,
                        productId: productByKey.get(`${p.cat.productNameId}:${p.cat.productTypeId}`)!,
                        quantity: 1,
                        unitCost: p.c.value,
                        percentage: p.c.percentage as number | undefined,
                        serials: undefined as string[] | undefined,
                        photoKey: p.c.photoKey as string | undefined,
                    }));

                const received = entries.length
                    ? await this.stock.receive(em, {
                        companyId,
                        userId,
                        branchId,
                        supplierId,
                        orderId: dto.orderId,
                        orderNumber: purchase.orderNumber,
                        clientRequestId,
                        requestHash: hash,
                        lines: entries.map((e) => ({
                            lineRef: e.lineRef,
                            productId: e.productId,
                            quantity: e.quantity,
                            unitCost: e.unitCost,
                            serials: e.serials,
                        })),
                    })
                    : null;
                if (received) await em.update(DeviceIntake, { id: intakeId }, { receiptId: received.receiptId });
                const byRef = new Map((received?.results ?? []).map((r) => [r.lineRef, r]));

                const items: Partial<DeviceIntakeItem>[] = entries.map((e) => {
                    const r = byRef.get(e.lineRef)!;
                    return {
                        intakeId,
                        productNameId: e.productNameId,
                        productTypeId: e.productTypeId,
                        condition: ComponentCondition.GOOD,
                        value: e.unitCost.toFixed(2),
                        percentage: e.percentage != null ? e.percentage.toFixed(2) : null,
                        productId: r.productId,
                        sku: r.sku,
                        lotId: r.lotId,
                        lotCode: r.lotCode,
                        stockUnitId: r.unitId ?? null,
                        photoKey: e.photoKey ?? null,
                    };
                });

                // Lotes creados, para que el frontend asigne cada pieza a una orden
                createdItems = entries.map((e) => {
                    const r = byRef.get(e.lineRef)!;
                    return {
                        productNameId: e.productNameId,
                        productId: r.productId,
                        sku: r.sku,
                        lotId: r.lotId,
                        lotCode: r.lotCode,
                    };
                });

                // Fotos de piezas con stock: se copian al producto después del commit
                photosToAttach = entries
                    .filter((e) => !!e.photoKey)
                    .map((e) => ({ productId: byRef.get(e.lineRef)!.productId, photoKey: e.photoKey! }));

                // Malos, y buenos sin stock (marco, bandeja SIM, o partes en modo FULL): solo se registran
                parts
                    .filter((p) => p.c.condition === ComponentCondition.BAD || !stockable.includes(p))
                    .forEach((p) =>
                        items.push({
                            intakeId,
                            productNameId: p.cat.productNameId,
                            productTypeId: p.cat.productTypeId,
                            condition: p.c.condition,
                            value: '0',
                            percentage: p.c.percentage != null ? p.c.percentage.toFixed(2) : null,
                            note: p.c.note ?? null,
                            photoKey: p.c.photoKey ?? null,
                        }),
                    );
                await em.insert(DeviceIntakeItem, items as any[]);

                await this.audit.log(em, {
                    companyId,
                    entity: DeviceIntake,
                    entityId: intakeId,
                    action: AuditAction.CREATED,
                    userId,
                });

                outboxIds = await this.outbox.enqueue(em, [{
                    companyId,
                    topic: DEVICE_INTAKE_TOPICS.COMPLETED,
                    eventType: DEVICE_INTAKE_EVENTS.COMPLETED,
                    key: String(dto.orderId),
                    payload: {
                        orderId: dto.orderId,
                        intakeId,
                        companyId,
                        userId,
                        supplierId,
                        imeiStatus: dto.imeiStatus,
                        mode: dto.mode,
                    },
                }]);
            });
        } catch (e: any) {
            if (e?.code === '23505') throw conflict('La orden ya fue ingresada a inventario');
            throw e;
        }

        void this.outbox.dispatchNow(outboxIds);

        // Fuera de la transacción y secuencial: si dos piezas comparten producto, solo la primera foto se usa
        for (const p of photosToAttach) {
            await this.resolver.attachIntakePhotoIfMissing(p.productId, p.photoKey, companyId, userId);
        }

        return { ok: true, intakeId, replayed: false, items: createdItems };
    }

    async getByOrder(companyId: string, orderId: number) {
        const intake = await this.dataSource.manager.findOne(DeviceIntake, {
            where: { companyId, orderId },
        });
        if (!intake) return null;
        const items = await this.dataSource.manager.find(DeviceIntakeItem, {
            where: { intakeId: intake.id },
        });
        const names = await this.dataSource.manager.find(ProductName, {
            where: { id: In(items.map((i) => i.productNameId)) },
        });
        const nameById = new Map(names.map((n) => [n.id, n.name]));
        // URL firmada por cada foto
        const withPhotos = await Promise.all(
            items.map(async (i) => ({
                ...i,
                name: nameById.get(i.productNameId),
                photoUrl: i.photoKey ? await this.s3.getPresignedUrl(i.photoKey) : null,
            })),
        );
        return { ...intake, items: withPhotos };
    }

    /** Órdenes cuyo ingreso creó el lote con ese SKU (lo que viene en la etiqueta). */
    async findBySku(companyId: string, sku: string, lotCode?: number) {
        const qb = this.dataSource
            .createQueryBuilder(DeviceIntakeItem, 'i')
            .innerJoin(DeviceIntake, 'd', 'd.id = i.intakeId')
            .innerJoin(Receipt, 'r', 'r.id = d.receiptId')
            .select('r.documentNumber', 'documentNumber')
            .where('d.companyId = :companyId AND i.sku = :sku', { companyId, sku })
            .orderBy('d.createdAt', 'DESC');
        if (lotCode) qb.andWhere('i.lotCode = :lotCode', { lotCode });

        const rows = await qb.getRawMany<{ documentNumber: string }>();
        return rows.map((r) => ({ orderNumber: Number(r.documentNumber.replace('ORD-', '')) }));
    }

    async listComponents(companyId: string, deviceTypeId?: number | string) {
        const typeId = deviceTypeId == null || deviceTypeId === '' ? null : Number(deviceTypeId);
        const rows = await this.dataSource
            .createQueryBuilder(IntakeComponent, 'c')
            .innerJoin(ProductName, 'n', 'n.id = c.productNameId')
            .select('c.id', 'id')
            .addSelect('c.productNameId', 'productNameId')
            .addSelect('c.productTypeId', 'productTypeId')
            .addSelect('c.deviceTypeId', 'deviceTypeId')
            .addSelect('n.name', 'label')
            .addSelect('c.hasValue', 'hasValue')
            .addSelect('c.hasPercentage', 'hasPercentage')
            .addSelect('c.measureUnit', 'measureUnit')
            .addSelect('c.registersStock', 'registersStock')
            .addSelect('c.requiresPhoto', 'requiresPhoto')
            .where('c.companyId = :companyId AND c.isActive = true', { companyId })
            .orderBy('c.sortOrder', 'ASC')
            .addOrderBy('n.name', 'ASC')
            .getRawMany();
        return rows.filter(
            (r) => r.deviceTypeId == null || typeId == null || Number.isNaN(typeId) || r.deviceTypeId === typeId,
        );
    }

    // Sube una foto a S3 y devuelve su clave
    async uploadPhoto(
        companyId: string,
        file: { buffer: string; originalname: string; mimetype: string },
    ) {
        if (!file?.mimetype?.startsWith('image/')) throw bad('La foto debe ser una imagen');
        const key = await this.s3.uploadBuffer(
            Buffer.from(file.buffer, 'base64'), // AJUSTAR si serializeFilesForMicroservice usa otro formato
            file.originalname,
            file.mimetype,
            `device-intakes/${companyId}/`,
        );
        return { photoKey: key };
    }

    /** Órdenes (de las pedidas) cuyo ingreso ya salió por factura o recibo y no fue devuelto. */
    async soldStatus(companyId: string, orderIds: number[]): Promise<{ soldOrderIds: number[] }> {
        const ids = [...new Set((orderIds ?? []).map(Number).filter((n) => Number.isInteger(n)))];
        if (!ids.length) return { soldOrderIds: [] };

        const rows: Array<{ order_id: number; total: string; sold: string }> = await this.dataSource.query(
            `WITH intake_lots AS (
               SELECT d.order_id, i.lot_id
                 FROM device_intakes d
                 JOIN device_intake_items i ON i.intake_id = d.id AND i.lot_id IS NOT NULL
                WHERE d.company_id = $1 AND d.order_id = ANY($2::int[])
             ),
             lot_net AS (
               SELECT m.lot_id, SUM(m.quantity) AS net
                 FROM stock_movements m
                WHERE m.company_id = $1
                  AND m.reference_type IN ('FACTURA', 'RECIBO', 'RETORNO', 'NOTA_CREDITO')
                  AND m.lot_id IN (SELECT lot_id FROM intake_lots)
                GROUP BY m.lot_id
             )
             SELECT l.order_id,
                    COUNT(*) AS total,
                    COUNT(*) FILTER (WHERE n.net < 0) AS sold
               FROM intake_lots l
               LEFT JOIN lot_net n ON n.lot_id = l.lot_id
              GROUP BY l.order_id`,
            [companyId, ids],
        );

        return {
            soldOrderIds: rows
                .filter((r) => Number(r.total) > 0 && Number(r.sold) === Number(r.total))
                .map((r) => Number(r.order_id)),
        };
    }
}