export type AccountStatus = 'active' | 'suspended' | 'flagged';
export type VerificationStatus = 'unverified' | 'telegram_verified' | 'kyc_verified';
export type CampaignCategory = 'rewarded_ad' | 'cpa_offer' | 'sponsored_task';
export type CampaignStatus = 'active' | 'paused' | 'pending_review' | 'rejected' | 'completed';
export type ConversionStatus = 'pending' | 'approved' | 'rejected' | 'reversed';
export type WithdrawalStatus =
  | 'pending'
  | 'under_review'
  | 'approved'
  | 'processing'
  | 'paid'
  | 'failed'
  | 'cancelled';
export type LedgerTxType =
  | 'reward_pending'
  | 'reward_approved'
  | 'reward_rejected'
  | 'reward_reversed'
  | 'referral_commission'
  | 'withdrawal_reserved'
  | 'withdrawal_released'
  | 'withdrawal_paid';

export type AdminRole = 'super_admin' | 'finance_admin' | 'fraud_analyst' | 'moderator';

export interface UserProfile {
  uid: string;
  telegramUserId?: string;
  firstName: string;
  username?: string;
  country: string;
  language?: string;
  referralCode: string;
  referredByCode?: string;
  referredByUid?: string;
  accountStatus: AccountStatus;
  verificationStatus: VerificationStatus;
  legalAccepted: boolean;
  legalAcceptedAt?: unknown;
  deviceFingerprint?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UserSettings {
  uid: string;
  displayCurrency: string;
  language: string;
  earningsAlerts: boolean;
  withdrawalAlerts: boolean;
  updatedAt?: unknown;
}

export interface AdNetwork {
  id: string;
  name: string;
  providerKey: string;
  status: 'active' | 'sandbox' | 'disabled' | 'pending_verification';
  supportsPostback: boolean;
  supportsIncentivizedCash: boolean;
  dailyUserCap: number;
  placementId?: string;
  notes?: string;
  updatedAt?: unknown;
}

export interface Campaign {
  id: string;
  networkId: string;
  category: CampaignCategory;
  title: string;
  description: string;
  requiredAction: string;
  terms?: string;
  eligibleCountries: string[];
  payoutUsdCents: number;
  userRewardUsdCents: number;
  estimatedMinutes?: number;
  budgetUsdCents?: number;
  spentUsdCents?: number;
  status: CampaignStatus;
  advertiserUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AdEvent {
  id: string;
  userId: string;
  campaignId: string;
  networkId: string;
  placementId?: string;
  status: 'initiated' | 'verified' | 'rejected' | 'duplicate';
  rewardUsdCents: number;
  serverSignature: string;
  createdAt?: unknown;
}

export interface Conversion {
  id: string;
  userId: string;
  campaignId: string;
  networkId: string;
  clickReference: string;
  grossUsdCents: number;
  userRewardUsdCents: number;
  platformFeeUsdCents: number;
  status: ConversionStatus;
  serverSignature: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface WalletAccount {
  userId: string;
  pendingUsdCents: number;
  availableUsdCents: number;
  paidUsdCents: number;
  lifetimeUsdCents: number;
  currency: string;
  updatedAt?: unknown;
}

export interface WalletTransaction {
  id: string;
  reference: string;
  idempotencyKey: string;
  userId: string;
  txType: LedgerTxType;
  amountUsdCents: number;
  currency: string;
  status: 'pending' | 'completed' | 'reversed' | 'failed';
  source: string;
  serverSignature: string;
  createdAt?: unknown;
}

export interface Referral {
  id: string;
  referrerUid: string;
  referredUid: string;
  referredUsername?: string;
  referralCode: string;
  qualified: boolean;
  commissionRatePct: number;
  totalEarnedUsdCents: number;
  expiresAt?: unknown;
  createdAt?: unknown;
}

export interface ReferralReward {
  id: string;
  referralId: string;
  referrerUid: string;
  referredUid: string;
  conversionId: string;
  amountUsdCents: number;
  status: 'credited' | 'reversed';
  createdAt?: unknown;
}

export interface WithdrawalMethod {
  id: string;
  name: string;
  providerKey: string;
  countries: string[];
  minUsdCents: number;
  enabled: boolean;
  approvalNote?: string;
}

export interface WithdrawalRequest {
  id: string;
  userId: string;
  methodId: string;
  methodName: string;
  amountUsdCents: number;
  payoutDetails: string;
  country: string;
  status: WithdrawalStatus;
  adminNote?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PayoutRecord {
  id: string;
  withdrawalId: string;
  userId: string;
  providerKey: string;
  providerReference: string;
  amountUsdCents: number;
  status: 'paid' | 'failed';
  createdAt?: unknown;
}

export interface FraudFlag {
  id: string;
  userId: string;
  reason: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  status: 'open' | 'resolved' | 'dismissed';
  createdAt?: unknown;
}

export interface AdminUser {
  uid: string;
  email: string;
  role: AdminRole;
  createdAt?: unknown;
}

export interface AdminAuditLog {
  id: string;
  adminUid: string;
  adminEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  createdAt?: unknown;
}

export interface SupportTicket {
  id: string;
  userId: string;
  category: 'withdrawal' | 'conversion_dispute' | 'account' | 'general';
  subject: string;
  message: string;
  status: 'open' | 'in_progress' | 'resolved';
  adminReply?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PlatformConfig {
  id: string;
  minWithdrawalUsdCents: number;
  referralCommissionPct: number;
  referralWindowDays: number;
  userRevenueSharePct: number;
  manualPayoutMode: boolean;
  updatedAt?: unknown;
}

export interface CountryRule {
  code: string;
  name: string;
  eligible: boolean;
  displayCurrency: string;
  exchangeRateFromUsd: number;
}

export type RevenuePlatform = 'adsgram' | 'adsun';
export type RevenueTxStatus =
  | 'PENDING'
  | 'VERIFIED'
  | 'APPROVED'
  | 'SETTLED'
  | 'REJECTED'
  | 'REVERSED';

export interface UserRevenueTransaction {
  transactionId: string;
  platform: RevenuePlatform;
  telegramUserId: string;
  adReferenceId: string;
  campaignId?: string;
  pendingEstimatedUserUsdCents: number;
  grossRevenueUsdCents: number;
  feesAdjustmentsUsdCents: number;
  netApprovedRevenueUsdCents: number;
  userSharePctApplied: number;
  userAllocationUsdCents: number;
  earnflowAllocationUsdCents: number;
  status: RevenueTxStatus;
  rejectionOrReversalReason?: string;
  createdAt: string;
  verifiedAt?: string;
  approvalTimestamp?: string;
  settlementTimestamp?: string;
  reversedAt?: string;
}

export interface UserRevenueWithdrawal {
  withdrawalId: string;
  telegramUserId: string;
  amountUsdCents: number;
  methodName: string;
  payoutDetails: string;
  country: string;
  status: 'pending' | 'approved' | 'paid' | 'failed';
  note?: string;
  createdAt: string;
  updatedAt: string;
}

export interface UserRevenueSummary {
  config: {
    userSharePct: number;
    platformSharePct: number;
    minWithdrawalUsdCents: number;
    updatedAt: string;
  };
  account: {
    telegramUserId: string;
    pendingRewardsUsdCents: number;
    approvedRewardsUsdCents: number;
    availableWithdrawalUsdCents: number;
    totalLifetimeEarningsUsdCents: number;
    totalWithdrawnUsdCents: number;
    rejectedRewardsUsdCents: number;
    reversedAdjustmentsDueUsdCents: number;
  };
  byPlatform: {
    adsgram: { approvedUsdCents: number; pendingCount: number };
    adsun: { approvedUsdCents: number; pendingCount: number };
  };
  transactions: UserRevenueTransaction[];
  withdrawals: UserRevenueWithdrawal[];
}
