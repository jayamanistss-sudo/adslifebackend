import {
  IsBoolean, IsIn, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class ListingDto {
  @IsOptional() @IsString() @Length(2, 200) business_name?: string;
  @IsOptional() @IsString() @MaxLength(100) category?: string;
  @IsOptional() @IsString() @MaxLength(100) city?: string;
  @IsOptional() @IsString() @MaxLength(500) address?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90) lat?: number | null;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180) lng?: number | null;
  @IsOptional() @IsString() @MaxLength(20) phone?: string | null;
  @IsOptional() @IsString() @MaxLength(255) website?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) description?: string | null;
  @IsOptional() @IsBoolean() discovery_enabled?: boolean;
  @IsOptional() @IsBoolean() hidden?: boolean;
}

export class ApproveCandidateDto {
  @IsOptional() @IsString() @Length(4, 300) title?: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string | null;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(95) discount_percent?: number | null;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) original_price?: number | null;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) offer_price?: number | null;
  @IsOptional() @IsString() @MaxLength(100) coupon_code?: string | null;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'valid_until must be YYYY-MM-DD' }) valid_until?: string | null;
}

export class ReviewNoteDto {
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class SubmitClaimDto {
  @IsString() @Length(2, 150) contact_name: string;
  @Matches(/^\+?[0-9 ]{10,15}$/, { message: 'Enter a valid phone number' }) phone: string;
  @IsIn(['owner', 'manager', 'staff']) role: string;
  @IsOptional() @IsString() @MaxLength(1000) message?: string;
}
