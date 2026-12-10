import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Vendor } from '../entities/vendor.entity';
import { Offer } from '../entities/offer.entity';
import { OfferCandidate } from '../entities/offer-candidate.entity';
import { BusinessClaim } from '../entities/business-claim.entity';
import { User } from '../entities/user.entity';
import { Category } from '../entities/category.entity';
import { UserFcmToken } from '../entities/user-fcm-token.entity';
import { Notification } from '../entities/notification.entity';
import { NotificationOutbox } from '../entities/notification-outbox.entity';
import { PushService } from '../services/push.service';
import { DiscoveryService } from './discovery.service';
import { OfferExtractorService } from './offer-extractor.service';
import { AdminDiscoveryController, ListingClaimController } from './discovery.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Vendor, Offer, OfferCandidate, BusinessClaim, User, Category,
      UserFcmToken, Notification, NotificationOutbox,
    ]),
  ],
  controllers: [AdminDiscoveryController, ListingClaimController],
  providers: [DiscoveryService, OfferExtractorService, PushService],
})
export class DiscoveryModule {}
