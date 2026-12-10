import {
  Body, Controller, DefaultValuePipe, Get, Param, ParseIntPipe, Post, Put, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermission } from '../common/decorators/require-permission.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { DiscoveryService } from './discovery.service';
import { ApproveCandidateDto, ListingDto, ReviewNoteDto, SubmitClaimDto } from './dto/discovery.dto';

/** Admin: shop listings, the found-offer review queue, and business claims. */
@ApiTags('admin-discovery')
@ApiBearerAuth()
@Roles('admin')
@Controller('admin/discovery')
export class AdminDiscoveryController {
  constructor(private readonly discovery: DiscoveryService) {}

  @Get('candidates')
  @RequirePermission('offers', 'view')
  async candidates(
    @Query('status', new DefaultValuePipe('pending')) status: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
  ) {
    const s = ['pending', 'approved', 'rejected'].includes(status) ? status : 'pending';
    return { success: true, data: await this.discovery.listCandidates(s, Math.max(1, page)) };
  }

  @Post('candidates/:id/approve')
  @RequirePermission('offers', 'approve')
  async approve(@CurrentUser() user: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ApproveCandidateDto) {
    return { success: true, data: await this.discovery.approveCandidate(id, user.user_id, dto) };
  }

  @Post('candidates/:id/reject')
  @RequirePermission('offers', 'approve')
  async reject(@CurrentUser() user: any, @Param('id', ParseIntPipe) id: number) {
    return { success: true, data: await this.discovery.rejectCandidate(id, user.user_id) };
  }

  @Get('listings')
  @RequirePermission('vendors', 'view')
  async listings() {
    return { success: true, data: await this.discovery.listListings() };
  }

  @Post('listings')
  @RequirePermission('vendors', 'edit')
  async createListing(@Body() dto: ListingDto) {
    return { success: true, data: await this.discovery.createListing(dto) };
  }

  @Put('listings/:id')
  @RequirePermission('vendors', 'edit')
  async updateListing(@Param('id', ParseIntPipe) id: number, @Body() dto: ListingDto) {
    return { success: true, data: await this.discovery.updateListing(id, dto) };
  }

  // A crawl reads up to ~8 pages with polite gaps — keep manual runs rare.
  @Post('listings/:id/run')
  @RequirePermission('vendors', 'edit')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async runNow(@Param('id', ParseIntPipe) id: number) {
    return { success: true, data: await this.discovery.runForVendor(id) };
  }

  @Get('claims')
  @RequirePermission('vendor_requests', 'view')
  async claims(@Query('status', new DefaultValuePipe('pending')) status: string) {
    const s = ['pending', 'approved', 'rejected'].includes(status) ? status : 'pending';
    return { success: true, data: await this.discovery.listClaims(s) };
  }

  @Post('claims/:id/approve')
  @RequirePermission('vendor_requests', 'approve')
  async approveClaim(@CurrentUser() user: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ReviewNoteDto) {
    return { success: true, data: await this.discovery.approveClaim(id, user.user_id, dto.note) };
  }

  @Post('claims/:id/reject')
  @RequirePermission('vendor_requests', 'approve')
  async rejectClaim(@CurrentUser() user: any, @Param('id', ParseIntPipe) id: number, @Body() dto: ReviewNoteDto) {
    return { success: true, data: await this.discovery.rejectClaim(id, user.user_id, dto.note) };
  }
}

/** Signed-in users: claim an unclaimed shop listing. */
@ApiTags('listings')
@ApiBearerAuth()
@Controller('listings')
export class ListingClaimController {
  constructor(private readonly discovery: DiscoveryService) {}

  @Post(':id/claim')
  @Throttle({ default: { limit: 5, ttl: 3600000 } })
  async claim(@CurrentUser() user: any, @Param('id', ParseIntPipe) id: number, @Body() dto: SubmitClaimDto) {
    return { success: true, data: await this.discovery.submitClaim(user.user_id, id, dto) };
  }

  @Get(':id/claim')
  async myClaim(@CurrentUser() user: any, @Param('id', ParseIntPipe) id: number) {
    return { success: true, data: await this.discovery.myClaim(user.user_id, id) };
  }
}
