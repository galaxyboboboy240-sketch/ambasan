import { memo, useEffect, useRef, useState } from 'react';
import { Check, Hand, Move, PackageMinus, PackagePlus, RotateCw, Tag, X } from 'lucide-react';
import { GameHudState, HoverTarget, MAX_TROLLEY_BOXES } from '../types/game';

interface MobileControlsProps {
  hud: GameHudState;
  onMove: (x: number, z: number) => void;
  onPrimaryAction: () => void;
  onHoldStockChange: (holding: boolean) => void;
  onSecondaryAction: () => void;
  onDropBox: () => void;
  onUnloadTrolleyBox: () => void;
  onTakeFromShelf: () => void;
  onStartMoveShelf: (bayIndex: number) => void;
  onRotateMovingShelf: () => void;
  onConfirmMovingShelf: () => void;
  onCancelMovingShelf: () => void;
}

function getPrimaryActionLabel(target: HoverTarget | null, hud: GameHudState): string | null {
  if (!target) return null;
  switch (target.type) {
    case 'warehouse_trolley':
      return hud.heldBox ? 'Muat & Dorong Troli' : 'Dorong Troli';
    case 'warehouse_scanner_dock':
      return hud.heldTool === 'scanner' ? 'Simpan Pemindai' : 'Ambil Pemindai';
    case 'warehouse_rack_slot':
      if (hud.heldTool === 'scanner') {
        return target.productId ? 'Scan Produk' : null;
      }
      if (hud.heldBox) {
        return (target.warehouseSlotBoxCount ?? 0) === 0 ? 'Taruh di Rak' : null;
      }
      if (hud.heldTrolleyBoxes !== null) {
        if ((target.warehouseSlotBoxCount ?? 0) > 0) {
          return hud.heldTrolleyBoxes.length >= MAX_TROLLEY_BOXES
            ? null
            : `Muat Troli (${hud.heldTrolleyBoxes.length}/${MAX_TROLLEY_BOXES})`;
        }
        return hud.heldTrolleyBoxes.length > 0 ? 'Taruh di Rak' : null;
      }
      return (target.warehouseSlotBoxCount ?? 0) > 0 ? 'Ambil Dus' : null;
    case 'crate':
      if (hud.heldTool === 'scanner') {
        return 'Scan Produk';
      }
      if (hud.heldTrolleyBoxes !== null) {
        return hud.heldTrolleyBoxes.length >= MAX_TROLLEY_BOXES
          ? null
          : `Muat Troli (${hud.heldTrolleyBoxes.length}/${MAX_TROLLEY_BOXES})`;
      }
      return 'Ambil Kotak';
    case 'shelf_slot':
      if (hud.heldTool === 'scanner') {
        return 'Pindai Restok';
      }
      if (hud.heldBox || (hud.heldTrolleyBoxes && hud.heldTrolleyBoxes.length > 0)) {
        return 'Taruh (Tahan)';
      }
      return target.productId ? 'Ubah Harga' : null;
    case 'price_tag':
      return hud.heldTool === 'scanner' ? 'Pindai Restok' : 'Ubah Harga';
    case 'fridge_door': {
      const isFreezer = target.shelfIndex === 21 || target.prompt.includes('Freezer');
      if (isFreezer) {
        return target.fridgeDoorOpen ? 'Tutup Freezer' : 'Buka Freezer';
      }
      return target.fridgeDoorOpen ? 'Tutup Kulkas' : 'Buka Kulkas';
    }
    case 'computer':
      return 'Buka PC';
    case 'checkout_item':
      return 'Pindai';
    case 'cash_drawer':
      return hud.checkout.active && hud.checkout.allScanned ? 'Buka Laci' : null;
    case 'card_terminal':
      return hud.checkout.active && hud.checkout.allScanned ? 'Proses EDC' : null;
    case 'qris_stand':
      return hud.checkout.active && hud.checkout.allScanned ? 'Scan QRIS' : null;
    case 'door_sign':
      return hud.isStoreClosing ? 'Buka Toko' : 'Tutup Toko';
    case 'light_switch':
      return hud.lightsOn ? 'Matikan Lampu' : 'Nyalakan Lampu';
    case 'checkout_sign': {
      if (hud.ownedCheckoutCount <= 1) return null;
      const ci = typeof target.counterIndex === 'number' ? target.counterIndex : 0;
      if (ci < 0 || ci >= hud.ownedCheckoutCount) return null;
      const isOpen = hud.checkoutOpenStates[ci] !== false;
      const otherOpen = hud.checkoutOpenStates.some(
        (open, idx) => idx < hud.ownedCheckoutCount && idx !== ci && open !== false
      );
      if (isOpen && !otherOpen) return null;
      return isOpen ? `Tutup Kasir ${ci + 1}` : `Buka Kasir ${ci + 1}`;
    }
    case 'cleaning_stand_mop':
      return hud.heldTool === 'mop' ? 'Simpan Pel' : 'Ambil Pel';
    case 'cleaning_stand_broom':
      return hud.heldTool === 'broom' ? 'Simpan Sapu' : 'Ambil Sapu';
    case 'dirt_spot':
      return 'Bersihkan';
    case 'decoration':
      return !hud.heldBox && hud.heldTrolleyBoxes === null && !hud.heldTool ? 'Pindah Dekor' : null;
    default:
      return null;
  }
}

function areHeldTrolleyBoxesEqual(
  a: GameHudState['heldTrolleyBoxes'],
  b: GameHudState['heldTrolleyBoxes']
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].productId !== b[i].productId || a[i].count !== b[i].count) {
      return false;
    }
  }
  return true;
}

function areMobileHudPropsEqual(prev: MobileControlsProps, next: MobileControlsProps): boolean {
  if (
    prev.onMove !== next.onMove ||
    prev.onPrimaryAction !== next.onPrimaryAction ||
    prev.onHoldStockChange !== next.onHoldStockChange ||
    prev.onSecondaryAction !== next.onSecondaryAction ||
    prev.onDropBox !== next.onDropBox ||
    prev.onUnloadTrolleyBox !== next.onUnloadTrolleyBox ||
    prev.onTakeFromShelf !== next.onTakeFromShelf ||
    prev.onStartMoveShelf !== next.onStartMoveShelf ||
    prev.onRotateMovingShelf !== next.onRotateMovingShelf ||
    prev.onConfirmMovingShelf !== next.onConfirmMovingShelf ||
    prev.onCancelMovingShelf !== next.onCancelMovingShelf
  ) {
    return false;
  }
  const ph = prev.hud;
  const nh = next.hud;
  return (
    ph.isStoreClosing === nh.isStoreClosing &&
    ph.lightsOn === nh.lightsOn &&
    ph.ownedCheckoutCount === nh.ownedCheckoutCount &&
    ph.secondCheckoutOwned === nh.secondCheckoutOwned &&
    ph.checkoutOpenStates.length === nh.checkoutOpenStates.length &&
    ph.checkoutOpenStates.every((v, i) => v === nh.checkoutOpenStates[i]) &&
    ph.movingShelf?.bayIndex === nh.movingShelf?.bayIndex &&
    ph.movingShelf?.valid === nh.movingShelf?.valid &&
    ph.movingShelf?.reason === nh.movingShelf?.reason &&
    ph.movingDecoration?.decorationId === nh.movingDecoration?.decorationId &&
    ph.movingDecoration?.valid === nh.movingDecoration?.valid &&
    ph.movingDecoration?.reason === nh.movingDecoration?.reason &&
    ph.heldBox?.productId === nh.heldBox?.productId &&
    ph.heldBox?.count === nh.heldBox?.count &&
    areHeldTrolleyBoxesEqual(ph.heldTrolleyBoxes, nh.heldTrolleyBoxes) &&
    ph.heldTool === nh.heldTool &&
    ph.scannerSelectedProduct === nh.scannerSelectedProduct &&
    ph.checkout.active === nh.checkout.active &&
    ph.checkout.allScanned === nh.checkout.allScanned &&
    ph.checkout.paymentMethod === nh.checkout.paymentMethod &&
    ph.hoverTarget?.type === nh.hoverTarget?.type &&
    ph.hoverTarget?.shelfIndex === nh.hoverTarget?.shelfIndex &&
    ph.hoverTarget?.decorationId === nh.hoverTarget?.decorationId &&
    ph.hoverTarget?.crateId === nh.hoverTarget?.crateId &&
    ph.hoverTarget?.warehouseRackIndex === nh.hoverTarget?.warehouseRackIndex &&
    ph.hoverTarget?.warehouseSlotIndex === nh.hoverTarget?.warehouseSlotIndex &&
    ph.hoverTarget?.warehouseSlotBoxCount === nh.hoverTarget?.warehouseSlotBoxCount &&
    ph.hoverTarget?.counterIndex === nh.hoverTarget?.counterIndex &&
    ph.hoverTarget?.trolleyBoxCount === nh.hoverTarget?.trolleyBoxCount &&
    ph.hoverTarget?.productId === nh.hoverTarget?.productId &&
    ph.hoverTarget?.prompt === nh.hoverTarget?.prompt &&
    ph.hoverTarget?.secondaryPrompt === nh.hoverTarget?.secondaryPrompt &&
    ph.hoverTarget?.canTakeFromShelf === nh.hoverTarget?.canTakeFromShelf &&
    ph.hoverTarget?.fridgeDoorOpen === nh.hoverTarget?.fridgeDoorOpen &&
    ph.hoverTarget?.dirtKind === nh.hoverTarget?.dirtKind
  );
}

export const MobileControls = memo(function MobileControls({
  hud,
  onMove,
  onPrimaryAction,
  onHoldStockChange,
  onSecondaryAction,
  onDropBox,
  onUnloadTrolleyBox,
  onTakeFromShelf,
  onStartMoveShelf,
  onRotateMovingShelf,
  onConfirmMovingShelf,
  onCancelMovingShelf,
}: MobileControlsProps) {
  const padRef = useRef<HTMLDivElement | null>(null);
  const knobRef = useRef<HTMLDivElement | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const centerRef = useRef<{ cx: number; cy: number } | null>(null);
  const lastMoveRef = useRef<{ x: number; z: number }>({ x: 0, z: 0 });
  const holdPointerIdRef = useRef<number | null>(null);
  const suppressNextClickRef = useRef(false);
  const [isHoldingStock, setIsHoldingStock] = useState(false);
  const maxRadius = 38;

  const isPushingTrolley = hud.heldTrolleyBoxes !== null;
  const hasTrolleyCargo = Boolean(hud.heldTrolleyBoxes && hud.heldTrolleyBoxes.length > 0);
  const hasStockCargo = Boolean(hud.heldBox || hasTrolleyCargo);

  useEffect(() => {
    return () => {
      onMove(0, 0);
      onHoldStockChange(false);
    };
  }, [onMove, onHoldStockChange]);

  useEffect(() => {
    if (isHoldingStock && (!hasStockCargo || hud.heldTool || hud.movingShelf || hud.movingDecoration)) {
      holdPointerIdRef.current = null;
      setIsHoldingStock(false);
      onHoldStockChange(false);
    }
  }, [isHoldingStock, hasStockCargo, hud.heldTool, hud.movingShelf, hud.movingDecoration, onHoldStockChange]);

  const setKnobVisual = (x: number, y: number) => {
    if (knobRef.current) {
      knobRef.current.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    }
  };

  const emitMoveIfChanged = (x: number, z: number) => {
    const prev = lastMoveRef.current;
    if (
      (x === 0 && z === 0 && (prev.x !== 0 || prev.z !== 0)) ||
      Math.abs(x - prev.x) > 0.005 ||
      Math.abs(z - prev.z) > 0.005
    ) {
      prev.x = x;
      prev.z = z;
      onMove(x, z);
    }
  };

  const updateJoystick = (clientX: number, clientY: number) => {
    let center = centerRef.current;
    if (!center) {
      const el = padRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      center = { cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 };
      centerRef.current = center;
    }
    let dx = clientX - center.cx;
    let dy = clientY - center.cy;
    const dist = Math.hypot(dx, dy);

    if (dist > maxRadius) {
      const scale = maxRadius / dist;
      dx *= scale;
      dy *= scale;
    }

    setKnobVisual(dx, dy);

    const normX = dx / maxRadius;
    const normY = dy / maxRadius;
    const mag = Math.hypot(normX, normY);
    if (mag < 0.14) {
      emitMoveIfChanged(0, 0);
    } else {
      emitMoveIfChanged(normX, -normY);
    }
  };

  const resetJoystick = () => {
    pointerIdRef.current = null;
    centerRef.current = null;
    setKnobVisual(0, 0);
    emitMoveIfChanged(0, 0);
  };

  const primaryLabel = getPrimaryActionLabel(hud.hoverTarget, hud);
  const canHoldStock = Boolean(
    hasStockCargo && !hud.heldTool && hud.hoverTarget?.type === 'shelf_slot'
  );
  const keepHoldingStock = Boolean(
    isHoldingStock && hasStockCargo && !hud.heldTool && !hud.movingShelf && !hud.movingDecoration
  );
  const effectivePrimaryLabel = primaryLabel ?? (keepHoldingStock ? 'Menaruh ke Rak...' : null);
  const stopHoldStock = () => {
    holdPointerIdRef.current = null;
    setIsHoldingStock(false);
    onHoldStockChange(false);
    window.setTimeout(() => {
      suppressNextClickRef.current = false;
    }, 60);
  };
  const showSecondaryPrice =
    hasStockCargo &&
    hud.hoverTarget?.type === 'shelf_slot' &&
    Boolean(hud.hoverTarget.secondaryPrompt);
  const showTakeFromShelf = Boolean(hud.hoverTarget?.canTakeFromShelf);
  const movableBayIndex =
    !hud.heldBox &&
    !isPushingTrolley &&
    !hud.heldTool &&
    hud.hoverTarget?.shelfIndex !== undefined &&
    (hud.hoverTarget.type === 'shelf_slot' ||
      hud.hoverTarget.type === 'price_tag' ||
      hud.hoverTarget.type === 'fridge_door')
      ? hud.hoverTarget.shelfIndex
      : null;

  const hasHeldItem = Boolean(hud.heldBox || hud.heldTool || isPushingTrolley);
  const showUnloadTrolley = hasTrolleyCargo;
  const secondaryCount =
    (showSecondaryPrice ? 1 : 0) +
    (showTakeFromShelf ? 1 : 0) +
    (hasHeldItem ? 1 : 0) +
    (showUnloadTrolley ? 1 : 0) +
    (movableBayIndex !== null ? 1 : 0);

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex items-end justify-between safe-hud-padding safe-mobile-controls-bottom">
      {/* Left Thumb Analog Virtual Joystick */}
      <div className="pointer-events-auto flex flex-col items-start gap-2 pb-0.5">
        <div
          ref={padRef}
          onPointerDown={(e) => {
            e.stopPropagation();
            if (pointerIdRef.current !== null) return;
            pointerIdRef.current = e.pointerId;
            const rect = e.currentTarget.getBoundingClientRect();
            centerRef.current = { cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 };
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // ignore pointer capture failures on synthetic/unsupported events
            }
            updateJoystick(e.clientX, e.clientY);
          }}
          onPointerMove={(e) => {
            if (pointerIdRef.current !== e.pointerId) return;
            e.stopPropagation();
            updateJoystick(e.clientX, e.clientY);
          }}
          onPointerUp={(e) => {
            if (pointerIdRef.current !== e.pointerId) return;
            e.stopPropagation();
            resetJoystick();
          }}
          onPointerCancel={(e) => {
            if (pointerIdRef.current !== e.pointerId) return;
            resetJoystick();
          }}
          onLostPointerCapture={(e) => {
            if (pointerIdRef.current !== e.pointerId) return;
            resetJoystick();
          }}
          aria-label="Analog berjalan"
          className="touch-none-surface relative flex h-24 w-24 sm:h-28 sm:w-28 items-center justify-center rounded-full border border-stone-200/25 bg-stone-950/70 shadow-lg select-none"
        >
          <div className="h-12 w-12 sm:h-14 sm:w-14 rounded-full border border-stone-200/15" />
          <div
            ref={knobRef}
            className="absolute h-10 w-10 sm:h-11 sm:w-11 rounded-full border border-emerald-300/60 bg-emerald-500/85 shadow-md will-change-transform"
          />
        </div>
      </div>

      {/* Right Thumb Contextual Action Buttons (lifted cleanly above bottom-right watermark) */}
      <div className="pointer-events-none flex flex-col items-end safe-mobile-right-controls">
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          className="pointer-events-auto touch-none-surface flex flex-col items-end gap-1.5"
        >
        {hud.movingShelf || hud.movingDecoration ? (
          <div className="flex flex-col items-end gap-1.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRotateMovingShelf();
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-sky-300/45 bg-sky-600/95 px-3 py-2 text-xs font-bold text-white shadow-lg transition-transform duration-100 active:scale-95 whitespace-nowrap shrink-0"
              >
                <RotateCw className="h-4 w-4 shrink-0" />
                <span>Putar 90°</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCancelMovingShelf();
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-rose-300/45 bg-rose-600/95 px-3 py-2 text-xs font-bold text-white shadow-lg transition-transform duration-100 active:scale-95 whitespace-nowrap shrink-0"
              >
                <X className="h-4 w-4 shrink-0" />
                <span>Batal</span>
              </button>
            </div>
            <button
              type="button"
              disabled={!(hud.movingShelf ?? hud.movingDecoration)?.valid}
              onClick={(e) => {
                e.stopPropagation();
                onConfirmMovingShelf();
              }}
              className="inline-flex min-h-[48px] min-w-[148px] items-center justify-center gap-2 rounded-2xl border border-emerald-300/50 bg-emerald-600/95 px-4 py-2 text-sm font-bold text-white shadow-xl transition-transform duration-100 active:scale-95 disabled:cursor-not-allowed disabled:border-stone-700 disabled:bg-stone-800/90 disabled:text-stone-400 whitespace-nowrap shrink-0"
            >
              <Check className="h-4 w-4 shrink-0" />
              <span>Pasang di Sini</span>
            </button>
          </div>
        ) : (
          <>
            {secondaryCount > 0 && (
              <div
                className={`grid gap-1.5 ${
                  secondaryCount >= 2 ? 'grid-cols-2' : 'grid-cols-1'
                }`}
              >
                {showSecondaryPrice && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSecondaryAction();
                    }}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-stone-200/25 bg-stone-900/90 px-3 py-2 text-xs font-semibold text-stone-100 shadow-lg transition-transform duration-100 active:scale-95 whitespace-nowrap shrink-0"
                  >
                    <Tag className="h-3.5 w-3.5 text-amber-300 shrink-0" />
                    <span>Harga</span>
                  </button>
                )}

                {showTakeFromShelf && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onTakeFromShelf();
                    }}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-sky-300/45 bg-sky-600/95 px-3 py-2 text-xs font-semibold text-white shadow-lg transition-transform duration-100 active:scale-95 whitespace-nowrap shrink-0"
                  >
                    <PackagePlus className="h-3.5 w-3.5 shrink-0" />
                    <span>Ambil Stok</span>
                  </button>
                )}

                {movableBayIndex !== null && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onStartMoveShelf(movableBayIndex);
                    }}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-sky-400/45 bg-stone-900/92 px-3 py-2 text-xs font-semibold text-sky-300 shadow-lg transition-transform duration-100 active:scale-95 whitespace-nowrap shrink-0"
                  >
                    <Move className="h-3.5 w-3.5 shrink-0" />
                    <span>Pindah</span>
                  </button>
                )}

                {showUnloadTrolley && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onUnloadTrolleyBox();
                    }}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-amber-300/45 bg-amber-600/95 px-3 py-2 text-xs font-semibold text-white shadow-lg transition-transform duration-100 active:scale-95 whitespace-nowrap shrink-0"
                  >
                    <PackageMinus className="h-3.5 w-3.5 shrink-0" />
                    <span>Turun 1 Dus</span>
                  </button>
                )}

                {hasHeldItem && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDropBox();
                    }}
                    className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold text-white shadow-lg transition-transform duration-100 active:scale-95 whitespace-nowrap shrink-0 ${
                      isPushingTrolley
                        ? 'border-sky-300/45 bg-sky-600/95'
                        : hud.heldTool
                          ? 'border-teal-300/45 bg-teal-600/95'
                          : 'border-amber-300/45 bg-amber-600/95'
                    } ${secondaryCount % 2 === 1 && secondaryCount >= 3 ? 'col-span-2' : ''}`}
                  >
                    <PackageMinus className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {isPushingTrolley
                        ? 'Parkir Troli'
                        : hud.heldTool === 'scanner'
                          ? 'Simpan Pemindai'
                          : hud.heldTool
                            ? 'Simpan Alat'
                            : 'Taruh Kotak'}
                    </span>
                  </button>
                )}
              </div>
            )}

            {effectivePrimaryLabel && (
              <button
                type="button"
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  if (!canHoldStock) {
                    suppressNextClickRef.current = false;
                    return;
                  }
                  e.preventDefault();
                  suppressNextClickRef.current = true;
                  holdPointerIdRef.current = e.pointerId;
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {
                    // ignore pointer capture failures
                  }
                  onPrimaryAction();
                  setIsHoldingStock(true);
                  onHoldStockChange(true);
                }}
                onPointerUp={(e) => {
                  if (holdPointerIdRef.current !== e.pointerId) return;
                  e.stopPropagation();
                  stopHoldStock();
                }}
                onPointerCancel={(e) => {
                  if (holdPointerIdRef.current !== e.pointerId) return;
                  stopHoldStock();
                }}
                onLostPointerCapture={(e) => {
                  if (holdPointerIdRef.current !== e.pointerId) return;
                  stopHoldStock();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (suppressNextClickRef.current) {
                    suppressNextClickRef.current = false;
                    return;
                  }
                  onPrimaryAction();
                }}
                className={`touch-none-surface select-none inline-flex min-h-[48px] min-w-[144px] items-center justify-center gap-2 rounded-2xl border px-4 py-2.5 text-sm font-bold text-white shadow-xl transition-transform duration-100 whitespace-nowrap shrink-0 ${
                  keepHoldingStock
                    ? 'scale-95 border-emerald-200 bg-emerald-500 ring-2 ring-emerald-300/60'
                    : 'border-emerald-300/45 bg-emerald-600/95 active:scale-95'
                }`}
              >
                <Hand className="h-4 w-4 shrink-0" />
                <span>{effectivePrimaryLabel}</span>
              </button>
            )}
          </>
        )}
        </div>
      </div>
    </div>
  );
}, areMobileHudPropsEqual);
