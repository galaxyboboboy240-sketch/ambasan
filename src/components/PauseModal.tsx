import { useEffect, useState } from 'react';
import { ArrowLeftRight, Check, ChevronDown, ChevronUp, Copy, DoorClosed, Gauge, Hand, Home, Link2, Loader2, LogOut, Maximize2, Minimize2, Monitor, Music, Play, RotateCcw, Save, Store, UserPlus, Users, Volume2, VolumeX, X } from 'lucide-react';
import {
  CoopStateHud,
  FpsLimit,
  GraphicsQuality,
  MAX_TOUCH_SENSITIVITY,
  MIN_TOUCH_SENSITIVITY,
  SaveSlotId,
  formatGameTime,
  formatRupiah,
} from '../types/game';
import { copyTextSafely } from '../utils/saveTransfer';
import { PWAInstallButton } from './PWAInstallButton';
import { ExportSaveResult, ImportSaveResult, SaveTransferPanel } from './SaveTransferPanel';

interface PauseModalProps {
  day: number;
  minuteOfDay: number;
  balance: number;
  storeRating: number;
  activeCustomersCount: number;
  activeSaveSlot: SaveSlotId;
  storeName: string;
  muted: boolean;
  musicEnabled: boolean;
  graphicsQuality: GraphicsQuality;
  fpsLimit: FpsLimit;
  touchSensitivity: number;
  isFullscreen: boolean;
  canFullscreen: boolean;
  coop: CoopStateHud;
  onRenameStore: (storeName: string) => void;
  onToggleMute: () => void;
  onToggleMusic: () => void;
  onToggleFullscreen: () => void;
  onChangeGraphicsQuality: (quality: GraphicsQuality) => void;
  onChangeFpsLimit: (limit: FpsLimit) => void;
  onChangeTouchSensitivity: (value: number) => void;
  onResume: () => void;
  onSaveProgress: () => boolean;
  onExportSave: (slot?: SaveSlotId) => ExportSaveResult;
  onImportSave: (rawText: string, targetSlot?: SaveSlotId) => ImportSaveResult;
  onReturnToLobby: () => void;
  onCloseDayEarly: () => void;
  onResetStore: () => void;
  onLeaveCoop: () => void;
  onHostCoop: (playerName: string) => Promise<{ ok: boolean; error?: string }>;
  onJoinCoop: (roomCode: string, playerName: string) => Promise<{ ok: boolean; error?: string }>;
}

const QUALITY_OPTIONS: { id: GraphicsQuality; label: string; hint: string }[] = [
  { id: 'low', label: 'Ringan', hint: 'FPS maksimal, hemat baterai' },
  { id: 'medium', label: 'Seimbang', hint: 'Tajam, mulus di laptop & HP' },
  { id: 'high', label: 'Tajam HD', hint: 'Bayangan & refleksi HD' },
];

const FPS_OPTIONS: { value: FpsLimit; label: string; hint: string }[] = [
  { value: 30, label: '30', hint: 'Hemat baterai & paling adem' },
  { value: 45, label: '45', hint: 'Stabil & tetap ringan' },
  { value: 60, label: '60', hint: 'Standar mulus & optimal' },
  { value: 90, label: '90', hint: 'Ekstra halus (layar 90Hz+)' },
  { value: 0, label: 'Maks', hint: 'Ikuti refresh rate layar' },
];

export function PauseModal({
  day,
  minuteOfDay,
  balance,
  storeRating,
  activeCustomersCount,
  activeSaveSlot,
  storeName,
  muted,
  musicEnabled,
  graphicsQuality,
  fpsLimit,
  touchSensitivity,
  isFullscreen,
  canFullscreen,
  coop,
  onRenameStore,
  onToggleMute,
  onToggleMusic,
  onToggleFullscreen,
  onChangeGraphicsQuality,
  onChangeFpsLimit,
  onChangeTouchSensitivity,
  onResume,
  onSaveProgress,
  onExportSave,
  onImportSave,
  onReturnToLobby,
  onCloseDayEarly,
  onResetStore,
  onLeaveCoop,
  onHostCoop,
  onJoinCoop,
}: PauseModalProps) {
  const [confirmReset, setConfirmReset] = useState(false);
  const [copiedType, setCopiedType] = useState<'code' | 'link' | null>(null);
  const [savedNowBadge, setSavedNowBadge] = useState(false);
  const [showTransferPanel, setShowTransferPanel] = useState(false);
  const [draftStoreName, setDraftStoreName] = useState(storeName);
  const [coopName, setCoopName] = useState(() => {
    try {
      return localStorage.getItem('toko_segar_player_name') || 'Pemain';
    } catch {
      return 'Pemain';
    }
  });
  const [joinCode, setJoinCode] = useState('');
  const [coopBusy, setCoopBusy] = useState<'host' | 'join' | null>(null);
  const [coopError, setCoopError] = useState<string | null>(null);

  useEffect(() => {
    setDraftStoreName(storeName);
  }, [storeName]);

  const handlePauseHostCoop = async () => {
    const finalName = coopName.trim() || 'Bos Toko';
    try {
      localStorage.setItem('toko_segar_player_name', finalName);
    } catch {
      // ignore
    }
    setCoopError(null);
    setCoopBusy('host');
    const res = await onHostCoop(finalName);
    setCoopBusy(null);
    if (!res.ok) {
      setCoopError(res.error || 'Gagal membuat room Co-op.');
    }
  };

  const handlePauseJoinCoop = async () => {
    const clean = joinCode.trim().toUpperCase();
    if (clean.length < 4) {
      setCoopError('Masukkan kode room dari temanmu (contoh: K7M2P).');
      return;
    }
    const finalName = coopName.trim() || 'Staf Toko';
    try {
      localStorage.setItem('toko_segar_player_name', finalName);
    } catch {
      // ignore
    }
    setCoopError(null);
    setCoopBusy('join');
    const res = await onJoinCoop(clean, finalName);
    setCoopBusy(null);
    if (!res.ok) {
      setCoopError(res.error || 'Gagal bergabung ke room.');
    }
  };

  const handleCopy = async (kind: 'code' | 'link') => {
    if (!coop.roomCode) return;
    const text =
      kind === 'code'
        ? coop.roomCode
        : `${window.location.origin}${window.location.pathname}?room=${coop.roomCode}`;
    const ok = await copyTextSafely(text);
    if (ok) {
      setCopiedType(kind);
      window.setTimeout(() => setCopiedType(null), 1800);
    }
  };

  const activeQualityHint = QUALITY_OPTIONS.find((q) => q.id === graphicsQuality)?.hint;
  const activeFpsHint = FPS_OPTIONS.find((f) => f.value === fpsLimit)?.hint;

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-stone-950/80 p-3 sm:p-4 safe-overlay-bottom">
      <div className="max-h-[calc(100dvh-5.5rem)] sm:max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-stone-700/70 bg-stone-900 p-5 sm:p-7 text-stone-100 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className={`text-xs font-semibold ${coop.enabled ? 'text-sky-400' : 'text-emerald-400'}`}>
              {coop.enabled
                ? `Room Co-op · ${coop.role === 'host' ? `Host (Slot ${activeSaveSlot})` : 'Staf Toko'}`
                : `Slot ${activeSaveSlot} · Progres tersimpan otomatis`}
            </div>
            <h2 className="font-display mt-1 text-2xl font-bold text-white">
              Menu Jeda
            </h2>
          </div>
          <button
            type="button"
            onClick={onResume}
            aria-label="Tutup menu jeda"
            className="flex h-11 w-11 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-stone-700 bg-stone-800 text-stone-300 hover:bg-stone-700 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-2.5 border-y border-stone-800 py-4 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-stone-400">Hari & Jam</span>
            <span className="font-mono-num font-semibold text-white">
              Hari ke-{day} · {formatGameTime(minuteOfDay)}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-stone-400">Saldo Toko</span>
            <span className="font-mono-num font-semibold text-emerald-400">
              {formatRupiah(balance)}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-stone-400">Rating Toko</span>
            <span className="font-mono-num font-semibold text-amber-300">
              ★ {storeRating.toFixed(1)} / 5.0
            </span>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onRenameStore(draftStoreName);
            }}
            className="pt-2 border-t border-stone-800/80"
          >
            <label
              htmlFor="pause-store-name"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-300 mb-1.5"
            >
              <Store className="h-3.5 w-3.5 text-amber-400" />
              <span>Nama Toko</span>
            </label>
            <div className="flex items-stretch gap-2">
              <input
                id="pause-store-name"
                type="text"
                maxLength={22}
                value={draftStoreName}
                onChange={(e) => setDraftStoreName(e.target.value)}
                placeholder="Nama toko..."
                className="h-9 min-w-0 flex-1 rounded-lg border border-stone-700 bg-stone-950 px-3 text-xs font-semibold text-white placeholder:text-stone-500 focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex min-h-[36px] items-center justify-center rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 whitespace-nowrap shrink-0"
              >
                Simpan
              </button>
            </div>
          </form>
        </div>

        {coop.enabled && coop.roomCode && (
          <div className="mt-4 rounded-xl border border-sky-500/30 bg-stone-950/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-sky-400" />
                <span className="text-xs font-semibold text-stone-300">Kode Room:</span>
                <span className="font-mono-num text-sm font-bold tracking-widest text-sky-300">
                  {coop.roomCode}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleCopy('code')}
                  className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-stone-700 bg-stone-800 px-3 py-1.5 text-xs font-medium text-stone-200 hover:bg-stone-700 whitespace-nowrap shrink-0"
                >
                  {copiedType === 'code' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedType === 'code' ? 'Disalin' : 'Kode'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleCopy('link')}
                  className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-stone-700 bg-stone-800 px-3 py-1.5 text-xs font-medium text-stone-200 hover:bg-stone-700 whitespace-nowrap shrink-0"
                >
                  {copiedType === 'link' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Link2 className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedType === 'link' ? 'Link Disalin' : 'Link'}</span>
                </button>
              </div>
            </div>

            <div className="mt-3 space-y-1.5 border-t border-stone-800 pt-2.5">
              {coop.players.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between text-xs text-stone-200"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: p.color }}
                    />
                    <span className="truncate font-medium">
                      {p.name}
                      {p.id === coop.playerId ? ' (Kamu)' : ''}
                    </span>
                  </div>
                  <span
                    className={`font-medium shrink-0 ${
                      p.isHost ? 'text-amber-300' : 'text-stone-400'
                    }`}
                  >
                    {p.isHost ? 'Host' : 'Staf'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {!coop.enabled && (
          <div className="mt-4 rounded-xl border border-sky-500/25 bg-stone-950/70 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-300">
                <Users className="h-3.5 w-3.5" />
                <span>Main Bareng (Co-op Online)</span>
              </div>
              <button
                type="button"
                disabled={coopBusy !== null}
                onClick={handlePauseHostCoop}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-500 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {coopBusy === 'host' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Users className="h-3.5 w-3.5" />
                )}
                <span>{coopBusy === 'host' ? 'Membuka...' : 'Buka Room'}</span>
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                maxLength={18}
                value={coopName}
                onChange={(e) => setCoopName(e.target.value)}
                placeholder="Nama kamu..."
                className="h-9 min-w-0 rounded-lg border border-stone-700 bg-stone-900 px-2.5 text-xs text-white placeholder:text-stone-500 focus:border-sky-500 focus:outline-none"
              />
              <div className="flex items-stretch gap-1.5">
                <input
                  type="text"
                  maxLength={8}
                  value={joinCode}
                  onChange={(e) => {
                    setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''));
                    setCoopError(null);
                  }}
                  placeholder="Kode room..."
                  className="font-mono-num h-9 min-w-0 flex-1 rounded-lg border border-stone-700 bg-stone-900 px-2.5 text-xs font-bold uppercase tracking-widest text-sky-300 placeholder:font-sans placeholder:tracking-normal placeholder:font-normal placeholder:text-stone-500 focus:border-sky-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={coopBusy !== null}
                  onClick={handlePauseJoinCoop}
                  className="inline-flex h-9 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  {coopBusy === 'join' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <UserPlus className="h-3.5 w-3.5" />
                  )}
                  <span>{coopBusy === 'join' ? 'Masuk...' : 'Gabung'}</span>
                </button>
              </div>
            </div>
            {coopError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-950/60 px-2.5 py-1.5 text-[11px] font-medium text-rose-200">
                {coopError}
              </div>
            )}
          </div>
        )}

        <div className="mt-4 rounded-xl border border-stone-800 bg-stone-950/60 p-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-stone-200">
              <Monitor className="h-3.5 w-3.5 text-emerald-400" />
              <span>Kualitas Grafis</span>
            </span>
            {activeQualityHint && (
              <span className="text-[11px] text-stone-400">{activeQualityHint}</span>
            )}
          </div>
          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {QUALITY_OPTIONS.map((opt) => {
              const active = graphicsQuality === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeGraphicsQuality(opt.id)}
                  className={`min-h-[38px] rounded-lg border px-2 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-emerald-500/60 bg-emerald-600/20 text-emerald-300'
                      : 'border-stone-700 bg-stone-800 text-stone-300 hover:bg-stone-700'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-2.5 rounded-xl border border-stone-800 bg-stone-950/60 p-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-stone-200">
              <Gauge className="h-3.5 w-3.5 text-sky-400" />
              <span>Batas FPS</span>
            </span>
            {activeFpsHint && (
              <span className="text-[11px] text-stone-400">{activeFpsHint}</span>
            )}
          </div>
          <div className="mt-2 grid grid-cols-5 gap-1.5">
            {FPS_OPTIONS.map((opt) => {
              const active = fpsLimit === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChangeFpsLimit(opt.value)}
                  className={`min-h-[38px] rounded-lg border px-1.5 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-sky-500/60 bg-sky-600/20 text-sky-300'
                      : 'border-stone-700 bg-stone-800 text-stone-300 hover:bg-stone-700'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-2.5 rounded-xl border border-stone-800 bg-stone-950/60 p-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-stone-200">
              <Hand className="h-3.5 w-3.5 text-amber-400" />
              <span>Sensitivitas Kamera Sentuh</span>
            </span>
            <span className="font-mono-num text-xs font-semibold text-amber-300">
              {touchSensitivity.toFixed(1)}x
              <span className="ml-1.5 font-sans font-normal text-stone-400">
                (
                {touchSensitivity <= 0.7
                  ? 'Pelan'
                  : touchSensitivity >= 1.4
                    ? 'Cepat'
                    : 'Normal'}
                )
              </span>
            </span>
          </div>
          <div className="mt-2 flex items-center min-h-[36px]">
            <input
              type="range"
              aria-label="Sensitivitas Kamera Sentuh"
              min={MIN_TOUCH_SENSITIVITY}
              max={MAX_TOUCH_SENSITIVITY}
              step={0.1}
              value={touchSensitivity}
              onChange={(e) => onChangeTouchSensitivity(Number(e.target.value))}
              className="h-8 w-full cursor-pointer accent-amber-400"
            />
          </div>
          <div className="mt-1.5 grid grid-cols-3 gap-1.5">
            {[
              { label: 'Pelan (0.6x)', val: 0.6 },
              { label: 'Normal (1.0x)', val: 1.0 },
              { label: 'Cepat (1.5x)', val: 1.5 },
            ].map((preset) => {
              const active = Math.abs(touchSensitivity - preset.val) < 0.05;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => onChangeTouchSensitivity(preset.val)}
                  className={`min-h-[38px] rounded-lg border px-2 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                    active
                      ? 'border-amber-500/60 bg-amber-600/20 text-amber-300'
                      : 'border-stone-700 bg-stone-800 text-stone-300 hover:bg-stone-700'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-4 space-y-3">
          <button
            type="button"
            onClick={onResume}
            className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 whitespace-nowrap shrink-0"
          >
            <Play className="h-4 w-4 fill-current" />
            <span>Lanjutkan Main</span>
          </button>

          {(!coop.enabled || coop.role === 'host') && (
            <div className="rounded-xl border border-stone-800 bg-stone-950/65 p-2.5 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (onSaveProgress()) {
                      setSavedNowBadge(true);
                      window.setTimeout(() => setSavedNowBadge(false), 1800);
                    }
                  }}
                  className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-emerald-500/45 bg-emerald-600/20 px-3 py-2 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-600/30 whitespace-nowrap"
                >
                  {savedNowBadge ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Save className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{savedNowBadge ? `Slot ${activeSaveSlot} Tersimpan!` : 'Simpan Progres'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowTransferPanel((prev) => !prev)}
                  className="flex min-h-[42px] items-center justify-between gap-1.5 rounded-xl border border-stone-700 bg-stone-800 px-3 py-2 text-xs font-semibold text-stone-200 transition-colors hover:bg-stone-700 whitespace-nowrap"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <ArrowLeftRight className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                    <span>Salin / Muat Progres</span>
                  </span>
                  {showTransferPanel ? (
                    <ChevronUp className="h-3.5 w-3.5 text-stone-400 shrink-0" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-stone-400 shrink-0" />
                  )}
                </button>
              </div>

              {showTransferPanel && (
                <SaveTransferPanel
                  activeSaveSlot={activeSaveSlot}
                  slotHasProgress
                  canExportCurrentSlot
                  disabled={coop.enabled}
                  onExportSave={onExportSave}
                  onImportSave={onImportSave}
                />
              )}
              {showTransferPanel && coop.enabled && (
                <div className="text-[11px] text-amber-300">
                  Keluar dari room Co-op dulu jika ingin memuat progres dari kode cadangan.
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onToggleMusic}
              className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap ${
                musicEnabled && !muted
                  ? 'border-emerald-500/40 bg-emerald-600/15 text-emerald-300 hover:bg-emerald-600/25'
                  : 'border-stone-700 bg-stone-800 text-stone-300 hover:bg-stone-700'
              }`}
            >
              <Music className="h-4 w-4 shrink-0" />
              <span>{musicEnabled ? 'Musik: Aktif' : 'Musik: Mati'}</span>
            </button>

            <button
              type="button"
              onClick={onToggleMute}
              className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap ${
                !muted
                  ? 'border-emerald-500/40 bg-emerald-600/15 text-emerald-300 hover:bg-emerald-600/25'
                  : 'border-rose-500/35 bg-rose-950/40 text-rose-300 hover:bg-rose-950/60'
              }`}
            >
              {muted ? <VolumeX className="h-4 w-4 shrink-0" /> : <Volume2 className="h-4 w-4 shrink-0" />}
              <span>{muted ? 'Suara: Bisu' : 'Suara: Aktif'}</span>
            </button>
          </div>

          {canFullscreen && (
            <button
              type="button"
              onClick={onToggleFullscreen}
              className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-stone-700 bg-stone-800 px-5 py-2.5 text-sm font-semibold text-stone-100 transition-colors hover:bg-stone-700 whitespace-nowrap shrink-0"
            >
              {isFullscreen ? (
                <>
                  <Minimize2 className="h-4 w-4 text-sky-400" />
                  <span>Keluar Mode Layar Penuh</span>
                </>
              ) : (
                <>
                  <Maximize2 className="h-4 w-4 text-emerald-400" />
                  <span>Mode Layar Penuh (Sembunyikan Link)</span>
                </>
              )}
            </button>
          )}

          <PWAInstallButton />

          {activeCustomersCount === 0 && (
            <button
              type="button"
              onClick={onCloseDayEarly}
              className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-stone-700 bg-stone-800 px-5 py-2.5 text-sm font-semibold text-stone-100 transition-colors hover:bg-stone-700 whitespace-nowrap shrink-0"
            >
              <DoorClosed className="h-4 w-4" />
              <span>Tutup Buku Hari Ini</span>
            </button>
          )}

          {coop.enabled ? (
            <button
              type="button"
              onClick={onLeaveCoop}
              className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-rose-500/35 bg-rose-950/40 px-5 py-2.5 text-sm font-semibold text-rose-300 transition-colors hover:bg-rose-950/70 hover:text-rose-200 whitespace-nowrap shrink-0"
            >
              <LogOut className="h-4 w-4" />
              <span>Keluar Room & Kembali ke Lobi</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onReturnToLobby}
                className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-stone-700 bg-stone-800 px-5 py-2.5 text-sm font-semibold text-stone-100 transition-colors hover:bg-stone-700 whitespace-nowrap shrink-0"
              >
                <Home className="h-4 w-4 text-sky-400" />
                <span>Kembali ke Lobi</span>
              </button>
              {!confirmReset ? (
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-rose-500/35 bg-rose-950/40 px-5 py-2.5 text-sm font-semibold text-rose-300 transition-colors hover:bg-rose-950/70 hover:text-rose-200 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>Reset Toko</span>
                </button>
              ) : (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/50 p-4">
                  <div className="text-xs font-medium text-rose-200">
                    Hapus semua progres dan mulai ulang dari Hari ke-1 dengan modal Rp 500.000?
                  </div>
                  <div className="mt-3 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmReset(false)}
                      className="rounded-lg border border-stone-700 bg-stone-800 px-3.5 py-2 text-xs font-medium text-stone-200 hover:bg-stone-700 whitespace-nowrap shrink-0"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      onClick={onResetStore}
                      className="rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500 whitespace-nowrap shrink-0"
                    >
                      Ya, Reset Toko
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="mt-4 text-center text-xs text-stone-500">
          Ctrl: munculkan/matikan panah mouse · P / ESC: menu jeda
        </div>
      </div>
    </div>
  );
}
