import { ChangeEvent, useRef, useState } from 'react';
import {
  Check,
  ClipboardPaste,
  Copy,
  Download,
  FileUp,
  RotateCcw,
  Upload,
} from 'lucide-react';
import { SaveSlotId, SavedStoreState, formatRupiah } from '../types/game';
import { copyTextSafely, downloadSaveBackupFile } from '../utils/saveTransfer';

export interface ExportSaveResult {
  ok: boolean;
  code?: string;
  payload?: SavedStoreState;
  storeName?: string;
  day?: number;
  balance?: number;
  error?: string;
}

export interface ImportSaveResult {
  ok: boolean;
  slot?: SaveSlotId;
  storeName?: string;
  day?: number;
  balance?: number;
  error?: string;
}

interface SaveTransferPanelProps {
  activeSaveSlot: SaveSlotId;
  slotHasProgress: boolean;
  canExportCurrentSlot: boolean;
  disabled?: boolean;
  onExportSave: (slot?: SaveSlotId) => ExportSaveResult;
  onImportSave: (rawText: string, targetSlot?: SaveSlotId) => ImportSaveResult;
  onImportedSuccess?: () => void;
}

export function SaveTransferPanel({
  activeSaveSlot,
  slotHasProgress,
  canExportCurrentSlot,
  disabled = false,
  onExportSave,
  onImportSave,
  onImportedSuccess,
}: SaveTransferPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const exportBoxRef = useRef<HTMLTextAreaElement | null>(null);
  const [exportedCode, setExportedCode] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [importText, setImportText] = useState('');
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: 'ok' | 'warn' | 'err';
    message: string;
  } | null>(null);

  const handleCopyCode = async () => {
    if (disabled) return;
    const res = onExportSave(activeSaveSlot);
    if (!res.ok || !res.code) {
      setFeedback({
        tone: 'err',
        message: res.error || 'Belum ada progres yang bisa disalin di slot ini.',
      });
      return;
    }

    setExportedCode(res.code);
    const ok = await copyTextSafely(res.code);
    if (ok) {
      setCopiedCode(true);
      setFeedback({
        tone: 'ok',
        message: `Kode progres Slot ${activeSaveSlot} (Hari ke-${res.day ?? 1}) tersalin! Simpan di Catatan/WhatsApp lalu tempel di game baru.`,
      });
      window.setTimeout(() => setCopiedCode(false), 2200);
    } else {
      setFeedback({
        tone: 'warn',
        message: 'Browser memblokir salin otomatis. Ketuk kotak kode di bawah lalu pilih Salin Semua.',
      });
      window.setTimeout(() => {
        exportBoxRef.current?.focus();
        exportBoxRef.current?.select();
      }, 40);
    }
  };

  const handleDownloadJson = () => {
    if (disabled) return;
    const res = onExportSave(activeSaveSlot);
    if (!res.ok || !res.payload) {
      setFeedback({
        tone: 'err',
        message: res.error || 'Belum ada progres yang bisa diunduh di slot ini.',
      });
      return;
    }
    const ok = downloadSaveBackupFile(res.payload, activeSaveSlot);
    if (ok) {
      setFeedback({
        tone: 'ok',
        message: `File backup Slot ${activeSaveSlot} berhasil diunduh (.json).`,
      });
    } else {
      setFeedback({
        tone: 'err',
        message: 'Gagal mengunduh file backup. Gunakan tombol Salin Kode sebagai gantinya.',
      });
    }
  };

  const handlePasteFromClipboard = async () => {
    if (disabled) return;
    setConfirmOverwrite(false);
    if (navigator.clipboard?.readText && window.isSecureContext) {
      try {
        const clip = await navigator.clipboard.readText();
        if (clip.trim().length > 0) {
          setImportText(clip.trim());
          setFeedback({
            tone: 'ok',
            message: 'Kode ditempel dari clipboard. Tekan "Muat ke Slot" untuk menerapkan.',
          });
          return;
        }
        setFeedback({
          tone: 'warn',
          message: 'Clipboard masih kosong. Salin kode progres dari game lama terlebih dahulu.',
        });
        return;
      } catch {
        // Fallback hint below
      }
    }
    setFeedback({
      tone: 'warn',
      message: 'Tekan & tahan di kotak teks di bawah lalu pilih Tempel (atau Ctrl+V di PC).',
    });
  };

  const handlePickFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setFeedback({ tone: 'err', message: 'Ukuran file terlalu besar (maks 2 MB).' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      if (!content.trim()) {
        setFeedback({ tone: 'err', message: 'Isi file cadangan kosong.' });
        return;
      }
      setImportText(content.trim());
      setConfirmOverwrite(false);
      setFeedback({
        tone: 'ok',
        message: `File "${file.name}" siap dimuat. Tekan "Muat ke Slot ${activeSaveSlot}".`,
      });
    };
    reader.onerror = () => {
      setFeedback({ tone: 'err', message: 'Gagal membaca file cadangan.' });
    };
    reader.readAsText(file);
  };

  const executeImport = () => {
    if (disabled) return;
    const res = onImportSave(importText, activeSaveSlot);
    setConfirmOverwrite(false);
    if (!res.ok) {
      setFeedback({
        tone: 'err',
        message: res.error || 'Gagal memuat progres. Periksa kembali kode yang ditempel.',
      });
      return;
    }
    setImportText('');
    setExportedCode(null);
    setFeedback({
      tone: 'ok',
      message: `Progres "${res.storeName}" (Hari ke-${res.day} · ${formatRupiah(res.balance ?? 0)}) berhasil dimuat ke Slot ${res.slot}!`,
    });
    onImportedSuccess?.();
  };

  const handleRequestImport = () => {
    if (disabled) return;
    if (!importText.trim()) {
      setFeedback({
        tone: 'err',
        message: 'Tempel kode progres (TOKO1:...) atau pilih file backup terlebih dahulu.',
      });
      return;
    }
    if (slotHasProgress && !confirmOverwrite) {
      setConfirmOverwrite(true);
      return;
    }
    executeImport();
  };

  return (
    <div className="space-y-3 rounded-xl border border-stone-700/70 bg-stone-950/75 p-3">
      {/* Export / Copy Backup */}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-stone-200">
            Salin Progres (Slot {activeSaveSlot})
          </div>
          <span className="text-[10px] text-stone-400">
            Untuk pindah / update game
          </span>
        </div>
        <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            type="button"
            disabled={disabled || !canExportCurrentSlot}
            onClick={() => void handleCopyCode()}
            className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-emerald-500/45 bg-emerald-600/20 px-3 py-2 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-600/30 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
          >
            {copiedCode ? (
              <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
            ) : (
              <Copy className="h-3.5 w-3.5 shrink-0" />
            )}
            <span>{copiedCode ? 'Kode Tersalin!' : 'Simpan & Salin Kode'}</span>
          </button>

          <button
            type="button"
            disabled={disabled || !canExportCurrentSlot}
            onClick={handleDownloadJson}
            className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-stone-700 bg-stone-800 px-3 py-2 text-xs font-semibold text-stone-200 transition-colors hover:bg-stone-700 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5 text-sky-400 shrink-0" />
            <span>Simpan File (.json)</span>
          </button>
        </div>

        {exportedCode && (
          <div className="mt-2">
            <div className="mb-1 flex items-center justify-between text-[10px] text-stone-400">
              <span>Kode progres siap salin (ketuk jika ingin salin manual):</span>
              <button
                type="button"
                onClick={() => setExportedCode(null)}
                className="text-stone-400 underline hover:text-stone-200"
              >
                Tutup
              </button>
            </div>
            <textarea
              ref={exportBoxRef}
              readOnly
              rows={2}
              value={exportedCode}
              onFocus={(e) => e.currentTarget.select()}
              aria-label="Kode progres toko"
              className="font-mono-num w-full rounded-lg border border-emerald-500/35 bg-stone-900 p-2 text-[11px] text-emerald-200 focus:border-emerald-400 focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* Paste / Load Progress */}
      <div className="border-t border-stone-800/90 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-stone-200">
            Tempel &amp; Muat Progres ke Slot {activeSaveSlot}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={disabled}
              onClick={() => void handlePasteFromClipboard()}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-stone-700 bg-stone-800 px-2.5 py-1 text-[11px] font-medium text-stone-200 hover:bg-stone-700 disabled:opacity-50 whitespace-nowrap"
            >
              <ClipboardPaste className="h-3 w-3 text-sky-300" />
              <span>Tempel</span>
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-stone-700 bg-stone-800 px-2.5 py-1 text-[11px] font-medium text-stone-200 hover:bg-stone-700 disabled:opacity-50 whitespace-nowrap"
            >
              <FileUp className="h-3 w-3 text-amber-300" />
              <span>File</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.txt,.tokosave,application/json,text/plain"
              onChange={handlePickFile}
              className="hidden"
            />
          </div>
        </div>

        <textarea
          rows={3}
          disabled={disabled}
          value={importText}
          onChange={(e) => {
            setImportText(e.target.value);
            setConfirmOverwrite(false);
          }}
          placeholder="Tempel kode TOKO1:... dari game lama atau isi file .json di sini..."
          aria-label="Kotak tempel kode progres"
          className="font-mono-num mt-2 w-full rounded-xl border border-stone-700 bg-stone-900 px-3 py-2 text-xs text-stone-100 placeholder:font-sans placeholder:text-stone-500 focus:border-sky-500 focus:outline-none disabled:opacity-50"
        />

        {confirmOverwrite ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/45 bg-amber-950/45 px-3 py-2 text-xs">
            <span className="text-amber-200">
              Slot {activeSaveSlot} sudah berisi toko. Timpa dengan progres baru ini?
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmOverwrite(false)}
                className="min-h-[36px] rounded-lg border border-stone-700 bg-stone-800 px-3 py-1 text-xs font-medium text-stone-200 hover:bg-stone-700"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={executeImport}
                className="min-h-[36px] rounded-lg bg-amber-600 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-500"
              >
                Ya, Muat &amp; Timpa
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              disabled={disabled || !importText.trim()}
              onClick={handleRequestImport}
              className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-500 disabled:cursor-not-allowed disabled:bg-stone-800 disabled:text-stone-500 whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5 shrink-0" />
              <span>Muat Progres ke Slot {activeSaveSlot}</span>
            </button>
            {importText.trim().length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setImportText('');
                  setConfirmOverwrite(false);
                }}
                aria-label="Bersihkan kotak tempel"
                className="inline-flex min-h-[42px] items-center justify-center rounded-xl border border-stone-700 bg-stone-800 px-3 py-2 text-xs font-medium text-stone-300 hover:bg-stone-700"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-3 py-2 text-[11px] font-medium ${
            feedback.tone === 'ok'
              ? 'border-emerald-500/40 bg-emerald-950/50 text-emerald-200'
              : feedback.tone === 'warn'
                ? 'border-amber-500/40 bg-amber-950/50 text-amber-200'
                : 'border-rose-500/40 bg-rose-950/50 text-rose-200'
          }`}
        >
          {feedback.message}
        </div>
      )}
    </div>
  );
}
