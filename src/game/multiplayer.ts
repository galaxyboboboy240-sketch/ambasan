import Peer, { DataConnection } from 'peerjs';
import {
  CoopPlayerInfo,
  CoopRole,
  CoopSimSnapshot,
  CoopStoreAction,
  CoopStoreSnapshot,
  HeldBoxState,
  HeldToolType,
  ProductId,
} from '../types/game';
import { CoopRoomAuthority, generateRoomCode } from './coopAuthority';

export interface RoomJoinedPayload {
  roomCode: string;
  playerId: string;
  isHost: boolean;
  hostId: string;
  stateVersion: number;
  players: CoopPlayerInfo[];
  store: CoopStoreSnapshot;
  sim: CoopSimSnapshot;
}

export interface StoreEventPayload {
  stateVersion: number;
  actorId: string;
  actorName: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  action: any;
  balance: number;
  dayExpenses: number;
  dayRevenue: number;
  dayCustomersServed: number;
  dayItemsSold: number;
  dayProductSales: Record<ProductId, number>;
  storeXp?: number;
  players?: CoopPlayerInfo[];
}

export interface MultiplayerCallbacks {
  onJoined: (payload: RoomJoinedPayload) => void;
  onRoomError: (message: string) => void;
  onPlayerJoined: (player: CoopPlayerInfo, players: CoopPlayerInfo[]) => void;
  onPlayerLeft: (payload: {
    playerId: string;
    playerName: string;
    hostId: string;
    promotedHostId: string | null;
    players: CoopPlayerInfo[];
  }) => void;
  onPlayerMoved: (payload: {
    playerId: string;
    x: number;
    y: number;
    z: number;
    yaw: number;
    heldBox: HeldBoxState | null;
    heldTrolleyBoxes?: HeldBoxState[] | null;
    heldTool?: HeldToolType | null;
  }) => void;
  onStoreEvent: (payload: StoreEventPayload) => void;
  onStoreRejected: (reason: string) => void;
  onSimCustomerTook: (payload: {
    shelfIndex: number;
    slotIndex: number;
    productId: ProductId | null;
    count: number;
  }) => void;
  onSimSnapshot: (snapshot: CoopSimSnapshot) => void;
  onConnectionChange: (connected: boolean) => void;
}

type TransportMode = 'ws' | 'p2p';

const PEER_PREFIX = 'tokosegar3d-';
const EXTRA_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.relay.metered.ca:80' },
];
// Tight backpressure cap so stale positions/snapshots drop immediately on weak networks
// instead of queuing seconds of bufferbloat ahead of kasir/rak actions.
const VOLATILE_BACKPRESSURE_LIMIT = 16384;
const WS_VOLATILE_BACKPRESSURE_LIMIT = 24576;
// PeerJS `serialization: 'json'` enforces a hard 16,300-byte MTU without built-in chunking.
// Split any larger JSON payload (e.g. room:joined with full store/history or large sim:snapshot)
// into safe 6,000-char frames so large stores never silently fail to transmit.
const PEER_JSON_CHUNK_CHAR_LIMIT = 6000;

interface HostPeerEntry {
  playerId: string | null;
  conn: DataConnection;
  createdAt: number;
  lastHeardAt: number;
}

interface ChunkAssemblyState {
  parts: (string | undefined)[];
  received: number;
  total: number;
  createdAt: number;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private peer: Peer | null = null;
  private hostConnections = new Map<string, HostPeerEntry>();
  private guestConn: DataConnection | null = null;
  private authority: CoopRoomAuthority | null = null;
  private transportMode: TransportMode | null = null;
  private transportDetectPromise: Promise<TransportMode> | null = null;
  private resolvedIceServers: RTCIceServer[] | null = null;
  private iceServersPromise: Promise<RTCIceServer[]> | null = null;
  private monitoredPeerConnections = new WeakSet<RTCPeerConnection>();
  private hostStateProvider: (() => { store: CoopStoreSnapshot; sim: CoopSimSnapshot }) | null =
    null;

  private callbacks: MultiplayerCallbacks;
  private role: CoopRole = 'solo';
  private roomCode: string | null = null;
  private playerId: string | null = null;
  private playerName = 'Pemain';
  private pendingCreateStore: CoopStoreSnapshot | null = null;
  private pendingJoinCode: string | null = null;
  private lastMoveSentAt = 0;
  private lastSentX = Number.NaN;
  private lastSentY = Number.NaN;
  private lastSentZ = Number.NaN;
  private lastSentYaw = Number.NaN;
  private manualDisconnect = false;
  private connectSeq = 0;
  private reconnectTimer: number | null = null;
  private connectTimeoutTimer: number | null = null;
  private retryDelayTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private signalingReconnectTimer: number | null = null;
  private hostWatchdogTimer: number | null = null;
  private hostSignalingDownSince = 0;
  private hostSignalingRetryCount = 0;
  private wsReconnectAttempts = 0;
  private chunkSeq = 0;
  private lastPongAt = 0;
  private p2pReconnectAttempts = 0;
  private p2pGraceTimers = new Map<string, number>();
  private rttMs = 0;
  private lastVolatileDropAt = 0;
  private lastWsSyncSentAt = 0;
  private lastWsSyncActiveId: string | null = null;

  constructor(callbacks: MultiplayerCallbacks) {
    this.callbacks = callbacks;

    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', this.handleWindowUnload);
      window.addEventListener('beforeunload', this.handleWindowUnload);
      window.addEventListener('focus', this.handleResumeWake);
      window.addEventListener('pageshow', this.handleResumeWake);
      window.addEventListener('online', this.handleResumeWake);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  private handleWindowUnload = (event?: PageTransitionEvent | BeforeUnloadEvent) => {
    // Ignore bfcache / Android tab-freeze transitions so 25s reconnect grace stays intact
    if (event && 'persisted' in event && event.persisted) return;
    if (this.isActiveCoop()) {
      this.leaveRoom();
    }
  };

  private handleVisibilityChange = () => {
    if (typeof document !== 'undefined' && !document.hidden) {
      this.handleResumeWake();
    }
  };

  private handleResumeWake = () => {
    if (this.manualDisconnect || !this.isActiveCoop() || !this.roomCode) return;

    // Grant fresh retry budget whenever Android wakes from sleep, lock-screen, or app-switch
    this.wsReconnectAttempts = 0;
    this.p2pReconnectAttempts = 0;

    if (this.transportMode === 'p2p') {
      if (this.role === 'host' && this.authority) {
        const peer = this.peer;
        if (!peer || peer.destroyed) {
          this.recreateHostSignalingPeer(this.roomCode);
          this.scheduleHostSignalingRetry(this.roomCode);
        } else if (peer.disconnected || !peer.open) {
          try {
            peer.reconnect();
          } catch {
            // Let retry loop recover cleanly
          }
          this.scheduleHostSignalingRetry(this.roomCode);
        }
      } else if (
        this.role === 'guest' &&
        (!this.guestConn || !this.guestConn.open) &&
        this.connectTimeoutTimer === null
      ) {
        this.clearReconnectTimer();
        this.scheduleGuestP2PReconnect(this.roomCode, true);
      }
      return;
    }

    if (
      this.transportMode === 'ws' &&
      (!this.ws || this.ws.readyState === WebSocket.CLOSED)
    ) {
      this.clearReconnectTimer();
      const savedCode = this.roomCode;
      const savedRole = this.role;
      const savedPlayerId = this.playerId;
      if (savedRole === 'host') {
        const snapshotState = this.hostStateProvider?.();
        this.connectSocket(() => {
          this.sendRaw({
            type: 'room:rehost',
            roomCode: savedCode,
            playerId: savedPlayerId,
            playerName: this.playerName,
            store: snapshotState?.store ?? this.pendingCreateStore,
            sim: snapshotState?.sim,
          });
        }, true);
      } else if (savedRole === 'guest') {
        this.connectSocket(() => {
          this.sendRaw({
            type: 'room:join',
            roomCode: savedCode,
            playerName: this.playerName,
            reconnectPlayerId: savedPlayerId ?? undefined,
          });
        }, true);
      }
    }
  };

  public getRole(): CoopRole {
    return this.role;
  }

  public getRoomCode(): string | null {
    return this.roomCode;
  }

  public getPlayerId(): string | null {
    return this.playerId;
  }

  public getPlayerName(): string {
    return this.playerName;
  }

  public setHostStateProvider(
    provider: (() => { store: CoopStoreSnapshot; sim: CoopSimSnapshot }) | null
  ) {
    this.hostStateProvider = provider;
  }

  public isConnected(): boolean {
    if (this.transportMode === 'p2p') {
      if (this.role === 'host') {
        return this.authority !== null && !this.manualDisconnect;
      }
      if (this.role === 'guest') {
        return this.guestConn !== null && this.guestConn.open;
      }
      return false;
    }
    if (this.role === 'host' && this.roomCode && !this.manualDisconnect) {
      return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
    }
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public isActiveCoop(): boolean {
    return this.role !== 'solo' && this.roomCode !== null;
  }

  public getRttMs(): number {
    return Math.round(this.rttMs);
  }

  private getMaxHostBufferedAmount(): number {
    if (this.transportMode === 'p2p') {
      let maxBuffered = 0;
      this.hostConnections.forEach((entry) => {
        if (!entry.playerId || !entry.conn.open) return;
        const dc = (entry.conn as unknown as { dataChannel?: RTCDataChannel }).dataChannel;
        if (dc && dc.bufferedAmount > maxBuffered) {
          maxBuffered = dc.bufferedAmount;
        }
      });
      return maxBuffered;
    }
    return this.ws ? this.ws.bufferedAmount : 0;
  }

  private getActiveBufferedAmount(): number {
    if (this.role === 'host') {
      return this.getMaxHostBufferedAmount();
    }
    if (this.transportMode === 'p2p' && this.guestConn?.open) {
      const dc = (this.guestConn as unknown as { dataChannel?: RTCDataChannel }).dataChannel;
      return dc ? dc.bufferedAmount : 0;
    }
    return this.ws ? this.ws.bufferedAmount : 0;
  }

  public getRecommendedSimInterval(): number {
    const buffered = this.getMaxHostBufferedAmount();
    const recentlyDropped = performance.now() - this.lastVolatileDropAt < 1800;
    if (buffered > 8192 || recentlyDropped) return 0.34;
    if (buffered > 3072 || this.rttMs > 220) return 0.24;
    return 0.15;
  }

  private getRecommendedMoveIntervalMs(): number {
    const buffered = this.getActiveBufferedAmount();
    const recentlyDropped = performance.now() - this.lastVolatileDropAt < 1500;
    if (buffered > 6144 || recentlyDropped || this.rttMs > 210) return 95;
    if (buffered > 2560 || this.rttMs > 120) return 75;
    return 55;
  }

  private getConfiguredWsUrl(): string {
    const raw = (import.meta.env.VITE_WS_URL || '').trim();
    if (!raw) return '';

    let normalized = raw;
    if (normalized.startsWith('https://')) {
      normalized = 'wss://' + normalized.slice('https://'.length);
    } else if (normalized.startsWith('http://')) {
      normalized = 'ws://' + normalized.slice('http://'.length);
    } else if (!normalized.startsWith('wss://') && !normalized.startsWith('ws://')) {
      const isLocal = normalized.startsWith('localhost') || normalized.startsWith('127.0.0.1');
      normalized = `${isLocal ? 'ws' : 'wss'}://${normalized}`;
    }

    try {
      const url = new URL(normalized);
      if (!url.pathname || url.pathname === '/') {
        url.pathname = '/ws';
      }
      return url.toString();
    } catch {
      return normalized.endsWith('/ws') ? normalized : `${normalized.replace(/\/+$/, '')}/ws`;
    }
  }

  private getWsUrl(): string {
    const configured = this.getConfiguredWsUrl();
    if (configured) return configured;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }

  private async resolveTransport(): Promise<TransportMode> {
    if (this.transportMode) return this.transportMode;
    if (this.getConfiguredWsUrl()) {
      this.transportMode = 'ws';
      return 'ws';
    }
    if (this.transportDetectPromise) {
      return this.transportDetectPromise;
    }

    this.transportDetectPromise = (async () => {
      try {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 900);
        const res = await fetch('/api/health', {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal,
        });
        window.clearTimeout(timer);
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          const data = (await res.json()) as { ok?: boolean };
          if (data && data.ok === true) {
            this.transportMode = 'ws';
            return 'ws';
          }
        }
      } catch {
        // Static hosting (e.g. Netlify) without Node backend
      }
      this.transportMode = 'p2p';
      return 'p2p';
    })();

    return this.transportDetectPromise;
  }

  // ==================== WEBSOCKET TRANSPORT ====================

  private connectSocket(onOpenPayload: () => void, preserveRoomState = false) {
    this.clearTimers();
    this.manualDisconnect = false;
    this.cleanupConnectionsOnly(preserveRoomState);

    const ws = new WebSocket(this.getWsUrl());
    this.ws = ws;

    ws.onopen = () => {
      this.lastPongAt = Date.now();
      this.wsReconnectAttempts = 0;
      this.callbacks.onConnectionChange(true);
      onOpenPayload();

      let lastWsTick = Date.now();
      this.heartbeatTimer = window.setInterval(() => {
        if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
        const now = Date.now();
        if (now - lastWsTick > 18000) {
          this.lastPongAt = Math.max(this.lastPongAt, now - 16000);
        }
        lastWsTick = now;
        if (now - this.lastPongAt > 42000) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          return;
        }
        this.sendRaw({ type: 'ping', t: now });
      }, 12000);
    };

    ws.onmessage = (event) => {
      this.lastPongAt = Date.now();
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.type === 'pong') {
        if (typeof msg.t === 'number') {
          const sample = Math.max(0, Math.min(3000, Date.now() - msg.t));
          this.rttMs = this.rttMs === 0 ? sample : this.rttMs * 0.65 + sample * 0.35;
        }
        return;
      }
      this.handleIncomingServerMessage(msg);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.clearHeartbeat();
      this.callbacks.onConnectionChange(false);
      if (this.manualDisconnect || !this.roomCode || this.role === 'solo') return;

      const savedCode = this.roomCode;
      const savedRole = this.role;
      const savedPlayerId = this.playerId;
      const isPausedOrOffline =
        (typeof document !== 'undefined' && document.hidden) ||
        (typeof navigator !== 'undefined' && navigator.onLine === false);

      if (!isPausedOrOffline && this.wsReconnectAttempts >= 20) {
        this.callbacks.onRoomError(
          savedRole === 'host'
            ? 'Koneksi ke server Co-op terputus terlalu lama.'
            : 'Koneksi ke server room terputus.'
        );
        return;
      }

      if (!isPausedOrOffline) {
        this.wsReconnectAttempts += 1;
      }
      const delayMs = isPausedOrOffline
        ? 4500
        : Math.min(6000, 1000 + this.wsReconnectAttempts * 450);

      this.clearReconnectTimer();
      this.reconnectTimer = window.setTimeout(() => {
        this.reconnectTimer = null;
        if (this.manualDisconnect || !savedCode || this.role !== savedRole) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          // Wait quietly for the browser 'online' event via handleResumeWake
          return;
        }
        if (savedRole === 'host') {
          const snapshotState = this.hostStateProvider?.();
          this.connectSocket(() => {
            this.sendRaw({
              type: 'room:rehost',
              roomCode: savedCode,
              playerId: savedPlayerId,
              playerName: this.playerName,
              store: snapshotState?.store ?? this.pendingCreateStore,
              sim: snapshotState?.sim,
            });
          }, true);
        } else {
          this.connectSocket(() => {
            this.sendRaw({
              type: 'room:join',
              roomCode: savedCode,
              playerName: this.playerName,
              reconnectPlayerId: savedPlayerId ?? undefined,
            });
          }, true);
        }
      }, delayMs);
    };

    ws.onerror = () => {
      if (!this.roomCode) {
        this.callbacks.onRoomError('Gagal menghubungi server multiplayer.');
      }
    };
  }

  private handleIncomingServerMessage(msg: Record<string, unknown>) {
    const type = String(msg.type || '');
    switch (type) {
      case 'room:joined': {
        const payload = msg as unknown as RoomJoinedPayload;
        this.roomCode = payload.roomCode;
        this.playerId = payload.playerId;
        this.role = payload.isHost ? 'host' : 'guest';
        this.pendingCreateStore = null;
        this.pendingJoinCode = null;
        this.p2pReconnectAttempts = 0;
        this.wsReconnectAttempts = 0;
        try {
          localStorage.setItem('toko_segar_last_coop_room', payload.roomCode);
        } catch {
          // ignore
        }
        this.callbacks.onJoined(payload);
        break;
      }
      case 'room:error': {
        this.callbacks.onRoomError(String(msg.message || 'Gagal terhubung ke room.'));
        break;
      }
      case 'player:joined': {
        this.callbacks.onPlayerJoined(
          msg.player as CoopPlayerInfo,
          msg.players as CoopPlayerInfo[]
        );
        break;
      }
      case 'player:left': {
        const leftPayload = msg as unknown as {
          playerId: string;
          playerName: string;
          hostId: string;
          promotedHostId: string | null;
          players: CoopPlayerInfo[];
        };
        if (leftPayload.promotedHostId && leftPayload.promotedHostId === this.playerId) {
          this.role = 'host';
        }
        this.callbacks.onPlayerLeft(leftPayload);
        break;
      }
      case 'player:moved': {
        this.callbacks.onPlayerMoved(
          msg as unknown as {
            playerId: string;
            x: number;
            y: number;
            z: number;
            yaw: number;
            heldBox: HeldBoxState | null;
            heldTrolleyBoxes?: HeldBoxState[] | null;
            heldTool?: HeldToolType | null;
          }
        );
        break;
      }
      case 'store:event': {
        this.callbacks.onStoreEvent(msg as unknown as StoreEventPayload);
        break;
      }
      case 'store:rejected': {
        this.callbacks.onStoreRejected(String(msg.reason || 'Aksi ditolak server.'));
        break;
      }
      case 'sim:customer_took': {
        this.callbacks.onSimCustomerTook(
          msg as unknown as {
            shelfIndex: number;
            slotIndex: number;
            productId: ProductId | null;
            count: number;
          }
        );
        break;
      }
      case 'sim:snapshot': {
        if (msg.snapshot) {
          this.callbacks.onSimSnapshot(msg.snapshot as CoopSimSnapshot);
        }
        break;
      }
    }
  }

  // ==================== PEERJS WEBRTC P2P TRANSPORT (NETLIFY) ====================

  private getStaticIceServers(): RTCIceServer[] {
    const servers: RTCIceServer[] = [...EXTRA_STUN_SERVERS];

    const customJson = (import.meta.env.VITE_ICE_SERVERS_JSON || '').trim();
    if (customJson) {
      try {
        const parsed = JSON.parse(customJson) as RTCIceServer[];
        if (Array.isArray(parsed)) {
          servers.push(...parsed.filter((item) => item && item.urls));
        }
      } catch {
        // Ignore invalid VITE_ICE_SERVERS_JSON
      }
    }

    const customTurnUrl = (import.meta.env.VITE_TURN_URL || '').trim();
    if (customTurnUrl) {
      const turnEntry: RTCIceServer = { urls: customTurnUrl };
      const turnUser = (import.meta.env.VITE_TURN_USERNAME || '').trim();
      const turnCred = (import.meta.env.VITE_TURN_CREDENTIAL || '').trim();
      if (turnUser) turnEntry.username = turnUser;
      if (turnCred) turnEntry.credential = turnCred;
      servers.push(turnEntry);
    }

    return servers;
  }

  private dedupeIceServers(servers: RTCIceServer[]): RTCIceServer[] {
    const seen = new Set<string>();
    const out: RTCIceServer[] = [];
    for (const s of servers) {
      if (!s || !s.urls) continue;
      const key = `${JSON.stringify(s.urls)}|${s.username ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(s);
    }
    return out;
  }

  private async resolveIceServers(): Promise<RTCIceServer[]> {
    if (this.resolvedIceServers) return this.resolvedIceServers;
    const baseServers = this.getStaticIceServers();
    const credsUrl = (import.meta.env.VITE_TURN_CREDENTIALS_URL || '').trim();
    if (this.iceServersPromise) return this.iceServersPromise;

    this.iceServersPromise = (async () => {
      const fetchIceList = async (url: string, timeoutMs: number): Promise<RTCIceServer[]> => {
        try {
          const controller = new AbortController();
          const timer = window.setTimeout(() => controller.abort(), timeoutMs);
          const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
          window.clearTimeout(timer);
          if (!res.ok) return [];
          const ctype = (res.headers.get('content-type') || '').toLowerCase();
          if (!ctype.includes('application/json')) return [];
          const data = (await res.json()) as unknown;
          const dynamicList = Array.isArray(data)
            ? (data as RTCIceServer[])
            : data && typeof data === 'object' && Array.isArray((data as { iceServers?: unknown }).iceServers)
              ? ((data as { iceServers: RTCIceServer[] }).iceServers)
              : [];
          return dynamicList.filter((item) => item && item.urls);
        } catch {
          return [];
        }
      };

      const dynamicSources: RTCIceServer[] = [];
      if (credsUrl) {
        dynamicSources.push(...(await fetchIceList(credsUrl, 1600)));
      }
      if (typeof window !== 'undefined' && window.location.protocol.startsWith('http')) {
        dynamicSources.push(...(await fetchIceList('/api/ice-servers', 1100)));
      }

      if (dynamicSources.length > 0) {
        this.resolvedIceServers = this.dedupeIceServers([
          ...dynamicSources,
          ...baseServers,
          ...EXTRA_STUN_SERVERS,
        ]);
        return this.resolvedIceServers;
      }

      this.resolvedIceServers = this.dedupeIceServers(baseServers);
      return this.resolvedIceServers;
    })();

    return this.iceServersPromise;
  }

  private getPeerConnection(conn: DataConnection): RTCPeerConnection | null {
    return (conn as unknown as { peerConnection?: RTCPeerConnection }).peerConnection ?? null;
  }

  private createPeerInstance(peerId?: string): Peer {
    const iceServers = this.resolvedIceServers ?? this.getStaticIceServers();
    const peerHost = (import.meta.env.VITE_PEER_HOST || '').trim();
    const peerPortRaw = Number((import.meta.env.VITE_PEER_PORT || '').trim());
    const peerPath = (import.meta.env.VITE_PEER_PATH || '').trim();

    const options: Record<string, unknown> = {
      debug: 0,
      secure: window.location.protocol === 'https:',
      pingInterval: 5000,
      config: {
        sdpSemantics: 'unified-plan',
        bundlePolicy: 'max-bundle',
        iceCandidatePoolSize: 4,
        iceTransportPolicy: 'all',
        iceServers,
      },
    };
    if (peerHost) options.host = peerHost;
    if (Number.isFinite(peerPortRaw) && peerPortRaw > 0) options.port = peerPortRaw;
    if (peerPath) options.path = peerPath;

    return peerId ? new Peer(peerId, options) : new Peer(options);
  }

  private isChannelCongested(conn: DataConnection): boolean {
    const dc = (conn as unknown as { dataChannel?: RTCDataChannel }).dataChannel;
    return dc !== undefined && dc.bufferedAmount > VOLATILE_BACKPRESSURE_LIMIT;
  }

  private sendPeerJson(conn: DataConnection, payload: unknown, volatile = false) {
    if (!conn.open) return;
    if (volatile && this.isChannelCongested(conn)) {
      this.lastVolatileDropAt = performance.now();
      return;
    }
    try {
      const serialized = JSON.stringify(payload);
      if (serialized.length <= PEER_JSON_CHUNK_CHAR_LIMIT) {
        conn.send(payload);
        return;
      }
      if (volatile && serialized.length > 48000) {
        this.lastVolatileDropAt = performance.now();
        return;
      }
      const chunkId = `${Date.now().toString(36)}_${++this.chunkSeq}`;
      const total = Math.ceil(serialized.length / PEER_JSON_CHUNK_CHAR_LIMIT);
      for (let idx = 0; idx < total; idx++) {
        if (!conn.open) return;
        const part = serialized.slice(
          idx * PEER_JSON_CHUNK_CHAR_LIMIT,
          (idx + 1) * PEER_JSON_CHUNK_CHAR_LIMIT
        );
        conn.send({
          __pChunkId: chunkId,
          __pIdx: idx,
          __pTotal: total,
          __pData: part,
        });
      }
    } catch {
      // Ignore send errors on closing channel
    }
  }

  private createPeerChunkDecoder(onMessage: (msg: Record<string, unknown>) => void) {
    const chunkBuffers = new Map<string, ChunkAssemblyState>();
    return (raw: unknown) => {
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as Record<string, unknown>;
      if (typeof msg.__pChunkId === 'string') {
        const chunkId = msg.__pChunkId;
        const idx = Number(msg.__pIdx);
        const total = Number(msg.__pTotal);
        const data = typeof msg.__pData === 'string' ? msg.__pData : '';
        if (!Number.isInteger(idx) || !Number.isInteger(total) || total <= 0 || idx < 0 || idx >= total) {
          return;
        }
        const now = Date.now();
        if (chunkBuffers.size > 6) {
          chunkBuffers.forEach((buf, key) => {
            if (now - buf.createdAt > 10000) chunkBuffers.delete(key);
          });
          while (chunkBuffers.size >= 20) {
            const oldestKey = chunkBuffers.keys().next().value as string | undefined;
            if (!oldestKey) break;
            chunkBuffers.delete(oldestKey);
          }
        }
        let entry = chunkBuffers.get(chunkId);
        if (!entry) {
          entry = {
            parts: new Array<string | undefined>(total),
            received: 0,
            total,
            createdAt: now,
          };
          chunkBuffers.set(chunkId, entry);
        }
        if (entry.parts[idx] === undefined) {
          entry.parts[idx] = data;
          entry.received += 1;
        }
        if (entry.received >= entry.total) {
          chunkBuffers.delete(chunkId);
          try {
            const parsed = JSON.parse(entry.parts.join('')) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object') {
              onMessage(parsed);
            }
          } catch {
            // Ignore malformed chunked payload
          }
        }
        return;
      }
      onMessage(msg);
    };
  }

  private broadcastP2P(payload: unknown, excludePeerConnId?: string, volatile = false) {
    this.hostConnections.forEach((entry, connKey) => {
      if (excludePeerConnId && connKey === excludePeerConnId) return;
      if (entry.playerId && entry.conn.open) {
        this.sendPeerJson(entry.conn, payload, volatile);
      }
    });
  }

  private countOpenHostConnections(): number {
    let openCount = 0;
    this.hostConnections.forEach((entry) => {
      if (entry.conn.open) {
        openCount += 1;
      }
    });
    return openCount;
  }

  private startHostP2P(
    playerName: string,
    store: CoopStoreSnapshot,
    attempt = 0,
    signalingAttempt = 0
  ) {
    this.clearTimers();
    this.manualDisconnect = false;
    this.cleanupConnectionsOnly();

    if (attempt >= 5) {
      this.callbacks.onRoomError('Gagal membuat kode room unik. Silakan coba lagi.');
      return;
    }

    const code = generateRoomCode();
    const peerId = `${PEER_PREFIX}${code}`;
    const peer = this.createPeerInstance(peerId);
    this.peer = peer;
    this.hostSignalingDownSince = 0;
    this.hostSignalingRetryCount = 0;

    let opened = false;
    const retryInitialHost = (fallbackMsg: string) => {
      if (this.manualDisconnect || this.peer !== peer) return;
      this.clearConnectTimeout();
      this.cleanupConnectionsOnly();
      if (signalingAttempt < 2) {
        this.retryDelayTimer = window.setTimeout(() => {
          if (!this.manualDisconnect) {
            this.startHostP2P(playerName, store, attempt, signalingAttempt + 1);
          }
        }, 900);
        return;
      }
      this.callbacks.onRoomError(fallbackMsg);
    };

    this.connectTimeoutTimer = window.setTimeout(() => {
      if (!opened && this.peer === peer) {
        retryInitialHost(
          'Koneksi ke server sinyal Co-op timeout. Periksa koneksi internetmu lalu coba lagi.'
        );
      }
    }, 14000);

    const bindHostPeer = (activePeer: Peer, initiallyOpened: boolean) => {
      let peerOpened = initiallyOpened;

      activePeer.on('open', () => {
        if (this.peer !== activePeer) return;
        this.clearSignalingReconnect();
        this.hostSignalingDownSince = 0;
        this.hostSignalingRetryCount = 0;
        if (peerOpened) {
          // Recovered signaling WebSocket after a transient disconnect
          return;
        }
        peerOpened = true;
        opened = true;
        this.clearConnectTimeout();

        if (!this.authority) {
          const authority = new CoopRoomAuthority(code, playerName, store);
          this.authority = authority;
          this.roomCode = code;
          this.playerId = authority.hostId;
          this.role = 'host';
          this.pendingCreateStore = null;
          try {
            localStorage.setItem('toko_segar_last_coop_room', code);
          } catch {
            // ignore
          }

          this.callbacks.onConnectionChange(true);
          this.callbacks.onJoined({
            roomCode: code,
            playerId: authority.hostId,
            isHost: true,
            hostId: authority.hostId,
            stateVersion: authority.stateVersion,
            players: authority.getPlayers(),
            store: authority.store,
            sim: authority.sim,
          });
        }
        this.startHostWatchdog(code);
      });

      activePeer.on('connection', (conn) => {
        if (this.peer !== activePeer || !this.authority) {
          conn.close();
          return;
        }
        this.attachHostGuestConnection(conn);
      });

      activePeer.on('disconnected', () => {
        if (this.manualDisconnect || this.peer !== activePeer) return;
        if (this.hostSignalingDownSince === 0) {
          this.hostSignalingDownSince = Date.now();
        }
        this.scheduleHostSignalingRetry(code);
      });

      activePeer.on('error', (err) => {
        if (this.peer !== activePeer) return;
        if (err.type === 'unavailable-id' && !opened) {
          this.cleanupConnectionsOnly();
          this.startHostP2P(playerName, store, attempt + 1, signalingAttempt);
          return;
        }
        if (!opened) {
          retryInitialHost(
            'Gagal membuka room Co-op Online. Pastikan koneksi internet aktif dan coba lagi.'
          );
          return;
        }
        // After room is already live, NEVER abandon the room on signaling glitches.
        // Mark signaling down and let retry/watchdog recover or reclaim the same room code.
        if (!this.manualDisconnect) {
          if (this.hostSignalingDownSince === 0) {
            this.hostSignalingDownSince = Date.now();
          }
          this.scheduleHostSignalingRetry(code);
        }
      });
    };

    bindHostPeer(peer, false);
  }

  private recreateHostSignalingPeer(code: string) {
    if (this.manualDisconnect || this.role !== 'host' || !this.authority) return;
    if (this.countOpenHostConnections() > 0 && this.peer && !this.peer.destroyed) {
      // Never kill active P2P DataConnections just to reset signaling
      return;
    }

    const oldPeer = this.peer;
    this.peer = null;
    if (oldPeer) {
      try {
        oldPeer.destroy();
      } catch {
        // Ignore
      }
    }

    const peerId = `${PEER_PREFIX}${code}`;
    const freshPeer = this.createPeerInstance(peerId);
    this.peer = freshPeer;
    this.hostSignalingRetryCount = 0;

    freshPeer.on('open', () => {
      if (this.peer !== freshPeer) return;
      this.clearSignalingReconnect();
      this.hostSignalingDownSince = 0;
      this.hostSignalingRetryCount = 0;
    });

    freshPeer.on('connection', (conn) => {
      if (this.peer !== freshPeer || !this.authority) {
        conn.close();
        return;
      }
      this.attachHostGuestConnection(conn);
    });

    freshPeer.on('disconnected', () => {
      if (this.manualDisconnect || this.peer !== freshPeer) return;
      if (this.hostSignalingDownSince === 0) {
        this.hostSignalingDownSince = Date.now();
      }
      this.scheduleHostSignalingRetry(code);
    });

    freshPeer.on('error', () => {
      if (this.manualDisconnect || this.peer !== freshPeer) return;
      if (this.hostSignalingDownSince === 0) {
        this.hostSignalingDownSince = Date.now();
      }
      this.scheduleHostSignalingRetry(code);
    });
  }

  private scheduleHostSignalingRetry(code: string) {
    if (this.manualDisconnect || this.role !== 'host' || !this.authority) return;
    if (this.signalingReconnectTimer !== null) return;

    const runAttempt = () => {
      this.signalingReconnectTimer = null;
      if (this.manualDisconnect || this.role !== 'host' || !this.authority) return;
      const peer = this.peer;

      if (!peer || peer.destroyed) {
        this.recreateHostSignalingPeer(code);
        this.signalingReconnectTimer = window.setTimeout(runAttempt, 5000);
        return;
      }

      if (peer.open && !peer.disconnected) {
        this.hostSignalingDownSince = 0;
        this.hostSignalingRetryCount = 0;
        return;
      }

      this.hostSignalingRetryCount += 1;
      const downElapsed = this.hostSignalingDownSince > 0 ? Date.now() - this.hostSignalingDownSince : 0;

      // If PeerJS signaling got wedged (e.g. unavailable-id loop or hung WS) and no guest is
      // currently attached, replace the signaling Peer cleanly using the exact same room code.
      if (
        this.countOpenHostConnections() === 0 &&
        (this.hostSignalingRetryCount >= 3 || downElapsed > 15000)
      ) {
        this.recreateHostSignalingPeer(code);
        this.signalingReconnectTimer = window.setTimeout(runAttempt, 5000);
        return;
      }

      if (peer.disconnected && !peer.destroyed) {
        try {
          peer.reconnect();
        } catch {
          // Will retry on next tick
        }
      }

      this.signalingReconnectTimer = window.setTimeout(runAttempt, 4500);
    };

    const peer = this.peer;
    if (peer && peer.disconnected && !peer.destroyed) {
      try {
        peer.reconnect();
      } catch {
        // Ignore immediate failure
      }
    }
    this.signalingReconnectTimer = window.setTimeout(runAttempt, 4500);
  }

  private startHostWatchdog(code: string) {
    this.clearHostWatchdog();
    this.hostWatchdogTimer = window.setInterval(() => {
      if (this.manualDisconnect || this.role !== 'host' || !this.authority) {
        this.clearHostWatchdog();
        return;
      }

      const now = Date.now();
      // Sweep truly dead/abandoned DataConnections so ghost guests never consume player slots
      this.hostConnections.forEach((entry, connKey) => {
        const silentTooLong = entry.playerId !== null && now - entry.lastHeardAt > 48000;
        const stuckOpening = !entry.conn.open && now - entry.createdAt > 18000;
        if (silentTooLong || stuckOpening) {
          this.removeHostGuestEntry(connKey, true);
          try {
            entry.conn.close();
          } catch {
            // ignore
          }
        }
      });

      const peer = this.peer;
      if (!peer || peer.destroyed || peer.disconnected || !peer.open) {
        if (this.hostSignalingDownSince === 0) {
          this.hostSignalingDownSince = now;
        }
        this.scheduleHostSignalingRetry(code);
      } else {
        this.hostSignalingDownSince = 0;
        this.hostSignalingRetryCount = 0;
      }
    }, 6000);
  }

  private finalizeRemoveHostGuest(playerId: string) {
    const existingTimer = this.p2pGraceTimers.get(playerId);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      this.p2pGraceTimers.delete(playerId);
    }
    if (!this.authority) return;
    const removed = this.authority.removePlayer(playerId);
    if (!removed.removedPlayer) return;

    if (removed.dropCrateEvent) {
      this.broadcastP2P({
        type: 'store:event',
        ...removed.dropCrateEvent,
      });
      this.callbacks.onStoreEvent(removed.dropCrateEvent);
    }

    const leftPayload = {
      playerId: removed.removedPlayer.id,
      playerName: removed.removedPlayer.name,
      hostId: this.authority.hostId,
      promotedHostId: null,
      players: removed.players,
    };
    this.broadcastP2P({ type: 'player:left', ...leftPayload });
    this.callbacks.onPlayerLeft(leftPayload);
  }

  private removeHostGuestEntry(connKey: string, immediateLeave = false) {
    const entry = this.hostConnections.get(connKey);
    if (!entry) return;
    this.hostConnections.delete(connKey);

    if (!entry.playerId || !this.authority) return;
    const playerId = entry.playerId;

    // If another live connection already rebound to this playerId, never remove them
    for (const other of this.hostConnections.values()) {
      if (other.playerId === playerId) {
        return;
      }
    }

    if (immediateLeave) {
      this.finalizeRemoveHostGuest(playerId);
      return;
    }

    // Reserve slot & held box for 25s so Android background/app-switch drops recover seamlessly
    const prevTimer = this.p2pGraceTimers.get(playerId);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }
    const timer = window.setTimeout(() => {
      this.p2pGraceTimers.delete(playerId);
      let isReattached = false;
      this.hostConnections.forEach((other) => {
        if (other.playerId === playerId) isReattached = true;
      });
      if (!isReattached) {
        this.finalizeRemoveHostGuest(playerId);
      }
    }, 25000);
    this.p2pGraceTimers.set(playerId, timer);
  }

  private attachHostGuestConnection(conn: DataConnection) {
    const connKey = conn.connectionId || `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const now = Date.now();
    this.hostConnections.set(connKey, {
      playerId: null,
      conn,
      createdAt: now,
      lastHeardAt: now,
    });

    let iceFailTimer: number | null = null;
    let iceRestartAttempted = false;

    const clearIceFailTimer = () => {
      if (iceFailTimer !== null) {
        window.clearTimeout(iceFailTimer);
        iceFailTimer = null;
      }
    };

    const cleanupGuest = (immediate = false) => {
      clearIceFailTimer();
      this.removeHostGuestEntry(connKey, immediate);
    };

    const monitorIceState = () => {
      const pc = this.getPeerConnection(conn);
      if (!pc || this.monitoredPeerConnections.has(pc)) return;
      this.monitoredPeerConnections.add(pc);

      const handleIceUpdate = () => {
        const iceState = pc.iceConnectionState;
        const connState = pc.connectionState;
        if (iceState === 'connected' || iceState === 'completed' || connState === 'connected') {
          clearIceFailTimer();
          return;
        }
        if (iceState === 'closed' || connState === 'closed') {
          cleanupGuest();
          return;
        }
        if (iceState === 'failed' || connState === 'failed') {
          if (!iceRestartAttempted && typeof pc.restartIce === 'function') {
            iceRestartAttempted = true;
            try {
              pc.restartIce();
            } catch {
              // ignore
            }
          }
          if (iceFailTimer === null) {
            iceFailTimer = window.setTimeout(() => {
              iceFailTimer = null;
              if (
                pc.iceConnectionState === 'failed' ||
                pc.iceConnectionState === 'closed' ||
                pc.connectionState === 'failed'
              ) {
                cleanupGuest();
              }
            }, 4500);
          }
        }
      };

      pc.addEventListener('iceconnectionstatechange', handleIceUpdate);
      pc.addEventListener('connectionstatechange', handleIceUpdate);
    };

    monitorIceState();
    window.setTimeout(monitorIceState, 150);

    conn.on('open', () => {
      const entry = this.hostConnections.get(connKey);
      if (entry) entry.lastHeardAt = Date.now();
      monitorIceState();
    });

    const handleGuestMessage = this.createPeerChunkDecoder((msg) => {
      if (!this.authority) return;
      const currentEntry = this.hostConnections.get(connKey);
      if (currentEntry) currentEntry.lastHeardAt = Date.now();
      const type = String(msg.type || '');

      if (type === 'ping') {
        this.sendPeerJson(conn, { type: 'pong', t: msg.t });
        return;
      }

      if (type === 'room:join') {
        const guestName = String(msg.playerName || 'Staf Toko');
        const reconnectPlayerId =
          typeof msg.reconnectPlayerId === 'string' ? msg.reconnectPlayerId : '';
        const existingRebind = reconnectPlayerId
          ? this.authority.getPlayer(reconnectPlayerId)
          : undefined;

        if (existingRebind && !existingRebind.isHost) {
          const graceTimer = this.p2pGraceTimers.get(existingRebind.id);
          if (graceTimer !== undefined) {
            window.clearTimeout(graceTimer);
            this.p2pGraceTimers.delete(existingRebind.id);
          }
          // Seamless reconnect: detach the stale DataConnection without kicking the player
          for (const [oldKey, oldEntry] of Array.from(this.hostConnections.entries())) {
            if (oldKey !== connKey && oldEntry.playerId === existingRebind.id) {
              this.hostConnections.delete(oldKey);
              try {
                oldEntry.conn.close();
              } catch {
                // Ignore
              }
            }
          }
          const entry = this.hostConnections.get(connKey);
          if (entry) entry.playerId = existingRebind.id;
          this.sendPeerJson(conn, {
            type: 'room:joined',
            roomCode: this.authority.code,
            playerId: existingRebind.id,
            isHost: false,
            hostId: this.authority.hostId,
            stateVersion: this.authority.stateVersion,
            players: this.authority.getPlayers(),
            store: this.authority.store,
            sim: this.authority.sim,
          });
          return;
        }

        // Sweep any dead closed connections before checking MAX_PLAYERS_PER_ROOM
        this.hostConnections.forEach((otherEntry, otherKey) => {
          if (otherKey !== connKey && !otherEntry.conn.open && Date.now() - otherEntry.createdAt > 5000) {
            this.removeHostGuestEntry(otherKey, true);
          }
        });

        const res = this.authority.addGuest(guestName);
        if (!res.ok) {
          this.sendPeerJson(conn, { type: 'room:error', message: res.reason });
          window.setTimeout(() => {
            try {
              conn.close();
            } catch {
              // Ignore
            }
          }, 150);
          return;
        }

        const entry = this.hostConnections.get(connKey);
        if (entry) entry.playerId = res.player.id;

        const players = this.authority.getPlayers();
        this.sendPeerJson(conn, {
          type: 'room:joined',
          roomCode: this.authority.code,
          playerId: res.player.id,
          isHost: false,
          hostId: this.authority.hostId,
          stateVersion: this.authority.stateVersion,
          players,
          store: this.authority.store,
          sim: this.authority.sim,
        });

        this.broadcastP2P(
          {
            type: 'player:joined',
            player: res.player,
            players,
          },
          connKey
        );
        this.callbacks.onPlayerJoined(res.player, players);
        return;
      }

      const entry = this.hostConnections.get(connKey);
      const guestId = entry?.playerId;
      if (!guestId) return;

      if (type === 'room:leave') {
        cleanupGuest(true);
        try {
          conn.close();
        } catch {
          // Ignore
        }
        return;
      }

      if (type === 'player:move') {
        const updated = this.authority.updatePlayerMove(
          guestId,
          Number(msg.x) || 0,
          Number(msg.y) || 1.65,
          Number(msg.z) || 0,
          Number(msg.yaw) || 0
        );
        if (!updated) return;
        const movePayload = {
          playerId: updated.id,
          x: updated.x,
          y: updated.y,
          z: updated.z,
          yaw: updated.yaw,
          heldBox: updated.heldBox,
          heldTrolleyBoxes: updated.heldTrolleyBoxes ?? null,
          heldTool: updated.heldTool ?? null,
        };
        this.broadcastP2P({ type: 'player:moved', ...movePayload }, connKey, true);
        this.callbacks.onPlayerMoved(movePayload);
        return;
      }

      if (type === 'store:action') {
        const res = this.authority.applyAction(guestId, msg.action as CoopStoreAction);
        if (!res.ok) {
          this.sendPeerJson(conn, { type: 'store:rejected', reason: res.reason });
          return;
        }
        this.broadcastP2P({ type: 'store:event', ...res.event });
        this.callbacks.onStoreEvent(res.event);
      }
    });

    conn.on('data', handleGuestMessage);
    conn.on('close', () => cleanupGuest(false));
    conn.on('error', () => {
      if (!conn.open) {
        cleanupGuest(false);
      }
    });
  }

  private scheduleGuestP2PReconnect(cleanCode: string, immediate = false): boolean {
    if (this.manualDisconnect || this.role !== 'guest' || this.roomCode !== cleanCode) {
      return false;
    }
    const isPausedOrOffline =
      (typeof document !== 'undefined' && document.hidden) ||
      (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (!immediate && !isPausedOrOffline && this.p2pReconnectAttempts >= 18) {
      return false;
    }
    if (!immediate && !isPausedOrOffline) {
      this.p2pReconnectAttempts += 1;
    }
    const delayMs = immediate
      ? 180
      : isPausedOrOffline
        ? 4500
        : Math.min(5500, 950 + this.p2pReconnectAttempts * 420);
    this.clearReconnectTimer();
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manualDisconnect || this.role !== 'guest' || this.roomCode !== cleanCode) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }
      this.startGuestP2P(cleanCode, this.playerName, this.playerId);
    }, delayMs);
    return true;
  }

  private startGuestP2P(
    roomCode: string,
    playerName: string,
    reconnectPlayerId: string | null = null,
    initialAttempt = 0
  ) {
    this.clearTimers();
    this.manualDisconnect = false;
    this.cleanupConnectionsOnly(Boolean(reconnectPlayerId && this.role === 'guest'));

    const cleanCode = roomCode.trim().toUpperCase();
    const targetPeerId = `${PEER_PREFIX}${cleanCode}`;
    const isReconnecting = Boolean(reconnectPlayerId && this.role === 'guest' && this.roomCode === cleanCode);
    let joined = false;

    const peer = this.createPeerInstance();
    this.peer = peer;

    const retryOrFailInitial = (errorMessage: string, delayMs = 950) => {
      if (this.peer !== peer) return;
      this.clearConnectTimeout();
      this.cleanupConnectionsOnly(isReconnecting);
      if (isReconnecting && this.scheduleGuestP2PReconnect(cleanCode)) {
        return;
      }
      if (!isReconnecting && initialAttempt < 1 && !this.manualDisconnect) {
        this.retryDelayTimer = window.setTimeout(() => {
          if (!this.manualDisconnect) {
            this.startGuestP2P(cleanCode, playerName, null, initialAttempt + 1);
          }
        }, delayMs);
        return;
      }
      this.callbacks.onRoomError(errorMessage);
    };

    this.connectTimeoutTimer = window.setTimeout(() => {
      if (!joined && this.peer === peer) {
        retryOrFailInitial(
          `Tidak dapat terhubung ke room "${cleanCode}". Pastikan Host masih aktif di dalam toko (pakai link web yang sama) atau coba ganti jaringan/Wi-Fi.`
        );
      }
    }, isReconnecting ? 16000 : 18000);

    peer.on('open', () => {
      if (this.peer !== peer) return;
      const conn = peer.connect(targetPeerId, {
        reliable: true,
        serialization: 'json',
      });
      this.guestConn = conn;

      let iceRestartTried = false;
      const attachGuestIceMonitor = () => {
        const pc = this.getPeerConnection(conn);
        if (!pc || this.monitoredPeerConnections.has(pc)) return;
        this.monitoredPeerConnections.add(pc);

        const onIceChange = () => {
          if (this.guestConn !== conn) return;
          const iceState = pc.iceConnectionState;
          const connState = pc.connectionState;
          if (iceState === 'failed' || connState === 'failed') {
            if (!iceRestartTried && typeof pc.restartIce === 'function') {
              iceRestartTried = true;
              try {
                pc.restartIce();
                return;
              } catch {
                // Fall through to close/retry
              }
            }
            if (!joined && !isReconnecting) {
              retryOrFailInitial(
                `Koneksi NAT/firewall ke room "${cleanCode}" gagal. Coba ganti jaringan atau coba ulang.`,
                800
              );
              return;
            }
            try {
              conn.close();
            } catch {
              // Ignore
            }
          } else if (iceState === 'closed' || connState === 'closed') {
            if (joined || isReconnecting) {
              try {
                conn.close();
              } catch {
                // Ignore
              }
            }
          }
        };

        pc.addEventListener('iceconnectionstatechange', onIceChange);
        pc.addEventListener('connectionstatechange', onIceChange);
      };

      attachGuestIceMonitor();
      window.setTimeout(attachGuestIceMonitor, 150);
      window.setTimeout(attachGuestIceMonitor, 500);

      conn.on('open', () => {
        if (this.guestConn !== conn) return;
        attachGuestIceMonitor();
        this.lastPongAt = Date.now();
        this.sendPeerJson(conn, {
          type: 'room:join',
          roomCode: cleanCode,
          playerName,
          reconnectPlayerId: isReconnecting ? reconnectPlayerId : undefined,
        });

        let lastHeartbeatTick = Date.now();
        this.heartbeatTimer = window.setInterval(() => {
          if (this.guestConn !== conn || !conn.open) return;
          const now = Date.now();
          // If the browser throttled timers (tab sleep / CPU hitch), grant a grace window
          // and probe immediately instead of kicking the player on wake-up.
          if (now - lastHeartbeatTick > 7000) {
            this.lastPongAt = Math.max(this.lastPongAt, now - 14000);
          }
          lastHeartbeatTick = now;

          if (now - this.lastPongAt > 42000) {
            try {
              conn.close();
            } catch {
              // Ignore
            }
            return;
          }
          // Non-volatile ping so weak-network congestion never drops heartbeats
          this.sendPeerJson(conn, { type: 'ping', t: now }, false);
        }, 3000);
      });

      const handleHostMessage = this.createPeerChunkDecoder((msg) => {
        this.lastPongAt = Date.now();
        if (msg.type === 'pong') {
          this.p2pReconnectAttempts = 0;
          if (typeof msg.t === 'number') {
            const sample = Math.max(0, Math.min(3000, Date.now() - msg.t));
            this.rttMs = this.rttMs === 0 ? sample : this.rttMs * 0.65 + sample * 0.35;
          }
          return;
        }

        if (msg.type === 'room:joined') {
          joined = true;
          this.p2pReconnectAttempts = 0;
          this.clearConnectTimeout();
          this.callbacks.onConnectionChange(true);
        } else if (msg.type === 'room:error') {
          joined = true;
          this.clearConnectTimeout();
          this.manualDisconnect = true;
        }
        this.handleIncomingServerMessage(msg);
      });

      conn.on('data', handleHostMessage);

      conn.on('close', () => {
        if (this.guestConn !== conn) return;
        this.clearHeartbeat();
        this.callbacks.onConnectionChange(false);

        if (!this.manualDisconnect && (joined || isReconnecting) && this.role === 'guest') {
          if (this.scheduleGuestP2PReconnect(cleanCode)) {
            return;
          }
          this.callbacks.onRoomError('Koneksi ke Host room terputus.');
          return;
        }

        if (!joined && !this.manualDisconnect) {
          retryOrFailInitial(`Koneksi ke room "${cleanCode}" terputus sebelum masuk.`, 900);
        }
      });

      conn.on('error', () => {
        if (this.guestConn !== conn || conn.open) return;
        if (!joined) {
          retryOrFailInitial(`Gagal menghubungi room "${cleanCode}".`, 900);
        }
      });
    });

    peer.on('disconnected', () => {
      if (!this.manualDisconnect && this.peer === peer && !peer.destroyed) {
        try {
          peer.reconnect();
        } catch {
          // Ignore signaling reconnect error
        }
      }
    });

    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      if (err.type === 'peer-unavailable') {
        if (isReconnecting && this.p2pReconnectAttempts < 8) {
          this.clearConnectTimeout();
          this.cleanupConnectionsOnly(true);
          if (this.scheduleGuestP2PReconnect(cleanCode)) {
            return;
          }
        }
        retryOrFailInitial(`Room "${cleanCode}" tidak ditemukan atau Host sudah tutup.`, 1200);
        return;
      }
      if (!joined) {
        retryOrFailInitial(
          `Gagal terhubung ke room "${cleanCode}". Periksa kode dan jaringanmu.`,
          1000
        );
      }
    });
  }

  // ==================== SHARED LIFECYCLE & ACTIONS ====================

  private clearReconnectTimer() {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearConnectTimeout() {
    if (this.connectTimeoutTimer !== null) {
      window.clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
  }

  private clearHeartbeat() {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearSignalingReconnect() {
    if (this.signalingReconnectTimer !== null) {
      window.clearTimeout(this.signalingReconnectTimer);
      this.signalingReconnectTimer = null;
    }
  }

  private clearHostWatchdog() {
    if (this.hostWatchdogTimer !== null) {
      window.clearInterval(this.hostWatchdogTimer);
      this.hostWatchdogTimer = null;
    }
  }

  private clearP2PGraceTimers() {
    this.p2pGraceTimers.forEach((timer) => window.clearTimeout(timer));
    this.p2pGraceTimers.clear();
  }

  private clearTimers() {
    this.clearReconnectTimer();
    this.clearConnectTimeout();
    if (this.retryDelayTimer !== null) {
      window.clearTimeout(this.retryDelayTimer);
      this.retryDelayTimer = null;
    }
    this.clearHeartbeat();
    this.clearSignalingReconnect();
    this.clearHostWatchdog();
    this.clearP2PGraceTimers();
  }

  private cleanupConnectionsOnly(preserveAuthority = false) {
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }

    if (!preserveAuthority) {
      this.hostConnections.forEach((entry) => {
        try {
          entry.conn.close();
        } catch {
          // Ignore
        }
      });
      this.hostConnections.clear();
    }

    if (this.guestConn) {
      try {
        this.guestConn.close();
      } catch {
        // Ignore
      }
      this.guestConn = null;
    }

    if (this.peer && !(preserveAuthority && this.role === 'host')) {
      try {
        this.peer.destroy();
      } catch {
        // Ignore
      }
      this.peer = null;
    }
    this.lastSentX = Number.NaN;
    this.lastSentY = Number.NaN;
    this.lastSentZ = Number.NaN;
    this.lastSentYaw = Number.NaN;
  }

  public createRoom(playerName: string, store: CoopStoreSnapshot) {
    const seq = ++this.connectSeq;
    this.manualDisconnect = true;
    this.clearTimers();
    this.cleanupConnectionsOnly();
    this.authority = null;
    this.role = 'solo';
    this.roomCode = null;
    this.playerId = null;

    this.playerName = playerName.trim() || 'Bos Toko';
    this.pendingCreateStore = store;
    this.pendingJoinCode = null;
    this.p2pReconnectAttempts = 0;
    this.wsReconnectAttempts = 0;

    void this.resolveTransport().then(async (mode) => {
      if (seq !== this.connectSeq) return;
      if (mode === 'ws') {
        this.connectSocket(() => {
          this.sendRaw({
            type: 'room:create',
            playerName: this.playerName,
            store: this.pendingCreateStore,
          });
        });
      } else {
        await this.resolveIceServers();
        if (seq !== this.connectSeq) return;
        this.startHostP2P(this.playerName, store);
      }
    });
  }

  public joinRoom(roomCode: string, playerName: string) {
    const seq = ++this.connectSeq;
    this.manualDisconnect = true;
    this.clearTimers();
    this.cleanupConnectionsOnly();
    this.authority = null;
    this.role = 'solo';
    this.roomCode = null;
    this.playerId = null;

    this.playerName = playerName.trim() || 'Staf Toko';
    this.pendingJoinCode = roomCode.trim().toUpperCase();
    this.pendingCreateStore = null;
    this.p2pReconnectAttempts = 0;
    this.wsReconnectAttempts = 0;

    void this.resolveTransport().then(async (mode) => {
      if (seq !== this.connectSeq) return;
      if (mode === 'ws') {
        this.connectSocket(() => {
          this.sendRaw({
            type: 'room:join',
            roomCode: this.pendingJoinCode,
            playerName: this.playerName,
          });
        });
      } else {
        await this.resolveIceServers();
        if (seq !== this.connectSeq) return;
        this.startGuestP2P(this.pendingJoinCode || roomCode, this.playerName);
      }
    });
  }

  public leaveRoom() {
    this.connectSeq += 1;
    this.manualDisconnect = true;
    this.clearTimers();

    if (this.transportMode === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendRaw({ type: 'room:leave' });
    } else if (this.transportMode === 'p2p' && this.role === 'guest' && this.guestConn?.open) {
      this.sendPeerJson(this.guestConn, { type: 'room:leave' });
    }

    this.cleanupConnectionsOnly();
    this.authority = null;
    this.role = 'solo';
    this.roomCode = null;
    this.playerId = null;
    this.callbacks.onConnectionChange(false);
  }

  public sendMove(x: number, y: number, z: number, yaw: number) {
    if (!this.isConnected() || this.role === 'solo') return;
    const now = performance.now();
    if (now - this.lastMoveSentAt < this.getRecommendedMoveIntervalMs()) return;

    const nx = Number(x.toFixed(2));
    const ny = Number(y.toFixed(2));
    const nz = Number(z.toFixed(2));
    const nyaw = Number(yaw.toFixed(2));
    if (
      Math.abs(nx - this.lastSentX) < 0.008 &&
      Math.abs(ny - this.lastSentY) < 0.008 &&
      Math.abs(nz - this.lastSentZ) < 0.008 &&
      Math.abs(nyaw - this.lastSentYaw) < 0.008
    ) {
      return;
    }
    this.lastMoveSentAt = now;
    this.lastSentX = nx;
    this.lastSentY = ny;
    this.lastSentZ = nz;
    this.lastSentYaw = nyaw;

    if (this.transportMode === 'p2p') {
      if (this.role === 'host' && this.authority && this.playerId) {
        const updated = this.authority.updatePlayerMove(this.playerId, nx, ny, nz, nyaw);
        if (!updated) return;
        this.broadcastP2P(
          {
            type: 'player:moved',
            playerId: updated.id,
            x: updated.x,
            y: updated.y,
            z: updated.z,
            yaw: updated.yaw,
            heldBox: updated.heldBox,
            heldTrolleyBoxes: updated.heldTrolleyBoxes ?? null,
            heldTool: updated.heldTool ?? null,
          },
          undefined,
          true
        );
      } else if (this.role === 'guest' && this.guestConn?.open) {
        this.sendPeerJson(
          this.guestConn,
          { type: 'player:move', x: nx, y: ny, z: nz, yaw: nyaw },
          true
        );
      }
      return;
    }

    if (this.ws && this.ws.bufferedAmount > WS_VOLATILE_BACKPRESSURE_LIMIT) {
      this.lastVolatileDropAt = performance.now();
      return;
    }
    this.sendRaw({
      type: 'player:move',
      x: nx,
      y: ny,
      z: nz,
      yaw: nyaw,
    });
  }

  public sendAction(action: CoopStoreAction): boolean {
    if (!this.isConnected() || this.role === 'solo') return false;

    if (this.transportMode === 'p2p') {
      if (this.role === 'host' && this.authority && this.playerId) {
        const res = this.authority.applyAction(this.playerId, action);
        if (!res.ok) {
          queueMicrotask(() => this.callbacks.onStoreRejected(res.reason));
          return true;
        }
        this.broadcastP2P({ type: 'store:event', ...res.event });
        queueMicrotask(() => this.callbacks.onStoreEvent(res.event));
        return true;
      }
      if (this.role === 'guest' && this.guestConn?.open) {
        this.sendPeerJson(this.guestConn, { type: 'store:action', action });
        return true;
      }
      return false;
    }

    this.sendRaw({ type: 'store:action', action });
    return true;
  }

  public sendCustomerTook(shelfIndex: number, slotIndex: number) {
    if (!this.isConnected() || this.role !== 'host') return;

    if (this.transportMode === 'p2p' && this.authority) {
      const updated = this.authority.applyCustomerTook(shelfIndex, slotIndex);
      if (!updated) return;
      this.broadcastP2P({
        type: 'sim:customer_took',
        shelfIndex,
        slotIndex,
        productId: updated.productId,
        count: updated.count,
      });
      return;
    }

    this.sendRaw({ type: 'sim:customer_took', shelfIndex, slotIndex });
  }

  public syncHostAuthoritySim(snapshot: CoopSimSnapshot) {
    if (!this.isConnected() || this.role !== 'host') return;
    if (this.transportMode === 'p2p' && this.authority) {
      this.authority.updateSimSnapshot(snapshot);
      return;
    }
    const now = performance.now();
    const activeKey = snapshot.activeCustomerIds
      ? snapshot.activeCustomerIds.map((id) => id ?? '').join(',')
      : (snapshot.activeCustomerId ?? '');
    const activeChanged = activeKey !== (this.lastWsSyncActiveId ?? '');
    if (!activeChanged && now - this.lastWsSyncSentAt < 450) return;
    if (!activeChanged && this.ws && this.ws.bufferedAmount > WS_VOLATILE_BACKPRESSURE_LIMIT) return;
    this.lastWsSyncSentAt = now;
    this.lastWsSyncActiveId = activeKey || null;
    this.sendRaw({ type: 'sim:snapshot', snapshot });
  }

  public sendSimSnapshot(snapshot: CoopSimSnapshot, reliable = false) {
    if (!this.isConnected() || this.role !== 'host') return;

    if (this.transportMode === 'p2p' && this.authority) {
      this.authority.updateSimSnapshot(snapshot);
      this.broadcastP2P({ type: 'sim:snapshot', snapshot }, undefined, !reliable);
      return;
    }

    if (!reliable && this.ws && this.ws.bufferedAmount > WS_VOLATILE_BACKPRESSURE_LIMIT) {
      this.lastVolatileDropAt = performance.now();
      return;
    }
    const activeKey = snapshot.activeCustomerIds
      ? snapshot.activeCustomerIds.map((id) => id ?? '').join(',')
      : (snapshot.activeCustomerId ?? '');
    this.lastWsSyncSentAt = performance.now();
    this.lastWsSyncActiveId = activeKey || null;
    this.sendRaw({ type: 'sim:snapshot', snapshot });
  }

  public dispose() {
    this.leaveRoom();
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.handleWindowUnload);
      window.removeEventListener('beforeunload', this.handleWindowUnload);
      window.removeEventListener('focus', this.handleResumeWake);
      window.removeEventListener('pageshow', this.handleResumeWake);
      window.removeEventListener('online', this.handleResumeWake);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  private sendRaw(payload: unknown) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }
}
