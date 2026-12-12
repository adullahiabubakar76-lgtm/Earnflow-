import React, { useState } from 'react';
import {
  ShieldCheck,
  MessageSquare,
  Scale,
  LogOut,
  Send,
  CheckCircle2,
  Bot,
  Lock,
} from 'lucide-react';
import { formatTimestamp, SUPPORTED_COUNTRIES } from '../lib/currency';
import { initTelegramMiniApp } from '../lib/telegram';
import { submitSupportTicket, updateProfileAndSettings } from '../services/earnflowStore';
import type { SupportTicket, UserProfile, UserSettings } from '../types/earnflow';

interface ProfileViewProps {
  profile: UserProfile;
  settings: UserSettings;
  tickets: SupportTicket[];
  isAdmin: boolean;
  hasAdminSession?: boolean;
  onRefresh: () => Promise<void>;
  onOpenLegal: () => void;
  onOpenAdmin: () => void;
  onSignOut: () => Promise<void>;
}

export function ProfileView({
  profile,
  settings,
  tickets,
  isAdmin,
  hasAdminSession,
  onRefresh,
  onOpenLegal,
  onOpenAdmin,
  onSignOut,
}: ProfileViewProps) {
  const [country, setCountry] = useState(profile.country);
  const [displayCurrency, setDisplayCurrency] = useState(settings.displayCurrency);
  const [language, setLanguage] = useState(settings.language);
  const [earningsAlerts, setEarningsAlerts] = useState(settings.earningsAlerts);
  const [withdrawalAlerts, setWithdrawalAlerts] = useState(settings.withdrawalAlerts);
  const [savingPrefs, setSavingPrefs] = useState(false);

  const [tgStatus, setTgStatus] = useState<string | null>(null);
  const [botCommandPreview, setBotCommandPreview] = useState<string>('');
  const [ticketCategory, setTicketCategory] = useState<SupportTicket['category']>('general');
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketMessage, setTicketMessage] = useState('');
  const [submittingTicket, setSubmittingTicket] = useState(false);

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPrefs(true);
    try {
      await updateProfileAndSettings(profile.uid, {
        country,
        displayCurrency,
        language,
        earningsAlerts,
        withdrawalAlerts,
      });
      await onRefresh();
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleVerifyTelegram = async (sandboxDemo: boolean) => {
    const tg = initTelegramMiniApp();
    try {
      const res = await fetch('/api/auth/telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: tg.initData,
          sandboxDemo,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setTgStatus(data.error || 'Telegram initData verification failed.');
        return;
      }
      await updateProfileAndSettings(profile.uid, {
        telegramUserId: String(data.user.id),
        username: data.user.username || profile.username,
        firstName: data.user.first_name || profile.firstName,
        verificationStatus: 'telegram_verified',
      });
      setTgStatus(
        data.sandboxMode
          ? `Sandbox verified Telegram ID ${data.user.id} (@${data.user.username}).`
          : `Verified live Telegram Mini App ID ${data.user.id}.`
      );
      await onRefresh();
    } catch {
      setTgStatus('Network error verifying Telegram initData.');
    }
  };

  const previewBotCommand = async (cmd: string) => {
    try {
      const res = await fetch('/api/telegram/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          command: cmd,
          telegramUserId: profile.telegramUserId || '842019552',
          firstName: profile.firstName,
          username: profile.username,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBotCommandPreview(data?.error || 'Unable to preview bot command.');
        return;
      }
      setBotCommandPreview(data?.previewReply?.text || 'No response');
    } catch {
      setBotCommandPreview('Unable to reach bot preview endpoint.');
    }
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticketSubject.trim() || !ticketMessage.trim()) return;
    setSubmittingTicket(true);
    try {
      await submitSupportTicket({
        uid: profile.uid,
        category: ticketCategory,
        subject: ticketSubject.trim(),
        message: ticketMessage.trim(),
      });
      setTicketSubject('');
      setTicketMessage('');
      await onRefresh();
    } finally {
      setSubmittingTicket(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Account & Compliance</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {profile.firstName} · {profile.username ? `@${profile.username}` : profile.uid.slice(0, 12)} · Status: {profile.accountStatus}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenAdmin}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0A1628] text-white text-xs font-semibold hover:bg-slate-800 transition-colors inline-flex items-center gap-1.5"
          >
            <Lock className="w-3.5 h-3.5" />
            {isAdmin || hasAdminSession ? 'Open Admin Console' : 'Admin Password Login'}
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </div>

      {/* Telegram Verification Card */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-blue-600" />
              <h2 className="text-base font-semibold text-slate-900">Telegram Mini App Verification</h2>
            </div>
            <p className="text-xs text-slate-600">
              Backend HMAC-SHA256 verification of Telegram <code className="font-mono">initData</code>. Frontend user IDs are never trusted directly.
            </p>
          </div>
          <span className="text-xs font-medium text-emerald-700">
            {profile.telegramUserId ? `Linked TG ID: ${profile.telegramUserId}` : 'Not linked yet'}
          </span>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            onClick={() => handleVerifyTelegram(false)}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors"
          >
            Verify Live Telegram initData
          </button>
          <button
            type="button"
            onClick={() => handleVerifyTelegram(true)}
            className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold transition-colors"
          >
            Test Sandbox HMAC Verification
          </button>
        </div>

        {tgStatus && (
          <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl p-3">
            {tgStatus}
          </p>
        )}
      </section>

      {/* Country & Display Currency Preferences */}
      <form onSubmit={handleSavePreferences} className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Regional & Notification Settings</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Country</label>
            <select
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm"
            >
              {SUPPORTED_COUNTRIES.map((c) => (
                <option key={c.countryCode} value={c.countryCode}>
                  {c.countryName} ({c.countryCode})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Display Currency</label>
            <select
              value={displayCurrency}
              onChange={(e) => setDisplayCurrency(e.target.value)}
              className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm"
            >
              {SUPPORTED_COUNTRIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} ({c.symbol.trim()})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">Language</label>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm"
            >
              <option value="en">English (en)</option>
              <option value="fr">Français (fr)</option>
              <option value="es">Español (es)</option>
              <option value="pt">Português (pt)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-6 pt-1 text-xs text-slate-700">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={earningsAlerts}
              onChange={(e) => setEarningsAlerts(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-blue-600"
            />
            <span>Earnings approval notifications</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={withdrawalAlerts}
              onChange={(e) => setWithdrawalAlerts(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-blue-600"
            />
            <span>Withdrawal status notifications</span>
          </label>
        </div>

        <div className="flex items-center justify-between pt-2">
          <button
            type="button"
            onClick={onOpenLegal}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-700"
          >
            <Scale className="w-4 h-4" />
            Terms, Privacy & Disclosures
          </button>

          <button
            type="submit"
            disabled={savingPrefs}
            className="min-h-[40px] px-5 py-2 rounded-xl bg-[#0A1628] hover:bg-slate-800 text-white text-xs font-semibold transition-colors"
          >
            {savingPrefs ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </form>

      {/* Telegram Bot Commands Interactive Tester */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Bot className="w-4 h-4 text-blue-600" />
          <h2 className="text-base font-semibold text-slate-900">EarnFlow Telegram Bot Commands</h2>
        </div>
        <p className="text-xs text-slate-600">
          Test live webhook responses for the EarnFlow Bot commands. Unsolicited promotional messages are never sent.
        </p>
        <div className="flex flex-wrap gap-2">
          {[
            '/start',
            '/watch',
            '/claim',
            '/balance',
            '/transactions',
            '/dashboard',
            '/earn',
            '/wallet',
            '/referrals',
            '/withdraw',
            '/history',
            '/help',
            '/support',
          ].map(
            (cmd) => (
              <button
                key={cmd}
                type="button"
                onClick={() => previewBotCommand(cmd)}
                className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-mono text-slate-800 transition-colors"
              >
                {cmd}
              </button>
            )
          )}
        </div>
        {botCommandPreview && (
          <pre className="p-4 rounded-xl bg-slate-900 text-slate-100 text-xs whitespace-pre-wrap font-sans leading-relaxed">
            {botCommandPreview}
          </pre>
        )}
      </section>

      {/* Support & Disputes */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-blue-600" />
          <h2 className="text-base font-semibold text-slate-900">Support & Dispute Resolution</h2>
        </div>

        <form onSubmit={handleCreateTicket} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <select
              value={ticketCategory}
              onChange={(e) => setTicketCategory(e.target.value as SupportTicket['category'])}
              className="min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
            >
              <option value="general">General Support</option>
              <option value="conversion_dispute">Conversion Dispute</option>
              <option value="withdrawal">Withdrawal Issue</option>
              <option value="account">Account Verification</option>
            </select>
            <input
              required
              value={ticketSubject}
              onChange={(e) => setTicketSubject(e.target.value)}
              placeholder="Subject / Offer or Withdrawal ID"
              className="sm:col-span-2 min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 text-sm"
            />
          </div>
          <textarea
            required
            rows={2}
            value={ticketMessage}
            onChange={(e) => setTicketMessage(e.target.value)}
            placeholder="Describe your question or dispute..."
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm"
          />
          <button
            type="submit"
            disabled={submittingTicket}
            className="min-h-[42px] px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors"
          >
            <Send className="w-3.5 h-3.5" />
            {submittingTicket ? 'Submitting...' : 'Submit Support Ticket'}
          </button>
        </form>

        {tickets.length > 0 && (
          <div className="divide-y divide-slate-100 pt-2 border-t border-slate-100">
            {tickets.map((t) => (
              <div key={t.id} className="py-3 space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-900">{t.subject}</span>
                  <span className="inline-flex items-center gap-1 capitalize text-slate-600">
                    {t.status === 'resolved' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                    {t.status.replace('_', ' ')}
                  </span>
                </div>
                <p className="text-xs text-slate-600">{t.message}</p>
                {t.adminReply && (
                  <p className="text-xs text-blue-700 bg-blue-50 rounded-lg px-3 py-2 mt-1">
                    Support Reply: {t.adminReply}
                  </p>
                )}
                <p className="text-[11px] text-slate-400">{formatTimestamp(t.createdAt)}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
