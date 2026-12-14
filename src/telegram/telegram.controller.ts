import {
  Body, Controller, Delete, Get, Headers, HttpCode, Post, Put, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { IsBoolean, IsOptional } from 'class-validator';
import * as crypto from 'node:crypto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { TelegramApiService } from './telegram-api.service';
import { TelegramBotService } from './telegram-bot.service';

class TelegramSettingsDto {
  @IsOptional() @IsBoolean() alerts_enabled?: boolean;
  @IsOptional() @IsBoolean() daily_summary_enabled?: boolean;
}

@ApiTags('telegram')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('telegram')
export class TelegramController {
  constructor(
    private readonly bot: TelegramBotService,
    private readonly api: TelegramApiService,
  ) {}

  /**
   * Telegram → us. Authenticated by the secret Telegram echoes back in a
   * header (set via setWebhook). Answers 200 at once and handles the update
   * in the background, so slow AI calls never make Telegram retry.
   */
  @Public()
  @SkipThrottle()
  @ApiExcludeEndpoint()
  @Post('webhook')
  @HttpCode(200)
  webhook(@Headers('x-telegram-bot-api-secret-token') secret: string | undefined, @Body() update: any) {
    if (!this.api.enabled) return { ok: true };
    const expected = Buffer.from(this.api.webhookSecret);
    const given = Buffer.from(secret ?? '');
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
      throw new UnauthorizedException();
    }
    this.bot.enqueue(update);
    return { ok: true };
  }

  @Roles('vendor', 'admin')
  @Get('status')
  async status(@CurrentUser() user: any) {
    return { success: true, data: await this.bot.status(user.user_id) };
  }

  @Roles('vendor', 'admin')
  @Post('link')
  async link(@CurrentUser() user: any) {
    return { success: true, data: await this.bot.createLinkToken(user.user_id) };
  }

  @Roles('vendor', 'admin')
  @Put('settings')
  async settings(@CurrentUser() user: any, @Body() dto: TelegramSettingsDto) {
    return { success: true, data: await this.bot.updateSettings(user.user_id, dto) };
  }

  @Roles('vendor', 'admin')
  @Delete('link')
  async unlink(@CurrentUser() user: any) {
    return { success: true, data: await this.bot.unlink(user.user_id) };
  }
}
