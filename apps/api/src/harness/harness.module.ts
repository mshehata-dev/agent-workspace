import { Module } from '@nestjs/common';
import { HarnessAuthService } from './harness-auth.service.js';
import { HarnessController } from './harness.controller.js';
import { HarnessService } from './harness.service.js';

@Module({
  controllers: [HarnessController],
  providers: [HarnessAuthService, HarnessService],
  exports: [HarnessAuthService, HarnessService],
})
export class HarnessModule {}
