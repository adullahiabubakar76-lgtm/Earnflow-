import {
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  ...
  runTransaction,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { SUPPORTED_COUNTRIES } from '../lib/currency';
import type {
  AdEvent,
  AdNetwork,
  AdminAuditLog,
  AdminRole,
  AdminUser,
  Campaign,
  Conversion,
  CountryRule,
  FraudFlag,
  PlatformConfig,
  Referral,
  ReferralReward,
  SupportTicket,
  UserProfile,
  UserSettings,
  WalletAccount,
  WalletTransaction,
  WithdrawalMethod,
  WithdrawalRequest,
  WithdrawalStatus,
} from '../types/earnflow';

export const BOOTSTRAP_ADMIN_EMAIL = 'onwuchiegbe@gmail.com';

export const DEFAULT_PLATFORM_CONFIG: PlatformConfig = {
  id: 'global',
  minWithdrawalUsdCents: 500,
  referralCommissionPct: 5,
  referralWindowDays: 90,
  userRevenueSharePct: 50,
  manualPayoutMode: true,
};

export const DEFAULT_WITHDRAWAL_METHODS: WithdrawalMethod[] = [
  {
    id: 'ngn_bank_transfer',
    name: 'Naira (NGN) Nigeria Bank Transfer (3 Working Days)',
    providerKey: 'ngn_bank_transfer',
    countries: ['*'],
    minUsdCents: 500,
    enabled: true,
    approvalNote:
      'Direct Nigerian Naira (₦ NGN) bank transfer to any 10-digit NUBAN account. Payment takes 3 working days.',
  },
  {
    id: 'paystack_ng',
    name: 'Paystack Nigeria Bank Transfer',
    providerKey: 'paystack_ng',
    countries: ['NG'],
    minUsdCents: 500,
    enabled: true,
    approvalNote: 'Nigeria NUBAN settlement subject to Paystack business approval & regional availability.',
  },
  {
    id: 'manual_admin',
    name: 'Manual Operations Payout (Bank / Mobile Money / USDC)',
    providerKey: 'manual_admin',
    countries: ['US', 'GB', 'CA', 'DE', 'FR', 'NG', 'KE', 'GH', 'ZA', 'IN', 'BR'],
    minUsdCents: 500,
    enabled: true,
    approvalNote: 'Initial launch manual payout review mode. Processed after anti-fraud check.',
  },
];

function makeId(prefix: string): string {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  return `${prefix}_${rand}`;
}

function generateReferralCode(uid: string): string {
  return `EF${uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase()}`;
}

export function getDeviceFingerprint(): string {
  if (typeof navigator === 'undefined') return 'server';
  const raw = `${navigator.userAgent}|${navigator.language}|${screen?.width || 0}x${screen?.height || 0}`;
  let hash = 0;
  for (let i = 0; i < raw.length; i += 1) {
    hash = (hash * 31 + raw.charCodeAt(i)) | 0;
  }
  return `dev_${Math.abs(hash).toString(16)}`;
}

export async function checkIsAdmin(uid: string, email?: string | null): Promise<boolean> {
  if (email && email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL && auth.currentUser?.emailVerified) {
    return true;
  }
  try {
    const snap = await getDoc(doc(db, 'admins', uid));
    return snap.exists();
  } catch {
    return false;
  }
}

export async function ensureUserAccount(params: {
  uid: string;
  firstName: string;
  username?: string;
  country?: string;
  language?: string;
  telegramUserId?: string;
  referredByCode?: string;
}): Promise<{ profile: UserProfile; wallet: WalletAccount; settings: UserSettings }> {
  const profileRef = doc(db, 'profiles', params.uid);
  const walletRef = doc(db, 'wallets', params.uid);
  const settingsRef = doc(db, 'userSettings', params.uid);

  let existingProfile: UserProfile | null = null;
  try {
    const snap = await getDoc(profileRef);
    if (snap.exists()) existingProfile = snap.data() as UserProfile;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `profiles/${params.uid}`);
  }

  const country = existingProfile?.country || (params.country || 'US').toUpperCase();
  const matchedCurrency = SUPPORTED_COUNTRIES.find((c) => c.countryCode === country)?.code || 'USD';

  if (!existingProfile) {
    const newProfile: Record<string, unknown> = {
      uid: params.uid,
      firstName: params.firstName.slice(0, 100) || 'EarnFlow Member',
      country,
      language: (params.language || 'en').slice(0, 16),
      referralCode: generateReferralCode(params.uid),
      accountStatus: 'active',
      verificationStatus: params.telegramUserId ? 'telegram_verified' : 'unverified',
      legalAccepted: false,
      deviceFingerprint: getDeviceFingerprint(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (params.telegramUserId) newProfile.telegramUserId = params.telegramUserId.slice(0, 64);
    if (params.username) newProfile.username = params.username.slice(0, 100);
    if (params.referredByCode) newProfile.referredByCode = params.referredByCode.slice(0, 32);

    try {
      await setDoc(profileRef, newProfile);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `profiles/${params.uid}`);
    }
  } else if (params.telegramUserId && !existingProfile.telegramUserId) {
    try {
      await updateDoc(profileRef, {
        telegramUserId: params.telegramUserId.slice(0, 64),
        username: (params.username || existingProfile.username || '').slice(0, 100),
        verificationStatus: 'telegram_verified',
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `profiles/${params.uid}`);
    }
  }

  let wallet: WalletAccount | null = null;
  try {
    const wSnap = await getDoc(walletRef);
    if (wSnap.exists()) wallet = wSnap.data() as WalletAccount;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `wallets/${params.uid}`);
  }

  if (!wallet) {
    const initWallet = {
      userId: params.uid,
      pendingUsdCents: 0,
      availableUsdCents: 0,
      paidUsdCents: 0,
      lifetimeUsdCents: 0,
      currency: 'USD',
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(walletRef, initWallet);
      wallet = {
        userId: params.uid,
        pendingUsdCents: 0,
        availableUsdCents: 0,
        paidUsdCents: 0,
        lifetimeUsdCents: 0,
        currency: 'USD',
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `wallets/${params.uid}`);
    }
  }

  let settings: UserSettings | null = null;
  try {
    const sSnap = await getDoc(settingsRef);
    if (sSnap.exists()) settings = sSnap.data() as UserSettings;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `userSettings/${params.uid}`);
  }

  if (!settings) {
    const initSettings = {
      uid: params.uid,
      displayCurrency: matchedCurrency,
      language: (params.language || 'en').slice(0, 16),
      earningsAlerts: true,
      withdrawalAlerts: true,
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(settingsRef, initSettings);
      settings = {
        uid: params.uid,
        displayCurrency: matchedCurrency,
        language: (params.language || 'en').slice(0, 16),
        earningsAlerts: true,
        withdrawalAlerts: true,
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `userSettings/${params.uid}`);
    }
  }

  const finalProfileSnap = await getDoc(profileRef);
  return {
    profile: finalProfileSnap.data() as UserProfile,
    wallet: wallet!,
    settings: settings!,
  };
}

export async function updateProfileAndSettings(
  uid: string,
  updates: {
    country?: string;
    language?: string;
    displayCurrency?: string;
    earningsAlerts?: boolean;
    withdrawalAlerts?: boolean;
    legalAccepted?: boolean;
    telegramUserId?: string;
    username?: string;
    firstName?: string;
    verificationStatus?: UserProfile['verificationStatus'];
  }
) {
  const profileUpdates: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.country) profileUpdates.country = updates.country.toUpperCase().slice(0, 8);
  if (updates.language) profileUpdates.language = updates.language.slice(0, 16);
  if (updates.firstName) profileUpdates.firstName = updates.firstName.slice(0, 100);
  if (updates.username !== undefined) profileUpdates.username = updates.username.slice(0, 100);
  if (updates.telegramUserId) profileUpdates.telegramUserId = updates.telegramUserId.slice(0, 64);
  if (updates.verificationStatus) profileUpdates.verificationStatus = updates.verificationStatus;
  if (updates.legalAccepted) {
    profileUpdates.legalAccepted = true;
    profileUpdates.legalAcceptedAt = serverTimestamp();
  }

  try {
    await updateDoc(doc(db, 'profiles', uid), profileUpdates);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `profiles/${uid}`);
  }

  if (
    updates.displayCurrency ||
    updates.language ||
    updates.earningsAlerts !== undefined ||
    updates.withdrawalAlerts !== undefined
  ) {
    const sUpdates: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.displayCurrency) sUpdates.displayCurrency = updates.displayCurrency.slice(0, 8);
    if (updates.language) sUpdates.language = updates.language.slice(0, 16);
    if (updates.earningsAlerts !== undefined) sUpdates.earningsAlerts = updates.earningsAlerts;
    if (updates.withdrawalAlerts !== undefined) sUpdates.withdrawalAlerts = updates.withdrawalAlerts;
    try {
      await updateDoc(doc(db, 'userSettings', uid), sUpdates);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `userSettings/${uid}`);
    }
  }
}

export async function loadUserDashboardData(uid: string) {
  try {
    const [txSnap, convSnap, refSnap, wdSnap, ticketSnap, campaignSnap, configSnap, methodsSnap, countrySnap] =
      await Promise.all([
        getDocs(
          query(
            collection(db, 'walletTransactions'),
            where('userId', '==', uid),
            orderBy('createdAt', 'desc'),
            limit(50)
          )
        ),
        getDocs(
          query(
            collection(db, 'conversions'),
            where('userId', '==', uid),
            orderBy('createdAt', 'desc'),
            limit(30)
          )
        ),
        getDocs(
          query(
            collection(db, 'referrals'),
            where('referrerUid', '==', uid),
            orderBy('createdAt', 'desc'),
            limit(50)
          )
        ),
        getDocs(
          query(
            collection(db, 'withdrawalRequests'),
            where('userId', '==', uid),
            orderBy('createdAt', 'desc'),
            limit(30)
          )
        ),
        getDocs(
          query(
            collection(db, 'supportTickets'),
            where('userId', '==', uid),
            orderBy('createdAt', 'desc'),
            limit(20)
          )
        ),
        getDocs(query(collection(db, 'campaigns'), limit(50))),
        getDoc(doc(db, 'platformConfig', 'global')),
        getDocs(query(collection(db, 'withdrawalMethods'), limit(20))),
        getDocs(query(collection(db, 'countryRules'), limit(50))),
      ]);

    const transactions = txSnap.docs.map((d) => d.data() as WalletTransaction);
    const conversions = convSnap.docs.map((d) => d.data() as Conversion);
    const referrals = refSnap.docs.map((d) => d.data() as Referral);
    const withdrawals = wdSnap.docs.map((d) => d.data() as WithdrawalRequest);
    const tickets = ticketSnap.docs.map((d) => d.data() as SupportTicket);
    const firestoreCampaigns = campaignSnap.docs.map((d) => d.data() as Campaign);
    const platformConfig = configSnap.exists()
      ? (configSnap.data() as PlatformConfig)
      : DEFAULT_PLATFORM_CONFIG;
    const firestoreMethods = methodsSnap.docs.map((d) => d.data() as WithdrawalMethod);
    const withdrawalMethods = methodsSnap.empty
      ? DEFAULT_WITHDRAWAL_METHODS
      : [
          ...firestoreMethods,
          ...DEFAULT_WITHDRAWAL_METHODS.filter(
            (def) => !firestoreMethods.some((fm) => fm.id === def.id)
          ),
        ];
    const countryRules = countrySnap.empty
      ? SUPPORTED_COUNTRIES.map((c) => ({
          code: c.countryCode,
          name: c.countryName,
          eligible: true,
          displayCurrency: c.code,
          exchangeRateFromUsd: c.rateFromUsd,
        }))
      : countrySnap.docs.map((d) => d.data() as CountryRule);

    return {
      transactions,
      conversions,
      referrals,
      withdrawals,
      tickets,
      firestoreCampaigns,
      platformConfig,
      withdrawalMethods,
      countryRules,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'dashboard');
  }
}

export async function recordPendingRewardEvent(params: {
  uid: string;
  eventId: string;
  campaignId: string;
  campaignTitle: string;
  networkId: string;
  placementId?: string;
  grossUsdCents: number;
  userRewardUsdCents: number;
  serverSignature: string;
  kind: 'rewarded_ad' | 'cpa_offer';
  clickReference?: string;
}) {
  const batch = writeBatch(db);
  const txId = makeId('tx');
  const now = serverTimestamp();

  if (params.kind === 'rewarded_ad') {
    const adEventRef = doc(db, 'adEvents', params.eventId);
    const eventDoc: Record<string, unknown> = {
      id: params.eventId,
      userId: params.uid,
      campaignId: params.campaignId,
      networkId: params.networkId,
      status: 'verified',
      rewardUsdCents: params.userRewardUsdCents,
      serverSignature: params.serverSignature,
      createdAt: now,
    };
    if (params.placementId) eventDoc.placementId = params.placementId;
    batch.set(adEventRef, eventDoc);
  }

  const conversionId = makeId('cnv');
  const conversionRef = doc(db, 'conversions', conversionId);
  batch.set(conversionRef, {
    id: conversionId,
    userId: params.uid,
    campaignId: params.campaignId,
    networkId: params.networkId,
    clickReference: params.clickReference || params.eventId,
    grossUsdCents: params.grossUsdCents,
    userRewardUsdCents: params.userRewardUsdCents,
    platformFeeUsdCents: Math.max(0, params.grossUsdCents - params.userRewardUsdCents),
    status: 'pending',
    serverSignature: params.serverSignature,
    createdAt: now,
    updatedAt: now,
  });

  const txRef = doc(db, 'walletTransactions', txId);
  batch.set(txRef, {
    id: txId,
    reference: params.clickReference || params.eventId,
    idempotencyKey: `idem_${params.eventId}`,
    userId: params.uid,
    txType: 'reward_pending',
    amountUsdCents: params.userRewardUsdCents,
    currency: 'USD',
    status: 'pending',
    source: `${params.networkId}: ${params.campaignTitle}`.slice(0, 160),
    serverSignature: params.serverSignature,
    createdAt: now,
  });

  const walletRef = doc(db, 'wallets', params.uid);
  batch.update(walletRef, {
    pendingUsdCents: increment(params.userRewardUsdCents),
    lifetimeUsdCents: increment(params.userRewardUsdCents),
    updatedAt: now,
  });

  try {
    await batch.commit();
    return { conversionId, txId };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'conversions/walletTransactions');
  }
}

export async function submitSponsoredTask(params: {
  uid: string;
  title: string;
  description: string;
  requiredAction: string;
  terms: string;
  eligibleCountries: string[];
  payoutUsdCents: number;
  userRewardUsdCents: number;
  budgetUsdCents: number;
  estimatedMinutes: number;
}) {
  const id = makeId('cmp');
  try {
    await setDoc(doc(db, 'campaigns', id), {
      id,
      networkId: 'sponsored_direct',
      category: 'sponsored_task',
      title: params.title.slice(0, 160),
      description: params.description.slice(0, 1000),
      requiredAction: params.requiredAction.slice(0, 300),
      terms: params.terms.slice(0, 1000),
      eligibleCountries: params.eligibleCountries.slice(0, 30),
      payoutUsdCents: params.payoutUsdCents,
      userRewardUsdCents: params.userRewardUsdCents,
      estimatedMinutes: params.estimatedMinutes,
      budgetUsdCents: params.budgetUsdCents,
      spentUsdCents: 0,
      status: 'pending_review',
      advertiserUid: params.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `campaigns/${id}`);
  }
}

export async function createWithdrawalRequest(params: {
  uid: string;
  methodId: string;
  methodName: string;
  amountUsdCents: number;
  payoutDetails: string;
  country: string;
  serverSignature: string;
}) {
  const requestId = makeId('wdr');
  const txId = makeId('tx');
  const batch = writeBatch(db);
  const now = serverTimestamp();

  batch.set(doc(db, 'withdrawalRequests', requestId), {
    id: requestId,
    userId: params.uid,
    methodId: params.methodId,
    methodName: params.methodName.slice(0, 80),
    amountUsdCents: params.amountUsdCents,
    payoutDetails: params.payoutDetails.slice(0, 300),
    country: params.country.toUpperCase().slice(0, 8),
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  });

  batch.set(doc(db, 'walletTransactions', txId), {
    id: txId,
    reference: requestId,
    idempotencyKey: `wdr_res_${requestId}`,
    userId: params.uid,
    txType: 'withdrawal_reserved',
    amountUsdCents: params.amountUsdCents,
    currency: 'USD',
    status: 'completed',
    source: `Withdrawal Reserved (${params.methodName})`.slice(0, 160),
    serverSignature: params.serverSignature,
    createdAt: now,
  });

  batch.update(doc(db, 'wallets', params.uid), {
    availableUsdCents: increment(-params.amountUsdCents),
    updatedAt: now,
  });

  try {
    await batch.commit();
    return requestId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `withdrawalRequests/${requestId}`);
  }
}

export async function cancelPendingWithdrawal(requestId: string) {
  try {
    await updateDoc(doc(db, 'withdrawalRequests', requestId), {
      status: 'cancelled',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `withdrawalRequests/${requestId}`);
  }
}

export async function submitSupportTicket(params: {
  uid: string;
  category: SupportTicket['category'];
  subject: string;
  message: string;
}) {
  const id = makeId('tkt');
  try {
    await setDoc(doc(db, 'supportTickets', id), {
      id,
      userId: params.uid,
      category: params.category,
      subject: params.subject.slice(0, 160),
      message: params.message.slice(0, 2000),
      status: 'open',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `supportTickets/${id}`);
  }
}

export async function attributeReferral(params: {
  referredUid: string;
  referredUsername?: string;
  referrerUid: string;
  referralCode: string;
  commissionRatePct: number;
  windowDays: number;
}) {
  if (params.referredUid === params.referrerUid) {
    throw new Error('Self-referrals are strictly prohibited.');
  }
  const id = `ref_${params.referredUid}`;
  const expiresAt = Timestamp.fromMillis(Date.now() + params.windowDays * 86400 * 1000);
  try {
    await setDoc(doc(db, 'referrals', id), {
      id,
      referrerUid: params.referrerUid,
      referredUid: params.referredUid,
      referredUsername: (params.referredUsername || 'Telegram User').slice(0, 100),
      referralCode: params.referralCode.slice(0, 32),
      qualified: false,
      commissionRatePct: params.commissionRatePct,
      totalEarnedUsdCents: 0,
      expiresAt,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `referrals/${id}`);
  }
}

// ============================================================================
// ADMIN OPERATIONS (Requires verified admin email or /admins/{uid} record)
// ============================================================================

async function appendAuditLog(params: {
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
}) {
  const user = auth.currentUser;
  if (!user) return;
  const logId = makeId('aud');
  try {
    await setDoc(doc(db, 'adminAuditLogs', logId), {
      id: logId,
      adminUid: user.uid,
      adminEmail: user.email || 'admin@earnflow',
      action: params.action.slice(0, 120),
      targetType: params.targetType.slice(0, 64),
      targetId: params.targetId.slice(0, 128),
      summary: params.summary.slice(0, 400),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `adminAuditLogs/${logId}`);
  }
}

export async function adminBootstrapDefaults() {
  const batch = writeBatch(db);
  const now = serverTimestamp();

  batch.set(doc(db, 'platformConfig', 'global'), {
    id: 'global',
    minWithdrawalUsdCents: 500,
    referralCommissionPct: 5,
    referralWindowDays: 90,
    userRevenueSharePct: 50,
    manualPayoutMode: true,
    updatedAt: now,
  });

  batch.set(doc(db, 'adNetworks', 'adsun'), {
    id: 'adsun',
    name: 'Adsun Rewarded Network',
    providerKey: 'adsun',
    status: 'sandbox',
    supportsPostback: true,
    supportsIncentivizedCash: true,
    dailyUserCap: 25,
    placementId: 'adsun_main_rewarded',
    notes: 'Initial rewarded ad provider adapter. Runs in sandbox until live credentials are added.',
    updatedAt: now,
  });

  batch.set(doc(db, 'adNetworks', 'adsgram'), {
    id: 'adsgram',
    name: 'AdsGram Telegram Ads',
    providerKey: 'adsgram',
    status: 'pending_verification',
    supportsPostback: true,
    supportsIncentivizedCash: true,
    dailyUserCap: 0,
    notes: 'Prepared adapter — activate only after production availability & publisher approval.',
    updatedAt: now,
  });

  batch.set(doc(db, 'adNetworks', 'sandbox_cpa'), {
    id: 'sandbox_cpa',
    name: 'Incentivized CPA Sandbox',
    providerKey: 'sandbox_cpa',
    status: 'sandbox',
    supportsPostback: true,
    supportsIncentivizedCash: true,
    dailyUserCap: 15,
    notes: 'Development & testing CPA offerwall adapter.',
    updatedAt: now,
  });

  for (const m of DEFAULT_WITHDRAWAL_METHODS) {
    batch.set(doc(db, 'withdrawalMethods', m.id), m);
  }

  for (const c of SUPPORTED_COUNTRIES) {
    batch.set(doc(db, 'countryRules', c.countryCode), {
      code: c.countryCode,
      name: c.countryName,
      eligible: true,
      displayCurrency: c.code,
      exchangeRateFromUsd: c.rateFromUsd,
    });
  }

  try {
    await batch.commit();
    await appendAuditLog({
      action: 'BOOTSTRAP_PLATFORM_CONFIG',
      targetType: 'platformConfig',
      targetId: 'global',
      summary: 'Initialized default ad network adapters, country rules, and withdrawal methods.',
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'platformConfig/global');
  }
}

export async function loadAdminConsoleData() {
  try {
    const [
      profilesSnap,
      campaignsSnap,
      networksSnap,
      conversionsSnap,
      txSnap,
      withdrawalsSnap,
      referralsSnap,
      countriesSnap,
      flagsSnap,
      ticketsSnap,
      adminsSnap,
      auditSnap,
      configSnap,
    ] = await Promise.all([
      getDocs(query(collection(db, 'profiles'), limit(100))),
      getDocs(query(collection(db, 'campaigns'), limit(100))),
      getDocs(query(collection(db, 'adNetworks'), limit(20))),
      getDocs(query(collection(db, 'conversions'), orderBy('createdAt', 'desc'), limit(100))),
      getDocs(query(collection(db, 'walletTransactions'), orderBy('createdAt', 'desc'), limit(100))),
      getDocs(query(collection(db, 'withdrawalRequests'), orderBy('createdAt', 'desc'), limit(100))),
      getDocs(query(collection(db, 'referrals'), limit(100))),
      getDocs(query(collection(db, 'countryRules'), limit(50))),
      getDocs(query(collection(db, 'fraudFlags'), orderBy('createdAt', 'desc'), limit(50))),
      getDocs(query(collection(db, 'supportTickets'), orderBy('createdAt', 'desc'), limit(50))),
      getDocs(query(collection(db, 'admins'), limit(30))),
      getDocs(query(collection(db, 'adminAuditLogs'), orderBy('createdAt', 'desc'), limit(100))),
      getDoc(doc(db, 'platformConfig', 'global')),
    ]);

    return {
      profiles: profilesSnap.docs.map((d) => d.data() as UserProfile),
      campaigns: campaignsSnap.docs.map((d) => d.data() as Campaign),
      adNetworks: networksSnap.docs.map((d) => d.data() as AdNetwork),
      conversions: conversionsSnap.docs.map((d) => d.data() as Conversion),
      transactions: txSnap.docs.map((d) => d.data() as WalletTransaction),
      withdrawals: withdrawalsSnap.docs.map((d) => d.data() as WithdrawalRequest),
      referrals: referralsSnap.docs.map((d) => d.data() as Referral),
      countryRules: countriesSnap.docs.map((d) => d.data() as CountryRule),
      fraudFlags: flagsSnap.docs.map((d) => d.data() as FraudFlag),
      tickets: ticketsSnap.docs.map((d) => d.data() as SupportTicket),
      admins: adminsSnap.docs.map((d) => d.data() as AdminUser),
      auditLogs: auditSnap.docs.map((d) => d.data() as AdminAuditLog),
      platformConfig: configSnap.exists()
        ? (configSnap.data() as PlatformConfig)
        : DEFAULT_PLATFORM_CONFIG,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'admin');
  }
}

export async function adminDecideConversion(
  conversion: Conversion,
  decision: 'approved' | 'rejected' | 'reversed',
  referralConfig: { commissionPct: number }
) {
  const batch = writeBatch(db);
  const now = serverTimestamp();
  const txId = makeId('tx');

  batch.update(doc(db, 'conversions', conversion.id), {
    status: decision,
    updatedAt: now,
  });

  if (decision === 'approved' && conversion.status === 'pending') {
    batch.update(doc(db, 'wallets', conversion.userId), {
      pendingUsdCents: increment(-conversion.userRewardUsdCents),
      availableUsdCents: increment(conversion.userRewardUsdCents),
      updatedAt: now,
    });
    batch.set(doc(db, 'walletTransactions', txId), {
      id: txId,
      reference: conversion.clickReference,
      idempotencyKey: `appr_${conversion.id}`,
      userId: conversion.userId,
      txType: 'reward_approved',
      amountUsdCents: conversion.userRewardUsdCents,
      currency: 'USD',
      status: 'completed',
      source: `Approved Conversion (${conversion.campaignId})`.slice(0, 160),
      serverSignature: conversion.serverSignature,
      createdAt: now,
    });

    // Check if referred user has an active referral
    const refSnap = await getDoc(doc(db, 'referrals', `ref_${conversion.userId}`));
    if (refSnap.exists()) {
      const refData = refSnap.data() as Referral;
      const commissionCents = Math.floor(
        (conversion.platformFeeUsdCents * (refData.commissionRatePct || referralConfig.commissionPct)) / 100
      );
      if (commissionCents > 0) {
        const refTxId = makeId('tx');
        const refRewardId = makeId('rrw');
        batch.update(doc(db, 'referrals', refData.id), {
          qualified: true,
          totalEarnedUsdCents: increment(commissionCents),
        });
        batch.set(doc(db, 'referralRewards', refRewardId), {
          id: refRewardId,
          referralId: refData.id,
          referrerUid: refData.referrerUid,
          referredUid: conversion.userId,
          conversionId: conversion.id,
          amountUsdCents: commissionCents,
          status: 'credited',
          createdAt: now,
        });
        batch.update(doc(db, 'wallets', refData.referrerUid), {
          availableUsdCents: increment(commissionCents),
          lifetimeUsdCents: increment(commissionCents),
          updatedAt: now,
        });
        batch.set(doc(db, 'walletTransactions', refTxId), {
          id: refTxId,
          reference: refRewardId,
          idempotencyKey: `refcomm_${conversion.id}`,
          userId: refData.referrerUid,
          txType: 'referral_commission',
          amountUsdCents: commissionCents,
          currency: 'USD',
          status: 'completed',
          source: `Referral Commission (${refData.commissionRatePct}% net)`.slice(0, 160),
          serverSignature: conversion.serverSignature,
          createdAt: now,
        });
      }
    }
  } else if (decision === 'rejected' && conversion.status === 'pending') {
    batch.update(doc(db, 'wallets', conversion.userId), {
      pendingUsdCents: increment(-conversion.userRewardUsdCents),
      lifetimeUsdCents: increment(-conversion.userRewardUsdCents),
      updatedAt: now,
    });
    batch.set(doc(db, 'walletTransactions', txId), {
      id: txId,
      reference: conversion.clickReference,
      idempotencyKey: `rej_${conversion.id}`,
      userId: conversion.userId,
      txType: 'reward_rejected',
      amountUsdCents: conversion.userRewardUsdCents,
      currency: 'USD',
      status: 'failed',
      source: `Rejected Conversion (${conversion.campaignId})`.slice(0, 160),
      serverSignature: conversion.serverSignature,
      createdAt: now,
    });
  } else if (decision === 'reversed' && conversion.status === 'approved') {
    batch.update(doc(db, 'wallets', conversion.userId), {
      availableUsdCents: increment(-conversion.userRewardUsdCents),
      lifetimeUsdCents: increment(-conversion.userRewardUsdCents),
      updatedAt: now,
    });
    batch.set(doc(db, 'walletTransactions', txId), {
      id: txId,
      reference: conversion.clickReference,
      idempotencyKey: `rev_${conversion.id}`,
      userId: conversion.userId,
      txType: 'reward_reversed',
      amountUsdCents: conversion.userRewardUsdCents,
      currency: 'USD',
      status: 'reversed',
      source: `Reversed Conversion (${conversion.campaignId})`.slice(0, 160),
      serverSignature: conversion.serverSignature,
      createdAt: now,
    });
  }

  try {
    await batch.commit();
    await appendAuditLog({
      action: `CONVERSION_${decision.toUpperCase()}`,
      targetType: 'conversion',
      targetId: conversion.id,
      summary: `Marked conversion ${conversion.id} (${conversion.clickReference}) as ${decision}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `conversions/${conversion.id}`);
  }
}

export async function adminUpdateWithdrawalStatus(
  withdrawal: WithdrawalRequest,
  nextStatus: WithdrawalStatus,
  options?: { adminNote?: string; providerReference?: string }
) {
  const batch = writeBatch(db);
  const now = serverTimestamp();

  const updates: Record<string, unknown> = {
    status: nextStatus,
    updatedAt: now,
  };
  if (options?.adminNote) updates.adminNote = options.adminNote.slice(0, 300);

  batch.update(doc(db, 'withdrawalRequests', withdrawal.id), updates);

  if (nextStatus === 'paid') {
    const txId = makeId('tx');
    const payoutId = makeId('pay');
    batch.update(doc(db, 'wallets', withdrawal.userId), {
      paidUsdCents: increment(withdrawal.amountUsdCents),
      updatedAt: now,
    });
    batch.set(doc(db, 'walletTransactions', txId), {
      id: txId,
      reference: options?.providerReference || withdrawal.id,
      idempotencyKey: `paid_${withdrawal.id}`,
      userId: withdrawal.userId,
      txType: 'withdrawal_paid',
      amountUsdCents: withdrawal.amountUsdCents,
      currency: 'USD',
      status: 'completed',
      source: `Payout Settled (${withdrawal.methodName})`.slice(0, 160),
      serverSignature: `settled_${withdrawal.id}`.padEnd(20, '0'),
      createdAt: now,
    });
    batch.set(doc(db, 'payoutRecords', payoutId), {
      id: payoutId,
      withdrawalId: withdrawal.id,
      userId: withdrawal.userId,
      providerKey: withdrawal.methodId,
      providerReference: options?.providerReference || `MANUAL_${withdrawal.id}`,
      amountUsdCents: withdrawal.amountUsdCents,
      status: 'paid',
      createdAt: now,
    });
  } else if (nextStatus === 'failed' || nextStatus === 'cancelled') {
    const txId = makeId('tx');
    batch.update(doc(db, 'wallets', withdrawal.userId), {
      availableUsdCents: increment(withdrawal.amountUsdCents),
      updatedAt: now,
    });
    batch.set(doc(db, 'walletTransactions', txId), {
      id: txId,
      reference: withdrawal.id,
      idempotencyKey: `rel_${withdrawal.id}_${nextStatus}`,
      userId: withdrawal.userId,
      txType: 'withdrawal_released',
      amountUsdCents: withdrawal.amountUsdCents,
      currency: 'USD',
      status: 'completed',
      source: `Funds Released (${nextStatus})`.slice(0, 160),
      serverSignature: `release_${withdrawal.id}`.padEnd(20, '0'),
      createdAt: now,
    });
  }

  try {
    await batch.commit();
    await appendAuditLog({
      action: `WITHDRAWAL_${nextStatus.toUpperCase()}`,
      targetType: 'withdrawalRequest',
      targetId: withdrawal.id,
      summary: `Updated withdrawal ${withdrawal.id} to ${nextStatus}.${options?.providerReference ? ` Ref: ${options.providerReference}` : ''}`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `withdrawalRequests/${withdrawal.id}`);
  }
}

export async function adminUpdateUserStatus(
  uid: string,
  accountStatus: UserProfile['accountStatus']
) {
  try {
    await updateDoc(doc(db, 'profiles', uid), {
      accountStatus,
      updatedAt: serverTimestamp(),
    });
    await appendAuditLog({
      action: 'UPDATE_USER_STATUS',
      targetType: 'profile',
      targetId: uid,
      summary: `Set user ${uid} accountStatus to ${accountStatus}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `profiles/${uid}`);
  }
}

export async function adminUpdateCampaignStatus(
  campaignId: string,
  status: Campaign['status']
) {
  try {
    await updateDoc(doc(db, 'campaigns', campaignId), {
      status,
      updatedAt: serverTimestamp(),
    });
    await appendAuditLog({
      action: 'MODERATE_CAMPAIGN',
      targetType: 'campaign',
      targetId: campaignId,
      summary: `Set campaign ${campaignId} status to ${status}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `campaigns/${campaignId}`);
  }
}

export async function adminUpdateAdNetwork(network: AdNetwork) {
  try {
    await setDoc(doc(db, 'adNetworks', network.id), {
      ...network,
      updatedAt: serverTimestamp(),
    });
    await appendAuditLog({
      action: 'UPDATE_AD_NETWORK',
      targetType: 'adNetwork',
      targetId: network.id,
      summary: `Updated ad network ${network.name} (${network.status}, cap ${network.dailyUserCap}/day).`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `adNetworks/${network.id}`);
  }
}

export async function adminCreateFraudFlag(params: {
  userId: string;
  reason: string;
  severity: FraudFlag['severity'];
}) {
  const id = makeId('frd');
  try {
    await setDoc(doc(db, 'fraudFlags', id), {
      id,
      userId: params.userId,
      reason: params.reason.slice(0, 240),
      severity: params.severity,
      status: 'open',
      createdAt: serverTimestamp(),
    });
    await appendAuditLog({
      action: 'CREATE_FRAUD_FLAG',
      targetType: 'fraudFlag',
      targetId: id,
      summary: `Flagged user ${params.userId} (${params.severity}): ${params.reason}`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `fraudFlags/${id}`);
  }
}

export async function adminResolveFraudFlag(flagId: string, status: FraudFlag['status']) {
  try {
    await updateDoc(doc(db, 'fraudFlags', flagId), { status });
    await appendAuditLog({
      action: 'RESOLVE_FRAUD_FLAG',
      targetType: 'fraudFlag',
      targetId: flagId,
      summary: `Marked fraud flag ${flagId} as ${status}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `fraudFlags/${flagId}`);
  }
}

export async function adminUpdateCountryRule(rule: CountryRule) {
  try {
    await setDoc(doc(db, 'countryRules', rule.code), rule);
    await appendAuditLog({
      action: 'UPDATE_COUNTRY_RULE',
      targetType: 'countryRule',
      targetId: rule.code,
      summary: `${rule.name} (${rule.code}) eligible=${rule.eligible}, currency=${rule.displayCurrency}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `countryRules/${rule.code}`);
  }
}

export async function adminSavePlatformConfig(config: PlatformConfig) {
  try {
    await setDoc(doc(db, 'platformConfig', 'global'), {
      ...config,
      id: 'global',
      updatedAt: serverTimestamp(),
    });
    await appendAuditLog({
      action: 'UPDATE_PLATFORM_CONFIG',
      targetType: 'platformConfig',
      targetId: 'global',
      summary: `Min withdrawal $${(config.minWithdrawalUsdCents / 100).toFixed(2)}, Referral ${config.referralCommissionPct}%/${config.referralWindowDays}d, Share ${config.userRevenueSharePct}%.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'platformConfig/global');
  }
}

export async function adminReplySupportTicket(
  ticketId: string,
  status: SupportTicket['status'],
  adminReply: string
) {
  try {
    await updateDoc(doc(db, 'supportTickets', ticketId), {
      status,
      adminReply: adminReply.slice(0, 2000),
      updatedAt: serverTimestamp(),
    });
    await appendAuditLog({
      action: 'UPDATE_SUPPORT_TICKET',
      targetType: 'supportTicket',
      targetId: ticketId,
      summary: `Updated ticket ${ticketId} to ${status}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `supportTickets/${ticketId}`);
  }
}

export async function adminAssignRole(uid: string, email: string, role: AdminRole) {
  try {
    await setDoc(doc(db, 'admins', uid), {
      uid: uid.slice(0, 128),
      email: email.slice(0, 160),
      role,
      createdAt: serverTimestamp(),
    });
    await appendAuditLog({
      action: 'ASSIGN_ADMIN_ROLE',
      targetType: 'admin',
      targetId: uid,
      summary: `Assigned role ${role} to ${email}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `admins/${uid}`);
  }
}
