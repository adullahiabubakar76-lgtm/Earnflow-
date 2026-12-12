import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  RefreshCw,
  Search,
  ShieldAlert,
  Play,
  AlertTriangle,
} from 'lucide-react';
import { auth } from '../lib/firebase';
import { formatUsdCents } from '../lib/currency';

interface BotRewardUser {
  telegramUserId: string;
  username?: string;
  firstName?: string;
  balanceUsdCents: number;
  totalEarnedUsdCents: number;
  registeredAt: string;
  lastClaimAt?: string;
  suspiciousFlags: number;
}

interface AdsGramTransaction {
  transactionId: string;
  telegramUserId: string;
  rewardAmountUsdCents: number;
  claimReference: string;
  sessionId: string;
  status: 'completed' | 'rejected' | 'duplicate';
  reason?: string;
  sandboxMode: boolean;
  createdAt: string;
}

interface AdsGramRequestLog {
  logId: string;
  telegramUserId: string | null;
  clientIp: string;
  method: string;
  outcome: string;
  detail: string;
  createdAt: string;
}

interface AdsGramAdminSummary {
  users: BotRewardUser[];
  transactions: AdsGramTransaction[];
  logs: AdsGramRequestLog[];
  stats: {
    registeredUsers: number;
    totalRewardsIssuedUsdCents: number;
    successfulClaims: number;
    failedClaims: number;
    suspiciousUsers: number;
  };
  config: {
    rewardAmountUsdCents: number;
    minWatchSeconds: number;
    sessionTtlSeconds: number;
    maxClaimsPerHourPerUser: number;
    userIdParamCandidates: string[];
    claimIdParamCandidates: string[];
  };
  liveConfigured: boolean;
  secretConfigured?: boolean;
}

export function AdsGramAdminPanel({ adminSessionToken }: { adminSessionToken?: string | null }) {
  const [summary, setSummary] = useState<AdsGramAdminSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [searchTgId, setSearchTgId] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Reward config state
  const [rewardCents, setRewardCents] = useState('2');
  const [minWatchSeconds, setMinWatchSeconds] = useState('3');
  const [maxHourlyClaims, setMaxHourlyClaims] = useState('20');
  const [savingConfig, setSavingConfig] = useState(false);

  // Sandbox E2E test state
  const [testTgId, setTestTgId] = useState('842019552');
  const [sandboxAd, setSandboxAd] = useState<{
    sessionId: string;
    blockId: string;
    expiresAt: string;
    click_url: string;
    reward_url: string;
    text_html: string;
  } | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testBusy, setTestBusy] = useState(false);

  const loadSummary = useCallback(async (tgFilter?: string) => {
    setLoading(true);
    setError(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        setError('Admin authentication token unavailable.');
        return;
      }
      const query = tgFilter?.trim() ? `?tgid=${encodeURIComponent(tgFilter.trim())}` : '';
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      if (adminSessionToken) {
        headers['X-Admin-Session'] = adminSessionToken;
      }
      const res = await fetch(`/api/adsgram/admin/summary${query}`, {
        headers,
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Failed to load AdsGram bot reward metrics.');
        return;
      }
      setSummary(json);
      setRewardCents(String(json.config.rewardAmountUsdCents));
      setMinWatchSeconds(String(json.config.minWatchSeconds));
      setMaxHourlyClaims(String(json.config.maxClaimsPerHourPerUser));
    } catch {
      setError('Network error loading AdsGram admin data.');
    } finally {
      setLoading(false);
    }
  }, [adminSessionToken]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setNotice(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };
      if (adminSessionToken) {
        headers['X-Admin-Session'] = adminSessionToken;
      }
      const res = await fetch('/api/adsgram/admin/config', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          rewardAmountUsdCents: Number(rewardCents),
          minWatchSeconds: Number(minWatchSeconds),
          maxClaimsPerHourPerUser: Number(maxHourlyClaims),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Unable to update AdsGram reward configuration.');
      } else {
        setNotice('AdsGram Bot reward amount and anti-fraud rules updated.');
        await loadSummary(searchTgId);
      }
    } finally {
      setSavingConfig(false);
    }
  };

  const handleFetchSandboxAd = async () => {
    setTestBusy(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/adsgram/bot-ad', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          telegramUserId: testTgId.trim(),
          username: 'sandbox_tester',
          firstName: 'Sandbox',
          language: 'en',
          sandboxPreview: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setTestResult(`Error: ${json.error || 'Failed to fetch bot ad'}`);
      } else {
        setSandboxAd({
          sessionId: json.sessionId,
          blockId: json.blockId,
          expiresAt: json.expiresAt,
          click_url: json.ad.click_url,
          reward_url: json.ad.reward_url,
          text_html: json.ad.text_html,
        });
        setTestResult(
          `Issued 1-hour session ${json.sessionId}. Wait ${summary?.config.minWatchSeconds ?? 3}s watch cooldown before clicking Claim Reward.`
        );
      }
    } finally {
      setTestBusy(false);
    }
  };

  const handleTriggerRewardUrl = async (urlOverride?: string) => {
    const target = urlOverride || sandboxAd?.reward_url;
    if (!target) return;
    setTestBusy(true);
    try {
      const res = await fetch(target, { method: 'GET' });
      const json = await res.json();
      setTestResult(
        `HTTP ${res.status} (${json.code || 'UNKNOWN'}): ${json.message || json.error || 'Done'}${
          json.transactionId ? ` · Tx: ${json.transactionId}` : ''
        }`
      );
      await loadSummary(searchTgId);
    } finally {
      setTestBusy(false);
    }
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://YOUR-DOMAIN.com';
  const rewardUrlTemplate = summary?.secretConfigured
    ? `${origin}/api/adsgram/reward?userid=[userid]&secret=<CONFIGURED_SECRET>`
    : `${origin}/api/adsgram/reward?userid=[userid]`;

  if (loading && !summary) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-2">
        <RefreshCw className="w-5 h-5 animate-spin text-blue-600 mx-auto" />
        <p className="text-xs text-slate-600">Loading AdsGram Bot Rewards Monitor...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="font-semibold">
            Dismiss
          </button>
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center justify-between">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="font-semibold">
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Row */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {[
            { label: 'Bot Users', value: String(summary.stats.registeredUsers) },
            { label: 'Rewards Issued', value: formatUsdCents(summary.stats.totalRewardsIssuedUsdCents) },
            { label: 'Successful Claims', value: String(summary.stats.successfulClaims) },
            { label: 'Rejected Claims', value: String(summary.stats.failedClaims) },
            { label: 'Suspicious Flags', value: String(summary.stats.suspiciousUsers) },
          ].map((k) => (
            <div key={k.label} className="bg-white border border-slate-200 rounded-2xl p-4">
              <p className="text-xs text-slate-500">{k.label}</p>
              <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">{k.value}</p>
            </div>
          ))}
        </div>
      )}

      {/* Reward URL & Integration Checklist */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              AdsGram Bot Block Reward URL Endpoint
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Mode: {summary?.liveConfigured ? 'Live AdsGram Credentials Active' : 'Ready-to-Deploy Sandbox Mode (No variables required)'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => loadSummary(searchTgId)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-medium inline-flex items-center gap-1.5 self-start"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200">
          <code className="text-xs font-mono text-slate-800 break-all flex-1">{rewardUrlTemplate}</code>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(rewardUrlTemplate);
              setCopiedUrl(true);
              setTimeout(() => setCopiedUrl(false), 2000);
            }}
            className="px-3 py-2 rounded-lg bg-[#0A1628] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0"
          >
            {copiedUrl ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedUrl ? 'Copied' : 'Copy Reward URL'}
          </button>
        </div>

        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1.5">
          <p className="font-semibold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-700" />
            Confirm with AdsGram Support Before Production Activation
          </p>
          <p className="text-amber-900">
            AdsGram Bot docs require a Reward URL when creating a Bot Ad Block, but do not publish a fixed Bot HMAC signature header or confirm static outbound IPs. When activating live AdsGram traffic later, verify: (1) exact query macro name (<code className="font-mono">[userid]</code> / <code className="font-mono">tgid</code>), (2) whether a unique <code className="font-mono">claim_id</code> macro is sent on Bot Reward URL callbacks, and (3) AdsGram callback server IPs.
          </p>
        </div>
      </div>

      {/* Reward Configuration + End-to-End Sandbox Test */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form onSubmit={handleSaveConfig} className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">Bot Ad Reward & Anti-Fraud Config</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block font-medium text-slate-700 mb-1">Reward (USD Cents)</label>
              <input
                type="number"
                min={1}
                max={500}
                value={rewardCents}
                onChange={(e) => setRewardCents(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Min Watch (Seconds)</label>
              <input
                type="number"
                min={0}
                max={120}
                value={minWatchSeconds}
                onChange={(e) => setMinWatchSeconds(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Max Claims / Hr</label>
              <input
                type="number"
                min={1}
                max={100}
                value={maxHourlyClaims}
                onChange={(e) => setMaxHourlyClaims(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={savingConfig}
            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
          >
            {savingConfig ? 'Saving...' : 'Save Bot Reward Config'}
          </button>
        </form>

        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Sandbox Flow Verifier</h3>
          <div className="flex gap-2">
            <input
              value={testTgId}
              onChange={(e) => setTestTgId(e.target.value)}
              placeholder="Numeric Telegram User ID"
              className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-xs font-mono"
            />
            <button
              type="button"
              disabled={testBusy}
              onClick={handleFetchSandboxAd}
              className="px-3.5 py-2 rounded-xl bg-[#0A1628] text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Play className="w-3.5 h-3.5" />
              1. Fetch Ad Session
            </button>
          </div>

          {sandboxAd && (
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
              <p className="font-mono text-slate-600 break-all">
                Session: {sandboxAd.sessionId} · Block: {sandboxAd.blockId}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={testBusy}
                  onClick={() => handleTriggerRewardUrl()}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold"
                >
                  2. Call Reward URL
                </button>
                <button
                  type="button"
                  disabled={testBusy}
                  onClick={() =>
                    handleTriggerRewardUrl(
                      `${origin}/api/adsgram/reward?userid=${encodeURIComponent(testTgId.trim())}&claim_id=spoof_browser_probe`
                    )
                  }
                  className="px-3 py-1.5 rounded-lg border border-red-200 text-red-700 font-medium"
                >
                  Test Spoof / Duplicate Guard
                </button>
              </div>
            </div>
          )}

          {testResult && (
            <p className="text-xs font-mono text-slate-800 bg-slate-100 rounded-xl p-3 break-all">
              {testResult}
            </p>
          )}
        </div>
      </div>

      {/* Search & Registered Bot Users */}
      {summary && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Registered Bot Users ({summary.users.length})
            </h3>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                loadSummary(searchTgId);
              }}
              className="flex items-center gap-2"
            >
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={searchTgId}
                  onChange={(e) => setSearchTgId(e.target.value)}
                  placeholder="Filter by Telegram ID..."
                  className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs font-mono"
                />
              </div>
              <button
                type="submit"
                className="px-3 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-medium"
              >
                Search
              </button>
            </form>
          </div>
          {summary.users.length === 0 ? (
            <p className="p-6 text-xs text-slate-500">
              No Telegram bot users recorded yet. Trigger /watch or run the Sandbox Flow Verifier above.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-6">Telegram ID / Handle</th>
                    <th className="py-3 px-4">Balance</th>
                    <th className="py-3 px-4">Total Earned</th>
                    <th className="py-3 px-4">Risk Flags</th>
                    <th className="py-3 px-6">Last Claim</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {summary.users.map((u) => (
                    <tr key={u.telegramUserId}>
                      <td className="py-3 px-6">
                        <p className="font-mono font-semibold text-slate-900">{u.telegramUserId}</p>
                        <p className="text-slate-500">
                          {u.firstName || 'Telegram User'} {u.username ? `· @${u.username}` : ''}
                        </p>
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums font-semibold text-emerald-700">
                        {formatUsdCents(u.balanceUsdCents)}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-700">
                        {formatUsdCents(u.totalEarnedUsdCents)}
                      </td>
                      <td className="py-3 px-4">
                        {u.suspiciousFlags > 0 ? (
                          <span className="inline-flex items-center gap-1 text-red-700 font-semibold">
                            <ShieldAlert className="w-3.5 h-3.5" />
                            {u.suspiciousFlags} flag(s)
                          </span>
                        ) : (
                          <span className="text-slate-500">Clean</span>
                        )}
                      </td>
                      <td className="py-3 px-6 text-slate-500 font-mono">
                        {u.lastClaimAt ? new Date(u.lastClaimAt).toLocaleString() : 'Never'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Reward Transactions & Callback Request Logs */}
      {summary && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                Ad Reward Transactions ({summary.transactions.length})
              </h3>
            </div>
            {summary.transactions.length === 0 ? (
              <p className="p-6 text-xs text-slate-500">No AdsGram transactions logged yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto text-xs">
                {summary.transactions.map((tx) => (
                  <div key={tx.transactionId} className="p-4 flex items-start justify-between gap-3">
                    <div className="space-y-0.5">
                      <p className="font-mono font-semibold text-slate-900">
                        TG {tx.telegramUserId} · {tx.status.toUpperCase()}
                      </p>
                      <p className="font-mono text-slate-500 break-all">
                        Ref: {tx.claimReference} · Tx: {tx.transactionId}
                      </p>
                      {tx.reason && <p className="text-red-700">{tx.reason}</p>}
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono tabular-nums font-bold text-slate-900">
                        {formatUsdCents(tx.rewardAmountUsdCents)}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {new Date(tx.createdAt).toLocaleTimeString()}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                Callback Audit & Suspicious Logs ({summary.logs.length})
              </h3>
            </div>
            {summary.logs.length === 0 ? (
              <p className="p-6 text-xs text-slate-500">No incoming Reward URL hits recorded yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto text-xs">
                {summary.logs.map((log) => (
                  <div key={log.logId} className="p-4 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-mono font-semibold ${
                          log.outcome === 'credited' ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {log.method} · {log.outcome}
                      </span>
                      <span className="font-mono text-slate-400">
                        {new Date(log.createdAt).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="text-slate-700">{log.detail}</p>
                    <p className="font-mono text-[11px] text-slate-400">
                      IP: {log.clientIp} · TG: {log.telegramUserId || 'none'}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
