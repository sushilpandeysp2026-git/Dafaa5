import React, { useEffect, useState } from 'react';
import {
  X,
  KeyRound,
  LogIn,
  CheckCircle2,
  Loader2,
  Trash2,
  ShieldCheck,
  Eye,
  EyeOff,
} from 'lucide-react';
import {
  OPEN_ACCOUNT_GEMINI_KEY_MODAL_EVENT,
  useUserGeminiKeySession,
} from '../utils/userGeminiKeySession';

export const AccountGeminiKeyModal: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [inputKey, setInputKey] = useState('');
  const [showInput, setShowInput] = useState(false);
  const [statusError, setStatusError] = useState('');
  const [statusSuccess, setStatusSuccess] = useState('');
  const [isSigningIn, setIsSigningIn] = useState(false);

  const {
    currentUser,
    isSignedIn,
    hasAccountKey,
    keyHint,
    keyStatus,
    signInWithGoogle,
    saveAccountApiKey,
    clearAccountApiKey,
  } = useUserGeminiKeySession();

  useEffect(() => {
    const onOpen = () => {
      setStatusError('');
      setStatusSuccess('');
      setInputKey('');
      setIsOpen(true);
    };
    window.addEventListener(OPEN_ACCOUNT_GEMINI_KEY_MODAL_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ACCOUNT_GEMINI_KEY_MODAL_EVENT, onOpen);
  }, []);

  if (!isOpen) return null;

  const handleSignIn = async () => {
    setIsSigningIn(true);
    setStatusError('');
    try {
      await signInWithGoogle({ onError: setStatusError });
    } catch (err: any) {
      setStatusError(err?.message || 'Google Sign-In सफल हुन सकेन।');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusError('');
    setStatusSuccess('');
    const res = await saveAccountApiKey(inputKey);
    if (res.ok) {
      setStatusSuccess(res.message);
      setInputKey('');
      setTimeout(() => {
        setIsOpen(false);
      }, 900);
    } else {
      setStatusError(res.message);
    }
  };

  const handleDelete = async () => {
    setStatusError('');
    setStatusSuccess('');
    await clearAccountApiKey();
    setStatusSuccess('खाताबाट Gemini Key हटाइयो।');
  };

  return (
    <div className="fixed inset-0 z-[70] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full overflow-hidden">
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-600/20 border border-emerald-400/30 flex items-center justify-center">
              <KeyRound className="w-4 h-4 text-emerald-300" />
            </div>
            <div>
              <h2 className="text-sm font-bold">मेरो Google खाता · Gemini Key</h2>
              <p className="text-[11px] text-slate-300">
                १ पटक लिङ्क गरेपछि PDF च्याट, आवाज र खोज स्वतः चल्छन्
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsOpen(false)}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs text-slate-700">
          {!isSignedIn ? (
            <div className="space-y-3 text-center py-2">
              <p className="text-slate-600 leading-relaxed">
                PDF सँग च्याट गर्न, आवाज निर्देशन (Voice Command) चलाउन र स्मार्ट कानुनी खोज गर्न पहिले आफ्नो Google खाताबाट Sign-In गर्नुहोस्।
              </p>
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void handleSignIn()}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold cursor-pointer disabled:opacity-60"
              >
                {isSigningIn ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
                <span>Google बाट Sign-In गर्नुहोस्</span>
              </button>
            </div>
          ) : (
            <>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-500">लग-इन खाता</div>
                  <div className="font-bold text-slate-900 truncate">{currentUser?.email}</div>
                </div>
                {hasAccountKey ? (
                  <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-100 text-emerald-800 font-bold shrink-0">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{keyHint || 'लिङ्क छ'}</span>
                  </span>
                ) : (
                  <span className="px-2 py-1 rounded-lg bg-amber-100 text-amber-800 font-bold shrink-0">
                    लिङ्क गर्न बाँकी
                  </span>
                )}
              </div>

              <form onSubmit={e => void handleSave(e)} className="space-y-3">
                <label className="block space-y-1.5">
                  <span className="font-semibold text-slate-800 block">
                    {hasAccountKey
                      ? 'नयाँ व्यक्तिगत Gemini API Key राखी अपडेट गर्नुहोस्'
                      : 'आफ्नो व्यक्तिगत Gemini API Key खातामा लिङ्क गर्नुहोस् (१ पटक मात्र)'}
                  </span>
                  <div className="relative flex items-center">
                    <input
                      type={showInput ? 'text' : 'password'}
                      value={inputKey}
                      onChange={e => setInputKey(e.target.value)}
                      placeholder="AIza... वा AQ...."
                      className="w-full px-3 py-2 pr-9 rounded-xl border border-slate-300 bg-white text-slate-900 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowInput(v => !v)}
                      className="absolute right-2.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      {showInput ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </label>

                <div className="flex items-start gap-2 text-[11px] text-slate-500 bg-emerald-50/70 border border-emerald-200/70 rounded-xl p-2.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                  <span>
                    तपाईंको Key सर्भरमा AES-256 इन्क्रिप्सनसहित सुरक्षित रहन्छ र तपाईंको खाताबाट Sign-In गर्दा मात्र PDF च्याट, आवाज र खोजमा प्रयोग हुन्छ।
                  </span>
                </div>

                {statusError && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                    {statusError}
                  </div>
                )}
                {statusSuccess && (
                  <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 font-semibold">
                    {statusSuccess}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-1">
                  {hasAccountKey ? (
                    <button
                      type="button"
                      onClick={() => void handleDelete()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-200 text-rose-700 hover:bg-rose-50 font-semibold cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>हटाउनुहोस्</span>
                    </button>
                  ) : (
                    <span />
                  )}
                  <button
                    type="submit"
                    disabled={keyStatus === 'checking' || !inputKey.trim()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer disabled:opacity-50"
                  >
                    {keyStatus === 'checking' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>परीक्षण गरी खातामा सेभ गर्नुहोस्</span>
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
