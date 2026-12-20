import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithCustomToken,
  signOut,
  type User,
} from 'firebase/auth';
import { Home, Coins, Users, Wallet, UserCheck, ShieldCheck, ArrowRight } from 'lucide-react';
import { auth, googleAuthProvider } from './lib/firebase';
import { initTelegramMiniApp } from './lib/telegram';
import {
  checkIsAdmin,
  DEFAULT_PLATFORM_CONFIG,
  DEFAULT_WITHDRAWAL_METHODS,
  ensureUserAccount,
  loadUserDashboardData,
  updateProfileAndSettings,
} from './services/earnflowStore';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HomeDashboard } from './components/HomeDashboard';
import { EarnHub } from './components/EarnHub';
import { ReferralsView } from './components/ReferralsView';
import { WalletView } from './components/WalletView';
import { ProfileView } from './components/ProfileView';
import { AdminDashboard } from './components/AdminDashboard';
import { AdminPasscodeModal } from './components/AdminPasscodeModal';
import { LegalModal } from './components/LegalModal';
import type {
  Campaign,
  CountryRule,
  PlatformConfig,
  Referral,
  SupportTicket,
  UserProfile,
  UserRevenueSummary,
  UserSettings,
  WalletAccount,
  WalletTransaction,
  WithdrawalMethod,
  WithdrawalRequest,
} from './types/earnflow';

type NavTab = 'home' | 'earn' | 'referrals' | 'wallet' | 'profile';

function EarnFlowApp() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminView, setAdminView] = useState(false);
  const [adminSessionToken, setAdminSessionToken] = useState<string | null>(null);
  const [passcodeModalOpen, setPasscodeModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [legalOpen, setLegalOpen] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [wallet, setWallet] = useState<WalletAccount | null>(null);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [referrals, setReferrals] = useState<Referral[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRequest[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [sponsoredCampaigns, setSponsoredCampaigns] = useState<Campaign[]>([]);
  const [adapterCampaigns, setAdapterCampaigns] = useState<Campaign[]>([]);
  const [platformConfig, setPlatformConfig] = useState<PlatformConfig>(DEFAULT_PLATFORM_CONFIG);
  const [withdrawalMethods, setWithdrawalMethods] = useState<WithdrawalMethod[]>(DEFAULT_WITHDRAWAL_METHODS);
  const [countryRules, setCountryRules] = useState<CountryRule[]>([]);
  const [revenueSummary, setRevenueSummary] = useState<UserRevenueSummary | null>(null);

  const loadAll = useCallback(async (firebaseUser: User) => {
    setLoadingData(true);
    try {
      const tg = initTelegramMiniApp();
      let verifiedTgId: string | undefined;
      let verifiedTgFirstName: string | undefined;
      let verifiedTgUsername: string | undefined;

      
      if (tg.initData) {
        try {
          const existingIdToken = await firebaseUser.getIdToken();

          const tgRes = await fetch('/api/auth/telegram', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${existingIdToken}`,
            },
            body: JSON.stringify({ initData: tg.initData }),
          });

          if (tgRes.ok) {
            const tgData = await tgRes.json();
            verifiedTgId = String(tgData.user.id);
            verifiedTgFirstName = tgData.user.first_name;
            verifiedTgUsername = tgData.user.username;
          }
        } catch {
          // Non-blocking fallback
        }
      }
    
  

      const [account, adminFlag] = await Promise.all([
        ensureUserAccount({
          uid: firebaseUser.uid,
          firstName: verifiedTgFirstName || firebaseUser.displayName || 'EarnFlow Member',
          username: verifiedTgUsername,
          telegramUserId: verifiedTgId,
          referredByCode: tg.startParam,
        }),
        checkIsAdmin(firebaseUser.uid, firebaseUser.email),
      ]);

      setProfile(account.profile);
      setWallet(account.wallet);
      setSettings(account.settings);
      setIsAdmin(adminFlag);

      const idToken = await firebaseUser.getIdToken().catch(() => null);
      const tgidForRevenue = account.profile.telegramUserId || firebaseUser.uid;
      if (idToken) {
        void fetch('/api/supabase/sync-profile', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            telegramUserId: account.profile.telegramUserId,
            firstName: account.profile.firstName,
            username: account.profile.username,
            country: account.profile.country,
            language: account.profile.language,
            referralCode: account.profile.referralCode,
            accountStatus: account.profile.accountStatus,
            verificationStatus: account.profile.verificationStatus,
            legalAccepted: account.profile.legalAccepted,
          }),
        }).catch(() => null);
      }
      const [dash, cmpRes, revRes] = await Promise.all([
        loadUserDashboardData(firebaseUser.uid),
        fetch(`/api/ad-networks/campaigns?country=${encodeURIComponent(account.profile.country)}`),
        idToken
          ? fetch(`/api/revenue/user/summary?tgid=${encodeURIComponent(tgidForRevenue)}`, {
              headers: { Authorization: `Bearer ${idToken}` },
            }).catch(() => null)
          : Promise.resolve(null),
      ]);

      setTransactions(dash.transactions);
      setReferrals(dash.referrals);
      setWithdrawals(dash.withdrawals);
      setTickets(dash.tickets);
      setSponsoredCampaigns(dash.firestoreCampaigns);
      setPlatformConfig(dash.platformConfig);
      setWithdrawalMethods(dash.withdrawalMethods);
      setCountryRules(dash.countryRules);

      if (cmpRes.ok) {
        const cmpJson = await cmpRes.json();
        setAdapterCampaigns(cmpJson.campaigns || []);
      }
      if (revRes && revRes.ok) {
        const revJson = (await revRes.json()) as UserRevenueSummary;
        setRevenueSummary(revJson);
      }
        } catch (err) {
      console.error('Earnflow dashboard loading failed:', err);

      setAuthError(
        err instanceof Error
          ? err.message
          : 'Unable to load your dashboard. Please try again.'
      );
    } finally {
      setLoadingData(false);
    }
    
  }, []);

  
const telegramAutoLoginAttempted = useRef(false);

useEffect(() => {
  const unsub = onAuthStateChanged(auth, async (u) => {
    setUser(u);

    if (u) {
      setAuthReady(true);
      await loadAll(u);
      return;
    }

    setProfile(null);
    setWallet(null);
    setIsAdmin(false);
    setAdminSessionToken(null);
    setAdminView(false);
    setPasscodeModalOpen(false);

    const tg = initTelegramMiniApp();

    if (tg.initData && !telegramAutoLoginAttempted.current) {
      telegramAutoLoginAttempted.current = true;

      try {
        const tgRes = await fetch('/api/auth/telegram', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ initData: tg.initData }),
        });

        const tgData = await tgRes.json();

        if (!tgRes.ok || !tgData.customToken) {
          throw new Error(
            tgData.error || 'Telegram automatic login failed.'
          );
        }

        await signInWithCustomToken(auth, tgData.customToken);
        return;
      } catch (err) {
        setAuthError(
          err instanceof Error
            ? err.message
            : 'Telegram automatic login failed.'
        );
      }
    }

    setAuthReady(true);
  });

  return unsub;
}, [loadAll]);
  
const handleOpenAdminRequest = () => {
    if (adminView) {
      setAdminView(false);
      return;
    }
    if (adminSessionToken) {
      setAdminView(true);
    } else {
      setPasscodeModalOpen(true);
    }
  };

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in cancelled or blocked.');
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <p className="text-sm font-medium text-slate-600">Initializing EarnFlow...</p>
      </div>
    );
  }

  if (!user || !profile || !wallet || !settings) {
    return (
      <div className="min-h-screen bg-[#0A1628] text-white flex flex-col justify-between">
        <header className="max-w-6xl w-full mx-auto px-6 py-5 flex items-center justify-between gap-8 border-b border-white/10">
          <span className="text-lg font-bold tracking-tight whitespace-nowrap shrink-0">
            EARNFLOW
          </span>
          <nav className="hidden md:flex items-center gap-6 text-sm text-slate-300">
            <button type="button" onClick={() => setLegalOpen(true)} className="hover:text-white whitespace-nowrap shrink-0">
              Advertising Model
            </button>
            <button type="button" onClick={() => setLegalOpen(true)} className="hover:text-white whitespace-nowrap shrink-0">
              Rewards Policy
            </button>
            <button type="button" onClick={() => setLegalOpen(true)} className="hover:text-white whitespace-nowrap shrink-0">
              Terms & Privacy
            </button>
          </nav>
          <button
            type="button"
            onClick={handleSignIn}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
          >
            Launch App
          </button>
        </header>

        <main className="max-w-6xl w-full mx-auto px-6 py-16 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
          <div className="lg:col-span-7 space-y-6">
            <p className="text-xs font-semibold text-emerald-400 tracking-wide">
              Click • Complete • Earn
            </p>
            <h1 className="text-4xl sm:text-5xl font-bold tracking-tight leading-tight text-balance">
              Verified advertising rewards inside Telegram.
            </h1>
            <p className="text-base text-slate-300 max-w-xl leading-relaxed">
              Earn a transparent share of approved advertiser revenue by completing opt-in rewarded ads, verified CPA offers, and moderated sponsored tasks. Track every cent in an immutable USD ledger.
            </p>

            {authError && (
              <p className="text-xs text-red-300 bg-red-950/50 border border-red-800 rounded-xl px-4 py-2.5">
                {authError}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-4 pt-2">
              <button
                type="button"
                onClick={handleSignIn}
                className="min-h-[48px] px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors"
              >
                {loadingData ? 'Loading Account...' : 'Sign In to Open Dashboard'}
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setLegalOpen(true)}
                className="min-h-[48px] px-5 py-3 rounded-xl border border-white/15 hover:bg-white/5 text-sm font-medium text-slate-200 transition-colors"
              >
                Compliance & Policies
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 bg-white/5 border border-white/10 rounded-2xl p-6 space-y-5">
            <div className="flex items-center gap-2.5 text-sm font-semibold">
              <ShieldCheck className="w-5 h-5 text-emerald-400" />
              <span>Platform Architecture Highlights</span>
            </div>
            <div className="space-y-4 text-xs text-slate-300 divide-y divide-white/10">
              <div className="pt-1">
                <p className="font-semibold text-white">Server-Verified Conversions</p>
                <p className="mt-1">Adsun & CPA rewards require signed backend callbacks with replay protection.</p>
              </div>
              <div className="pt-3">
                <p className="font-semibold text-white">Immutable Financial Ledger</p>
                <p className="mt-1">Separate Pending, Available, and Paid balances with idempotency keys.</p>
              </div>
              <div className="pt-3">
                <p className="font-semibold text-white">90-Day Referral Commission</p>
                <p className="mt-1">5% of platform net commission from verified referred activities.</p>
              </div>
              <div className="pt-3">
                <p className="font-semibold text-white">Regional Payout Adapters</p>
                <p className="mt-1">Paystack Nigeria & manual operations settlement from $5.00 minimum.</p>
              </div>
            </div>
          </div>
        </main>

        <footer className="max-w-6xl w-full mx-auto px-6 py-5 border-t border-white/10 text-xs text-slate-400 flex flex-wrap items-center justify-between gap-4">
          <span>EARNFLOW · International Rewarded Advertising & CPA Platform</span>
          <span>Zero guaranteed income claims · Opt-in engagement only</span>
        </footer>

        <LegalModal
          open={legalOpen}
          alreadyAccepted={false}
          onClose={() => setLegalOpen(false)}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-24 lg:pb-10">
      {/* Top Bar Contract: 3 zones */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => {
              setAdminView(false);
              setActiveTab('home');
            }}
            className="text-base font-bold tracking-tight text-[#0A1628] whitespace-nowrap shrink-0"
          >
            EARNFLOW
          </button>

          <nav className="hidden lg:flex items-center gap-6 text-sm font-medium text-slate-600">
            {(
              [
                { id: 'home', label: 'Home' },
                { id: 'earn', label: 'Earn' },
                { id: 'referrals', label: 'Referrals' },
                { id: 'wallet', label: 'Wallet' },
                { id: 'profile', label: 'Profile' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setAdminView(false);
                  setActiveTab(item.id);
                }}
                className={`whitespace-nowrap shrink-0 py-1 transition-colors ${
                  !adminView && activeTab === item.id
                    ? 'text-blue-600 font-semibold'
                    : 'hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {isAdmin || adminSessionToken ? (
              <button
                type="button"
                onClick={handleOpenAdminRequest}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#0A1628] hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
              >
                {adminView ? 'User View' : 'Admin Console'}
              </button>
            ) : (
                <button
                type="button"
                onClick={() => setActiveTab('wallet')}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 font-mono tabular-nums transition-colors"
              >
                ${(
                  (wallet.availableUsdCents +
                    (revenueSummary?.account.availableWithdrawalUsdCents ?? 0)) /
                  100
                ).toFixed(2)}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6">
        {adminView && adminSessionToken ? (
          <AdminDashboard
            adminSessionToken={adminSessionToken}
            isFirebaseAdmin={isAdmin}
            onExitAdmin={() => setAdminView(false)}
            onLockAdmin={() => {
              setAdminSessionToken(null);
              setAdminView(false);
            }}
          />
        ) : (
          <>
            {activeTab === 'home' && (
              <HomeDashboard
                profile={profile}
                wallet={wallet}
                settings={settings}
                transactions={transactions}
                campaigns={[...adapterCampaigns, ...sponsoredCampaigns].filter(
                  (c) => c.status === 'active' && c.eligibleCountries.includes(profile.country)
                )}
                referrals={referrals}
                countryRules={countryRules}
                revenueSummary={revenueSummary}
                onNavigate={(t) => setActiveTab(t)}
                onOpenLegal={() => setLegalOpen(true)}
              />
            )}
            {activeTab === 'earn' && (
              <EarnHub
                profile={profile}
                platformConfig={platformConfig}
                adapterCampaigns={adapterCampaigns}
                sponsoredCampaigns={sponsoredCampaigns}
                onRefresh={() => loadAll(user)}
                onRequireLegal={() => setLegalOpen(true)}
              />
            )}
            {activeTab === 'referrals' && (
              <ReferralsView profile={profile} referrals={referrals} config={platformConfig} />
            )}
            {activeTab === 'wallet' && (
              <WalletView
                profile={profile}
                wallet={wallet}
                settings={settings}
                config={platformConfig}
                methods={withdrawalMethods}
                withdrawals={withdrawals}
                transactions={transactions}
                countryRules={countryRules}
                revenueSummary={revenueSummary}
                onRefresh={() => loadAll(user)}
                onRequireLegal={() => setLegalOpen(true)}
              />
            )}
            {activeTab === 'profile' && (
              <ProfileView
                profile={profile}
                settings={settings}
                tickets={tickets}
                isAdmin={isAdmin}
                hasAdminSession={Boolean(adminSessionToken)}
                onRefresh={() => loadAll(user)}
                onOpenLegal={() => setLegalOpen(true)}
                onOpenAdmin={handleOpenAdminRequest}
                onSignOut={async () => {
                  setAdminSessionToken(null);
                  setAdminView(false);
                  await signOut(auth);
                }}
              />
            )}
          </>
        )}
      </main>

      {/* Mobile Bottom Tab Bar (5 destinations, <= 15% mobile viewport cap) */}
      {!adminView && (
        <nav
          aria-label="Mobile navigation"
          className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe"
        >
          <div className="grid grid-cols-5 h-16 items-center">
            {(
              [
                { id: 'home', label: 'Home', Icon: Home },
                { id: 'earn', label: 'Earn', Icon: Coins },
                { id: 'referrals', label: 'Referrals', Icon: Users },
                { id: 'wallet', label: 'Wallet', Icon: Wallet },
                { id: 'profile', label: 'Profile', Icon: UserCheck },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                    active ? 'text-blue-600' : 'text-slate-500'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  <span className="text-[11px] font-medium tracking-tight">{label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      <LegalModal
        open={legalOpen}
        alreadyAccepted={profile.legalAccepted}
        onAcceptEligibility={async () => {
          await updateProfileAndSettings(profile.uid, { legalAccepted: true });
          await loadAll(user);
        }}
        onClose={() => setLegalOpen(false)}
      />

      <AdminPasscodeModal
        open={passcodeModalOpen}
        onClose={() => setPasscodeModalOpen(false)}
        onUnlocked={(token) => {
          setAdminSessionToken(token);
          setPasscodeModalOpen(false);
          setAdminView(true);
        }}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <EarnFlowApp />
    </ErrorBoundary>
  );
}
