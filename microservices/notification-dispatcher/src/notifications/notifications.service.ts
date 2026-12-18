import { Injectable, Logger, Inject } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThanOrEqual, MoreThan } from 'typeorm';
import type { INotificationChannel } from './channels/channel.interface';
import { CHANNEL_WHATSAPP } from './channels/channel.interface';
import { NotificationLog } from './entities/notification-log.entity';
import { NotificationSchedule } from './entities/notification-schedule.entity';
import { OrderReplica } from '../orders-relay/entities/order-replica.entity';
import { CustomerContactCache } from '../customers-events/entities/customer-contact-cache.entity';
import { CustomerCache } from '../customers-events/entities/customer-cache.entity'; // 🆕
import { isNotifiableOrder } from './helpers/order-type.helper';
import { ORDER_MESSAGES, REMINDER_MESSAGES } from './helpers/message-builder.helper'
import { REMINDER_INTERVALS, LAST_REMINDER_STEP, MAX_DAYS_FROM_START, addDays } from './helpers/reminder-schedule.helper';
import { MessagePurpose } from '../whatsapp/entities/whatsapp-routing.entity';
import { WhatsappTemplateEvent } from '../whatsapp/entities/whatsapp-template.entity';
import { ORDER_STATUS_TO_EVENT, reminderStepToEvent } from './helpers/template-event.helper';
import { MailService } from '../mail/services/mail.service';

// ── Constantes de estado ──────────────────────────────────────────────────────
const STATUS_TRABAJO_FINALIZADO = 'TRABAJO FINALIZADO';
const STATUS_ENTREGADA = 'ENTREGADA';

@Injectable()
export class NotificationsService {
    private readonly logger = new Logger(NotificationsService.name);

    private readonly inFlight = new Map<string, number>();

    private isDuplicate(orderId: number, status: string, ttlMs = 30_000): boolean {
        const key = `${orderId}:${status}`;
        const now = Date.now();
        const last = this.inFlight.get(key);
        if (last && now - last < ttlMs) return true;
        this.inFlight.set(key, now);
        return false;
    }

    constructor(
        @InjectRepository(NotificationLog)
        private readonly logRepo: Repository<NotificationLog>,
        @InjectRepository(NotificationSchedule)
        private readonly scheduleRepo: Repository<NotificationSchedule>,
        @InjectRepository(OrderReplica)
        private readonly orderRepo: Repository<OrderReplica>,
        @InjectRepository(CustomerContactCache)
        private readonly contactRepo: Repository<CustomerContactCache>,
        @InjectRepository(CustomerCache)                         // 🆕
        private readonly customerRepo: Repository<CustomerCache>, // 🆕
        @Inject(CHANNEL_WHATSAPP)
        private readonly whatsapp: INotificationChannel,
        private readonly mail: MailService,
    ) { }

    // ── Llamados desde el consumer ────────────────────────────────────────────
    // ── handleOrderCreated ────────────────────────────────────────────────────────
    async handleOrderCreated(orderId: number): Promise<void> {
        const order = await this.findOrder(orderId);
        if (!order) {
            this.logger.warn(`handleOrderCreated: orden ${orderId} no encontrada`);
            return;
        }

        if (!order.companyId) {
            this.logger.warn(`handleOrderCreated: orden ${orderId} sin companyId`);
            return;
        }

        if (!isNotifiableOrder(order)) return;

        const statusKey = order.statusName?.trim();
        const messageFn = ORDER_MESSAGES[statusKey];
        if (!messageFn) return;

        const phone = await this.getMobileContact(order.customerId);
        if (!phone) return;

        await this.dispatch({
            orderId: order.id,
            customerId: order.customerId,
            companyId: order.companyId,
            purpose: 'NOTIFICATIONS',
            type: 'ORDER_STATUS_CHANGE',
            recipient: phone,
            message: messageFn(order),
            order,
            event: ORDER_STATUS_TO_EVENT[statusKey],
        });
    }


    // ── handleStatusChanged ───────────────────────────────────────────────────────
    async handleStatusChanged(orderId: number, newStatusName: string): Promise<void> {
        this.logger.log(`handleStatusChanged: orden ${orderId} → "${newStatusName}"`);

        if (this.isDuplicate(orderId, newStatusName?.trim())) {
            this.logger.warn(`handleStatusChanged: duplicado omitido (orden ${orderId}, "${newStatusName}")`);
            return;
        }

        const order = await this.findOrder(orderId);
        if (!order) {
            this.logger.warn(`handleStatusChanged: orden ${orderId} no encontrada`);
            return;
        }

        if (!order.companyId) {
            this.logger.warn(`handleStatusChanged: orden ${orderId} sin companyId`);
            return;
        }

        if (!isNotifiableOrder(order)) return;

        const statusKey = newStatusName?.trim();
        const messageFn = ORDER_MESSAGES[statusKey];
        if (!messageFn) return;

        const phone = await this.getMobileContact(order.customerId);
        if (!phone) return;

        // 🆕 Evita enviar el mismo mensaje dos veces seguidas
        const message = messageFn(order);
        const recent = await this.logRepo.findOne({
            where: {
                orderId: order.id,
                type: 'ORDER_STATUS_CHANGE',
                message,
                status: 'SENT',
                sentAt: MoreThan(new Date(Date.now() - 60_000)),
            },
        });
        if (recent) {
            this.logger.warn(`handleStatusChanged: duplicado omitido (orden ${order.id}, "${statusKey}")`);
            return;
        }

        await this.dispatch({
            orderId: order.id,
            customerId: order.customerId,
            companyId: order.companyId,
            purpose: 'NOTIFICATIONS',
            type: 'ORDER_STATUS_CHANGE',
            recipient: phone,
            message,
            order,
            event: ORDER_STATUS_TO_EVENT[statusKey],
        });

        if (statusKey === STATUS_TRABAJO_FINALIZADO) {
            await this.startPickupReminder(order);
        }

        if (statusKey === STATUS_ENTREGADA) {
            await this.cancelPickupReminder(order.id);
        }
    }

    // ── 🆕 Referidos: mensaje de bienvenida ───────────────────────────────────
    async sendReferralWelcome(data: {
        companyId: string;
        customerId: string;
        code: string;
        token: string;
        shareLink: string | null;
        email?: string | null;
    }): Promise<void> {
        const customerId = Number(data.customerId);
        if (!Number.isInteger(customerId)) {
            this.logger.warn(`REFERRAL_WELCOME: customerId inválido (${data.customerId})`);
            return;
        }

        const [customer, phone] = await Promise.all([
            this.customerRepo.findOne({ where: { id: customerId } }),
            this.getMobileContact(customerId),
        ]);

        const firstName = customer?.firstName?.trim() || 'cliente';
        const link = data.shareLink ?? '';

        // ── WhatsApp (igual que antes, pero ya no bloquea el correo) ──
        if (customer && phone) {
            const message =
                `¡Hola ${firstName}! 🎁 Tu código de referido es *${data.code}*.` +
                (link ? ` Compártelo con este enlace: ${link}` : '');
            const logBase = {
                orderId: null, customerId, type: 'REFERRAL_WELCOME' as const,
                recipient: phone, message, channel: 'WHATSAPP' as const,
            };
            try {
                await this.whatsapp.send(phone, message, {
                    companyId: data.companyId,
                    purpose: 'NOTIFICATIONS',
                    event: 'REFERRAL_WELCOME',
                    data: {
                        customer: { firstName },
                        referral: { code: data.code, token: data.token, cardLink: link },
                    },
                });
                await this.logRepo.save(this.logRepo.create({ ...logBase, status: 'SENT', sentAt: new Date() }));
            } catch (err: any) {
                await this.logRepo.save(this.logRepo.create({
                    ...logBase, status: 'FAILED', errorMessage: err?.message ?? 'Error desconocido',
                }));
                this.logger.error(`REFERRAL_WELCOME WhatsApp falló para ${phone}: ${err?.message}`);
            }
        } else {
            this.logger.warn(`REFERRAL_WELCOME: cliente ${customerId} sin ${!customer ? 'registro en cache' : 'móvil'}, se omite WhatsApp`);
        }

        // ── Correo ──
        const email = (data.email ?? (customer as any)?.email ?? '').trim();
        if (!email) {
            this.logger.warn(`REFERRAL_WELCOME: cliente ${customerId} sin email, se omite correo`);
            return;
        }
        try {
            const res = await this.mail.send({
                companyId: data.companyId,
                type: 'REFERRAL_WELCOME',
                to: email,
                payload: { firstName, code: data.code, shareLink: data.shareLink },
            });
            this.logger.log(`REFERRAL_WELCOME correo enviado a ${email} (${res.messageId})`);
        } catch (err: any) {
            this.logger.error(`REFERRAL_WELCOME correo falló para ${email}: ${err?.message}`);
        }
    }

    // ── Secuencia de recordatorios ────────────────────────────────────────────

    private async startPickupReminder(order: OrderReplica): Promise<void> {
        const existing = await this.scheduleRepo.findOne({
            where: { orderId: order.id, status: 'ACTIVE' },
        });
        if (existing) {
            this.logger.warn(`startPickupReminder: ya existe secuencia activa para orden ${order.id}`);
            return;
        }

        const now = new Date();
        const firstInterval = REMINDER_INTERVALS[0];

        await this.scheduleRepo.save(
            this.scheduleRepo.create({
                orderId: order.id,
                customerId: order.customerId,
                startedAt: now,
                currentStep: 0,
                nextSendAt: addDays(now, firstInterval),
                status: 'ACTIVE',
            }),
        );
        this.logger.log(`Secuencia de recordatorios iniciada para orden ${order.id} (primer envío en ${firstInterval} día(s))`);
    }

    async cancelPickupReminder(orderId: number): Promise<void> {
        await this.scheduleRepo.update(
            { orderId, status: 'ACTIVE' },
            { status: 'CANCELLED' },
        );
        this.logger.log(`Secuencia de recordatorios cancelada para orden ${orderId}`);
    }

    // ── Ejecutado por el scheduler ────────────────────────────────────────────
    async processDueReminders(): Promise<void> {
        const nowUTC = new Date();
        const hourEC = (nowUTC.getUTCHours() - 5 + 24) % 24;
        if (hourEC < 9 || hourEC >= 22) {
            this.logger.debug('Fuera del horario de envío (9:00–22:00), se omite.');
            return;
        }

        const due = await this.scheduleRepo.find({
            where: { status: 'ACTIVE', nextSendAt: LessThanOrEqual(new Date()) },
        });

        if (!due.length) return;

        this.logger.log(`Procesando ${due.length} recordatorio(s) pendiente(s)`);

        for (const schedule of due) {
            const order = await this.findOrder(schedule.orderId);

            if (!order || order.statusName?.trim() === STATUS_ENTREGADA || !isNotifiableOrder(order)) {
                await this.scheduleRepo.update(schedule.id, { status: 'CANCELLED' });
                continue;
            }

            if (!order.companyId) {
                this.logger.warn(`processDueReminders: orden ${schedule.orderId} sin companyId, saltando`);
                continue;
            }

            const currentStep = schedule.currentStep;
            const messageFn = REMINDER_MESSAGES[currentStep];

            if (!messageFn) {
                this.logger.error(`processDueReminders: paso ${currentStep} fuera de rango para schedule ${schedule.id}`);
                await this.scheduleRepo.update(schedule.id, { status: 'COMPLETED' });
                continue;
            }

            const phone = await this.getMobileContact(schedule.customerId);
            if (phone) {
                await this.dispatch({
                    orderId: schedule.orderId,
                    customerId: schedule.customerId,
                    companyId: order.companyId,
                    purpose: 'REMINDERS',
                    type: 'PICKUP_REMINDER',
                    sequenceStep: currentStep,
                    recipient: phone,
                    message: messageFn(order),
                    order,
                    event: reminderStepToEvent(currentStep),
                });
            }

            if (currentStep >= LAST_REMINDER_STEP) {
                await this.scheduleRepo.update(schedule.id, { status: 'COMPLETED' });
                this.logger.log(`Secuencia completada (día 90) para orden ${schedule.orderId}`);
                continue;
            }

            const nextStep = currentStep + 1;
            const nextInterval = REMINDER_INTERVALS[nextStep];
            const nextSendAt = addDays(new Date(), nextInterval);
            const limitDate = addDays(schedule.startedAt, MAX_DAYS_FROM_START);

            if (nextSendAt > limitDate) {
                await this.scheduleRepo.update(schedule.id, { status: 'COMPLETED' });
                this.logger.log(`Secuencia completada (límite ${MAX_DAYS_FROM_START} días) para orden ${schedule.orderId}`);
            } else {
                await this.scheduleRepo.update(schedule.id, {
                    currentStep: nextStep,
                    nextSendAt,
                });
            }
        }
    }

    // ── Limpieza de schedules inválidos en producción ─────────────────────────

    async cleanupParaRepuestosSchedules(): Promise<void> {
        const activeSchedules = await this.scheduleRepo.find({
            where: { status: 'ACTIVE' },
        });

        let cancelled = 0;
        for (const schedule of activeSchedules) {
            const order = await this.findOrder(schedule.orderId);

            if (!order || !isNotifiableOrder(order)) {
                await this.scheduleRepo.update(schedule.id, { status: 'CANCELLED' });
                this.logger.log(
                    `cleanupParaRepuestos: schedule ${schedule.id} cancelado` +
                    ` (orden ${schedule.orderId}, tipo "${order?.typeName ?? 'no encontrada'}")`,
                );
                cancelled++;
            }
        }

        this.logger.log(`Limpieza completada: ${cancelled} schedule(s) cancelado(s)`);
    }

    // ── Backfill ──────────────────────────────────────────────────────────────

    async backfillPickupReminders(): Promise<void> {
        const orders = await this.orderRepo.find({
            where: { statusName: STATUS_TRABAJO_FINALIZADO },
            relations: ['customer'],
        });

        let created = 0;
        for (const order of orders) {
            if (!isNotifiableOrder(order)) continue;

            const existing = await this.scheduleRepo.findOne({
                where: { orderId: order.id, status: 'ACTIVE' },
            });
            if (existing) continue;

            const closed = await this.scheduleRepo.findOne({
                where: [
                    { orderId: order.id, status: 'COMPLETED' },
                    { orderId: order.id, status: 'CANCELLED' },
                ],
            });
            if (closed) continue;

            await this.startPickupReminder(order);
            created++;
        }

        this.logger.log(`Backfill completado: ${created} secuencia(s) creada(s)`);
    }

    // ── Core: enviar + registrar ──────────────────────────────────────────────

    private async dispatch(params: {
        orderId: number;
        customerId: number;
        companyId: string;
        purpose: MessagePurpose;
        type: NotificationLog['type'];
        recipient: string;
        message: string;
        order: OrderReplica;
        event?: WhatsappTemplateEvent;
        sequenceStep?: number;
    }): Promise<void> {
        try {
            await this.whatsapp.send(params.recipient, params.message, {
                companyId: params.companyId,
                purpose: params.purpose,
                event: params.event,
                order: params.order,
            });
            await this.logRepo.save(
                this.logRepo.create({
                    orderId: params.orderId,
                    customerId: params.customerId,
                    type: params.type,
                    recipient: params.recipient,
                    message: params.message,
                    sequenceStep: params.sequenceStep,
                    channel: 'WHATSAPP',
                    status: 'SENT',
                    sentAt: new Date(),
                }),
            );
        } catch (err: any) {
            await this.logRepo.save(
                this.logRepo.create({
                    orderId: params.orderId,
                    customerId: params.customerId,
                    type: params.type,
                    recipient: params.recipient,
                    message: params.message,
                    sequenceStep: params.sequenceStep,
                    channel: 'WHATSAPP',
                    status: 'FAILED',
                    errorMessage: err?.message ?? 'Error desconocido',
                }),
            );
            this.logger.error(`Fallo al enviar WhatsApp a ${params.recipient}: ${err?.message}`);
        }
    }


    // ── Helpers privados (acceso a datos) ─────────────────────────────────────

    private async findOrder(orderId: number): Promise<OrderReplica | null> {
        return this.orderRepo.findOne({
            where: { id: orderId },
            relations: ['customer'],
        });
    }

    private async getMobileContact(customerId: number): Promise<string | null> {
        const primary = await this.contactRepo.findOne({
            where: { customer: { id: customerId }, typeName: 'MÓVIL', isPrimary: true },
        });
        if (primary) return primary.value;

        const fallback = await this.contactRepo.findOne({
            where: { customer: { id: customerId }, typeName: 'MÓVIL' },
        });
        return fallback?.value ?? null;
    }
}