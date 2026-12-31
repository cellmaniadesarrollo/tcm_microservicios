// receipts.controller.ts
import { BadRequestException, Controller, HttpException, InternalServerErrorException, Logger } from '@nestjs/common';
import { MessagePattern, Payload, RpcException } from '@nestjs/microservices';
import { ReceiptsService } from './receipts.service';

@Controller('receipts')
export class ReceiptsController {
  private readonly logger = new Logger(ReceiptsController.name);

  constructor(private readonly receiptsService: ReceiptsService) { }

  @MessagePattern({ cmd: 'get_receipt_new_data' })
  async getNewData(@Payload() data: any) {
    if (!data?.user?.companyId) {
      throw new RpcException(
        new BadRequestException('Payload incompleto: falta user.companyId'),
      );
    }

    try {
      return await this.receiptsService.getNewData(data.user.companyId);
    } catch (error: any) {
      if (error instanceof RpcException) throw error;
      if (error instanceof HttpException) throw new RpcException(error);

      this.logger.error('Error en get_receipt_new_data', error?.stack ?? error);
      throw new RpcException(
        new InternalServerErrorException('Error interno en MS Inventario'),
      );
    }
  }

  @MessagePattern({ cmd: 'create_receipt' })
  async createReceipt(@Payload() data: any) {
    if (!data?.dto || !data?.user?.companyId || !data?.user?.userId) {
      throw new RpcException(
        new BadRequestException('Payload incompleto: falta dto, user.companyId o user.userId'),
      );
    }

    try {
      return await this.receiptsService.create(data.dto, data.user.companyId, data.user.userId, data.files ?? {});
    } catch (error: any) {
      if (error instanceof RpcException) throw error;
      if (error instanceof HttpException) throw new RpcException(error);

      this.logger.error('Error en create_receipt', error?.stack ?? error);
      throw new RpcException(new InternalServerErrorException('Error interno en MS Inventario'));
    }
  }

  @MessagePattern({ cmd: 'list_receipts' })
  async listReceipts(@Payload() data: any) {
    if (!data?.user?.companyId) {
      throw new RpcException(new BadRequestException('Payload incompleto: falta user.companyId'));
    }
    try {
      return await this.receiptsService.list(data.query ?? {}, data.user.companyId);
    } catch (error: any) {
      if (error instanceof RpcException) throw error;
      if (error instanceof HttpException) throw new RpcException(error);
      this.logger.error('Error en list_receipts', error?.stack ?? error);
      throw new RpcException(new InternalServerErrorException('Error interno en MS Inventario'));
    }
  }

  @MessagePattern({ cmd: 'add_receipt_payment' })
  async addPayment(@Payload() data: any) {
    if (!data?.receiptId || !data?.dto || !data?.user?.companyId || !data?.user?.userId) {
      throw new RpcException(new BadRequestException('Payload incompleto'));
    }
    return this.run('add_receipt_payment', () =>
      this.receiptsService.addPayment(data.receiptId, data.dto, data.user.companyId, data.user.userId, data.file));
  }

  @MessagePattern({ cmd: 'void_receipt_payment' })
  async voidPayment(@Payload() data: any) {
    if (!data?.receiptId || !data?.paymentId || !data?.user?.companyId || !data?.user?.userId) {
      throw new RpcException(new BadRequestException('Payload incompleto'));
    }
    return this.run('void_receipt_payment', () =>
      this.receiptsService.voidPayment(data.receiptId, data.paymentId, data.dto?.reason, data.user.companyId, data.user.userId));
  }

  @MessagePattern({ cmd: 'list_receipt_payments' })
  async listPayments(@Payload() data: any) {
    if (!data?.receiptId || !data?.user?.companyId) {
      throw new RpcException(new BadRequestException('Payload incompleto'));
    }
    return this.run('list_receipt_payments', () =>
      this.receiptsService.listPayments(data.receiptId, data.user.companyId));
  }

  private async run<T>(name: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error: any) {
      if (error instanceof RpcException) throw error;
      if (error instanceof HttpException) throw new RpcException(error);
      this.logger.error(`Error en ${name}`, error?.stack ?? error);
      throw new RpcException(new InternalServerErrorException('Error interno en MS Inventario'));
    }
  }

  @MessagePattern({ cmd: 'get_receipt_detail' })
  async getDetail(@Payload() data: any) {
    if (!data?.receiptId || !data?.user?.companyId) {
      throw new RpcException(new BadRequestException('Payload incompleto'));
    }
    return this.run('get_receipt_detail', () =>
      this.receiptsService.getDetail(data.receiptId, data.user.companyId));
  }

  private guard(data: any, ...keys: string[]) {
    if (!data?.user?.companyId || !data?.user?.userId || keys.some((k) => !data?.[k])) {
      throw new RpcException(new BadRequestException('Payload incompleto'));
    }
  }

  @MessagePattern({ cmd: 'update_receipt_header' })
  async updateHeader(@Payload() d: any) {
    this.guard(d, 'receiptId', 'dto');
    return this.run('update_receipt_header', () =>
      this.receiptsService.updateHeader(d.receiptId, d.dto, d.user.companyId, d.user.userId));
  }

  @MessagePattern({ cmd: 'add_receipt_documents' })
  async addDocuments(@Payload() d: any) {
    this.guard(d, 'receiptId', 'files');
    return this.run('add_receipt_documents', () =>
      this.receiptsService.addDocuments(d.receiptId, d.files, d.user.companyId, d.user.userId));
  }

  @MessagePattern({ cmd: 'remove_receipt_document' })
  async removeDocument(@Payload() d: any) {
    this.guard(d, 'receiptId', 'attachmentId');
    return this.run('remove_receipt_document', () =>
      this.receiptsService.removeDocument(d.receiptId, d.attachmentId, d.user.companyId, d.user.userId));
  }

  @MessagePattern({ cmd: 'add_receipt_line' })
  async addLine(@Payload() d: any) {
    this.guard(d, 'receiptId', 'dto');
    return this.run('add_receipt_line', () =>
      this.receiptsService.addLine(d.receiptId, d.dto, d.user.companyId, d.user.userId));
  }

  @MessagePattern({ cmd: 'update_receipt_line' })
  async updateLine(@Payload() d: any) {
    this.guard(d, 'receiptId', 'lineId', 'dto');
    return this.run('update_receipt_line', () =>
      this.receiptsService.updateLine(d.receiptId, d.lineId, d.dto, d.user.companyId, d.user.userId));
  }

  @MessagePattern({ cmd: 'remove_receipt_line' })
  async removeLine(@Payload() d: any) {
    this.guard(d, 'receiptId', 'lineId');
    return this.run('remove_receipt_line', () =>
      this.receiptsService.removeLine(d.receiptId, d.lineId, d.user.companyId, d.user.userId));
  }

  @MessagePattern({ cmd: 'add_receipt_line_photos' })
  async addLinePhotos(@Payload() d: any) {
    this.guard(d, 'receiptId', 'lineId', 'photos');
    return this.run('add_receipt_line_photos', () =>
      this.receiptsService.addLinePhotos(d.receiptId, d.lineId, d.photos, d.user.companyId, d.user.userId));
  }

  @MessagePattern({ cmd: 'remove_receipt_line_photo' })
  async removeLinePhoto(@Payload() d: any) {
    this.guard(d, 'receiptId', 'lineId', 'attachmentId');
    return this.run('remove_receipt_line_photo', () =>
      this.receiptsService.removeLinePhoto(d.receiptId, d.lineId, d.attachmentId, d.user.companyId, d.user.userId));
  }
  @MessagePattern({ cmd: 'list_supplier_receipts' })
  async listBySupplier(@Payload() data: any) {
    if (!data?.id || !data?.user?.companyId || !data?.user?.userId) {
      throw new RpcException(new BadRequestException('Payload incompleto: falta id, user.companyId o user.userId'));
    }
    try {
      return await this.receiptsService.listBySupplier(data.id, data.query ?? {}, data.user.companyId);
    } catch (error: any) {
      if (error instanceof RpcException) throw error;
      if (error instanceof HttpException) throw new RpcException(error);
      this.logger.error('Error en list_supplier_receipts', error?.stack ?? error);
      throw new RpcException(new InternalServerErrorException('Error interno en MS Inventario'));
    }
  }
}