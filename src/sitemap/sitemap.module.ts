import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Offer } from '../entities/offer.entity';
import { Vendor } from '../entities/vendor.entity';
import { OffersModule } from '../offers/offers.module';
import { VendorModule } from '../vendor/vendor.module';
import { SitemapController } from './sitemap.controller';
import { PreviewController } from './preview.controller';

@Module({
  imports: [TypeOrmModule.forFeature([Offer, Vendor]), OffersModule, VendorModule],
  controllers: [SitemapController, PreviewController],
})
export class SitemapModule {}
