import {
  Controller, Get, Post, Body, Param, ParseIntPipe,
  Query, DefaultValuePipe, ParseFloatPipe, UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { GroupDealsService } from './group-deals.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermission } from '../common/decorators/require-permission.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CreateGroupDealDto } from './dto/create-group-deal.dto';

@ApiTags('group-deals')
@Controller('group-deals')
export class GroupDealsController {
  constructor(private readonly groupDealsService: GroupDealsService) {}

  @Public()
  @Get('active')
  async active(
    @Query('lat', new DefaultValuePipe(13.0827), ParseFloatPipe) lat: number,
    @Query('lng', new DefaultValuePipe(80.2707), ParseFloatPipe) lng: number,
  ) {
    const data = await this.groupDealsService.getActive(lat, lng);
    return { success: true, data };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @ApiBearerAuth()
  @Roles('vendor', 'admin')
  @Post()
  async create(
    @CurrentUser() user: any,
    @Body() dto: CreateGroupDealDto,
  ) {
    const data = await this.groupDealsService.create(user.user_id, user.role, dto);
    return { success: true, data };
  }

  // Vendor-only offer picker for the create-deal flow's bundle-partner
  // search — other vendors' offers where that vendor opted in to bundling.
  @UseGuards(JwtAuthGuard, RolesGuard)
  @ApiBearerAuth()
  @Roles('vendor', 'admin')
  @Get('bundle-candidates')
  async bundleCandidates(
    @Query('exclude_vendor_id', new DefaultValuePipe(0), ParseIntPipe) excludeVendorId: number,
    @Query('q') q = '',
  ) {
    const data = await this.groupDealsService.bundleCandidates(excludeVendorId, q);
    return { success: true, data };
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post(':id/join')
  async join(@CurrentUser() user: any, @Param('id', ParseIntPipe) dealId: number) {
    const data = await this.groupDealsService.join(user.user_id, dealId);
    return { success: true, data };
  }

  @Public()
  @Get(':id/status')
  async status(@Param('id', ParseIntPipe) dealId: number) {
    const data = await this.groupDealsService.status(dealId);
    return { success: true, data };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @ApiBearerAuth()
  @Roles('admin')
  @RequirePermission('group_deals', 'view')
  @Get('admin/list')
  async adminList(
    @Query('status') status = '',
    @Query('page') page = '1',
    @Query('limit') limit = '30',
  ) {
    const data = await this.groupDealsService.adminList(status, Number(page) || 1, Number(limit) || 30);
    return { success: true, data };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @ApiBearerAuth()
  @Roles('admin')
  @RequirePermission('group_deals', 'delete')
  @Post(':id/cancel')
  async cancel(
    @CurrentUser() admin: any,
    @Param('id', ParseIntPipe) dealId: number,
    @Body('note') note?: string,
  ) {
    const data = await this.groupDealsService.adminCancel(dealId, admin.user_id, note);
    return { success: true, data, message: 'Group deal cancelled' };
  }
}
