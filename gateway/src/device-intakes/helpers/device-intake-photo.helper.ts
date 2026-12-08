import { BadRequestException } from '@nestjs/common';
import { ParsedFile, serializeFilesForMicroservice } from '../../common/helpers/multipart-request.helper';
import { processFileForUpload } from '../../common/helpers/process-file.helper';

const MAX_PHOTO_SIZE = 5 * 1024 * 1024; // ya convertida a WebP

/** Valida y optimiza UNA foto de una parte del ingreso. */
export async function prepareDeviceIntakePhoto(files: ParsedFile[]) {
    if (files.length !== 1) throw new BadRequestException('Envía exactamente una foto');
    const [file] = files;
    if (!file.mimetype.startsWith('image/')) {
        throw new BadRequestException(`${file.originalname} no es una imagen`);
    }

    const processed = await processFileForUpload(file);
    if (processed.size > MAX_PHOTO_SIZE) {
        throw new BadRequestException('La foto supera los 5 MB');
    }
    return serializeFilesForMicroservice([processed])[0];
}