import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TelegramLink } from '../entities/telegram-link.entity';
import { TelegramLinkToken } from '../entities/telegram-link-token.entity';
import { TelegramOfferDraft } from '../entities/telegram-offer-draft.entity';
import { OffersModule } from '../offers/offers.module';
import { VendorModule } from '../vendor/vendor.module';
import { TelegramController } from './telegram.controller';
import { TelegramBotService } from './telegram-bot.service';
import { TelegramOfferWriterService } from './telegram-offer-writer.service';
import { TelegramCronService } from './telegram-cron.service';

/** Telegram assistant for shop owners (TelegramCoreModule holds the shared client). */
@Module({
  imports: [
    TypeOrmModule.forFeature([TelegramLink, TelegramLinkToken, TelegramOfferDraft]),
    OffersModule,
    VendorModule,
  ],
  controllers: [TelegramController],
  providers: [TelegramBotService, TelegramOfferWriterService, TelegramCronService],
})
export class TelegramModule {}
