import { Controller } from '@nestjs/common';
import { LotsReplicaService } from '../services/lots-replica.service';

@Controller('lots-replica')
export class LotsReplicaController {
  constructor(private readonly lotsReplicaService: LotsReplicaService) {}
}
