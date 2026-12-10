import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { PushService } from '../services/push.service';
import { NotificationCapService } from './notification-cap.service';
import { SiteSetting } from '../entities/site-setting.entity';
import { isPrimaryInstance } from '../common/utils/cron-guard';

const DEFAULT_RADIUS_KM = 10;

/**
 * Complements ExpiryReminderService (which only reaches users who already
 * SAVED the expiring offer). This one casts a wider net: users physically
 * near the vendor who haven't interacted with this specific offer at all —
 * "hey, this is ending soon and you're right around the corner." Runs once
 * daily (not hourly — avoid over-notifying) at a different slot than the
 * saved-offer reminder (18:30) and the interest-alert cron (14:00).
 */
@Injectable()
export class ExpiringOfferGeoAlertService {
  private readonly logger = new Logger(ExpiringOfferGeoAlertService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(SiteSetting) private readonly settingRepo: Repository<SiteSetting>,
    private readonly pushService: PushService,
    private readonly capService: NotificationCapService,
  ) {}

  private async getRadiusKm(): Promise<number> {
    const row = await this.settingRepo.findOne({ where: { key: 'expiring_offer_radius_km' } });
    return Number(row?.value) || DEFAULT_RADIUS_KM;
  }

  // 10:00 AM IST daily.
  @Cron('0 10 * * *', { name: 'expiring_offer_geo_alert', timeZone: 'Asia/Kolkata' })
  async run() {
    if (!isPrimaryInstance()) return;
    const radiusKm = await this.getRadiusKm();

    // Offers expiring in the next 24h, with a vendor location to measure
    // distance from.
    const offers: Array<{ id: number; title: string; business_name: string; vendor_lat: string; vendor_lng: string }> =
      await this.dataSource.query(`
        SELECT o.id, o.title, v.business_name, v.lat AS vendor_lat, v.lng AS vendor_lng
        FROM offers o
        JOIN vendors v ON v.id = o.vendor_id
        WHERE o.is_active = true
          -- web-found offers' end dates are our estimate, not the shop's: no pushes
          AND o.source = 'vendor'
          AND o.valid_until IS NOT NULL
          AND o.valid_until BETWEEN NOW() AND NOW() + INTERVAL '24 hours'
          AND v.lat IS NOT NULL AND v.lng IS NOT NULL
      `);

    if (!offers.length) {
      this.logger.log('Expiring-offer geo alert: no offers expiring within 24h');
      return;
    }

    let totalSent = 0;
    for (const offer of offers) {
      // Nearby users (haversine, same formula as feed.service.ts's nearby()),
      // who haven't saved this specific offer (that's ExpiryReminderService's
      // job) and haven't already been sent this exact offer_id/user_id pair.
      const nearbyUsers: Array<{ user_id: number }> = await this.dataSource.query(
        `
        SELECT u.id AS user_id
        FROM users u
        WHERE u.lat IS NOT NULL AND u.lng IS NOT NULL
          AND u.push_enabled = true
          AND (6371 * ACOS(GREATEST(-1, LEAST(1,
                COS(RADIANS($1)) * COS(RADIANS(u.lat)) *
                COS(RADIANS(u.lng) - RADIANS($2)) +
                SIN(RADIANS($1)) * SIN(RADIANS(u.lat))
              )))) <= $3
          AND NOT EXISTS (
            SELECT 1 FROM saved_offers so WHERE so.user_id = u.id AND so.offer_id = $4
          )
          AND NOT EXISTS (
            SELECT 1 FROM offer_expiry_notifications oen WHERE oen.user_id = u.id AND oen.offer_id = $4
          )
        `,
        [offer.vendor_lat, offer.vendor_lng, radiusKm, offer.id],
      );

      if (!nearbyUsers.length) continue;

      const allowedIds = await this.capService.filterSendable(
        nearbyUsers.map((r) => r.user_id),
        'personalized',
      );
      if (!allowedIds.length) continue;

      const title = `⏰ Ending soon: ${offer.title}`;
      const body = `at ${offer.business_name} — grab it before it's gone.`;
      const sent = await this.pushService.send(allowedIds, title, body, {
        route: `/offer/${offer.id}`,
        type: 'expiring_offer_geo_alert',
        offer_id: String(offer.id),
      });
      totalSent += sent;

      // Dedup — never re-notify the same user about the same offer, even
      // if a later run's radius/cap state would otherwise re-select them.
      const values = allowedIds.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2})`).join(', ');
      const params = allowedIds.flatMap((uid) => [offer.id, uid]);
      await this.dataSource.query(
        `INSERT INTO offer_expiry_notifications (offer_id, user_id) VALUES ${values} ON CONFLICT (offer_id, user_id) DO NOTHING`,
        params,
      );
    }
    this.logger.log(`Expiring-offer geo alert: ${offers.length} offer(s) checked → ${totalSent} pushes sent`);
  }
}
