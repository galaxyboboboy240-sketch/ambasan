import { SaveSlotId, SavedStoreState } from '../types/game';

const BACKUP_PREFIX = 'TOKO1:';

export async function copyTextSafely(text: string): Promise<boolean> {
  if (typeof window === 'undefined' || !text) return false;

  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to execCommand below (common inside iframes or strict mobile WebViews)
    }
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    textarea.style.fontSize = '16px';
    document.body.appendChild(textarea);

    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);

    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeSaveBackupCode(payload: SavedStoreState): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  return `${BACKUP_PREFIX}${uint8ToBase64(bytes)}`;
}

export function decodeSaveBackupInput(
  rawInput: string
): { ok: true; state: Partial<SavedStoreState> } | { ok: false; error: string } {
  const cleaned = rawInput
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();

  if (!cleaned) {
    return {
      ok: false,
      error: 'Tempel kode progres atau isi file simpanan terlebih dahulu.',
    };
  }

  let jsonText = cleaned;
  if (cleaned.toUpperCase().startsWith(BACKUP_PREFIX)) {
    const b64Part = cleaned
      .slice(BACKUP_PREFIX.length)
      .replace(/\s+/g, '');
    if (!b64Part) {
      return { ok: false, error: 'Kode progres kosong atau tidak lengkap.' };
    }
    try {
      const normalized = b64Part.replace(/-/g, '+').replace(/_/g, '/');
      const padLen = (4 - (normalized.length % 4)) % 4;
      const padded = normalized + '='.repeat(padLen);
      const bytes = base64ToUint8(padded);
      jsonText = new TextDecoder().decode(bytes);
    } catch {
      return {
        ok: false,
        error: 'Kode progres rusak atau terpotong. Pastikan semua karakter disalin penuh.',
      };
    }
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(jsonText);
  } catch {
    return {
      ok: false,
      error: 'Format progres tidak dikenali. Gunakan kode TOKO1:... atau file backup JSON.',
    };
  }

  if (!parsedUnknown || typeof parsedUnknown !== 'object') {
    return { ok: false, error: 'Data progres tidak valid.' };
  }

  const candidate =
    'state' in parsedUnknown &&
    parsedUnknown.state &&
    typeof parsedUnknown.state === 'object'
      ? (parsedUnknown.state as Partial<SavedStoreState>)
      : (parsedUnknown as Partial<SavedStoreState>);

  if (
    candidate.version !== 1 ||
    typeof candidate.balance !== 'number' ||
    !Number.isFinite(candidate.balance)
  ) {
    return {
      ok: false,
      error: 'Data simpanan bukan format Toko Segar 3D yang valid.',
    };
  }

  return { ok: true, state: candidate };
}

export function downloadSaveBackupFile(payload: SavedStoreState, slot: SaveSlotId): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const safeDay = Math.max(1, Math.floor(payload.day || 1));
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `toko-segar-slot-${slot}-hari-${safeDay}.json`;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 2500);
    return true;
  } catch {
    return false;
  }
}
