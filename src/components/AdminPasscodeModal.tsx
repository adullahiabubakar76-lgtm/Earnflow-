import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock, ShieldCheck, X } from 'lucide-react';
import { auth } from '../lib/firebase';

interface AdminPasscodeModalProps {
  open: boolean;
  onClose: () => void;
  onUnlocked: (adminSessionToken: string) => void;
}

type PasscodeMode = 'loading' | 'unclaimed' | 'claimed' | 'env';

export function AdminPasscodeModal({ open, onClose, onUnlocked }: AdminPasscodeModalProps) {
  const [mode, setMode] = useState<PasscodeMode>('loading');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setPassword('');
      setConfirmPassword('');
      setError(null);
      return;
    }

    let cancelled = false;
    async function loadStatus() {
      setMode('loading');
      setError(null);
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) {
          if (!cancelled) setError('Please sign in first to authenticate admin access.');
          return;
        }
        const res = await fetch('/api/admin/passcode/status', {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const json = await res.json();
        if (!res.ok) {
          if (!cancelled) setError(json.error || 'Unable to check admin password status.');
          return;
        }
        if (!cancelled) {
          setMode(json.mode as PasscodeMode);
        }
      } catch {
        if (!cancelled) setError('Network error checking admin password status.');
      }
    }

    void loadStatus();
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) return null;

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.trim().length < 6) {
      setError('Admin password must be at least 6 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        setError('Sign-in token unavailable. Please refresh and sign in again.');
        return;
      }
      const res = await fetch('/api/admin/passcode/setup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ password }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Failed to save admin password.');
        if (res.status === 409) {
          setMode('claimed');
        }
        return;
      }
      onUnlocked(json.adminSessionToken);
    } catch {
      setError('Network error configuring admin password.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!password) {
      setError('Please enter your admin password.');
      return;
    }

    setSubmitting(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        setError('Sign-in token unavailable. Please refresh and sign in again.');
        return;
      }
      const res = await fetch('/api/admin/passcode/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ password }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Admin password verification failed.');
        return;
      }
      onUnlocked(json.adminSessionToken);
    } catch {
      setError('Network error verifying admin password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-passcode-title"
    >
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden">
        <div className="bg-[#0A1628] text-white px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Lock className="w-4 h-4 text-emerald-400" />
            <h2 id="admin-passcode-title" className="text-sm font-bold tracking-tight">
              {mode === 'unclaimed' ? 'First-Run Admin Password Setup' : 'Admin Console Security Gate'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {mode === 'loading' && (
            <p className="text-xs text-slate-600 py-4 text-center">
              Checking server admin security status...
            </p>
          )}

          {mode === 'unclaimed' && (
            <form onSubmit={handleSetupSubmit} className="space-y-4">
              <div className="rounded-xl bg-blue-50 border border-blue-200 p-3.5 text-xs text-blue-950 space-y-1">
                <p className="font-semibold flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
                  Claim Initial Admin Password
                </p>
                <p className="text-blue-800 leading-relaxed">
                  No admin password is set yet. Create your admin password below—it is hashed securely on the server and locks once claimed. Set{' '}
                  <code className="font-mono font-semibold">ADMIN_PASSWORD</code> in Settings &rarr; Secrets to persist across restarts.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700">
                  New Admin Password
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    maxLength={128}
                    autoFocus
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter admin password (min 6 characters)"
                    className="w-full min-h-[44px] pl-3.5 pr-10 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700">
                  Confirm Admin Password
                </label>
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  maxLength={128}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter admin password"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              {error && (
                <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                  {error}
                </p>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[40px] px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  {submitting ? 'Securing...' : 'Save & Open Admin Console'}
                </button>
              </div>
            </form>
          )}

          {(mode === 'claimed' || mode === 'env') && (
            <form onSubmit={handleVerifySubmit} className="space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                Enter your Admin Console password to unlock financial controls, network approvals, and payout governance for this session.
              </p>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700">Admin Password</label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    maxLength={128}
                    autoFocus
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter admin password"
                    className="w-full min-h-[44px] pl-3.5 pr-10 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {error && (
                <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                  {error}
                </p>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[40px] px-5 py-2 rounded-xl bg-[#0A1628] hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Lock className="w-3.5 h-3.5" />
                  {submitting ? 'Verifying...' : 'Unlock Admin Console'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
