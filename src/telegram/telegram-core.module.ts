import { Global, Module } from '@nestjs/common';
import { TelegramApiService } from './telegram-api.service';
import { TelegramNotifierService } from './telegram-notifier.service';

/**
 * Global so PushService (provided separately in a dozen modules) and
 * GroupDealsService can send owner alerts without each module importing
 * the bot. Uses the DataSource directly, so no per-module entity
 * registration is needed for these lookups.
 */
@Global()
@Module({
  providers: [TelegramApiService, TelegramNotifierService],
  exports: [TelegramApiService, TelegramNotifierService],
})
export class TelegramCoreModule {}
