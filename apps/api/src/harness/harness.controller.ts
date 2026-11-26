import { Controller, Get, Inject } from '@nestjs/common';
import { HarnessService } from './harness.service.js';

@Controller('harnesses')
export class HarnessController {
  constructor(@Inject(HarnessService) private readonly harnessService: HarnessService) {}

  @Get()
  listHarnesses() {
    return this.harnessService.getCatalog();
  }
}
