export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export async function sendSystemNotification(title: string, body: string, tag?: string): Promise<void> {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const options: NotificationOptions = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: tag || 'pockethost-status',
  };

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && 'showNotification' in reg) {
        await reg.showNotification(title, options);
        return;
      }
    }
    new Notification(title, options);
  } catch {
    // Fallback ignored if browser blocks background notification creation
  }
}

export class WakeLockController {
  private sentinel: WakeLockSentinel | null = null;
  private active = false;

  public async enable(): Promise<boolean> {
    this.active = true;
    return this.acquire();
  }

  public async acquire(): Promise<boolean> {
    if (!this.active) return false;
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return false;
    try {
      if (document.visibilityState === 'visible') {
        this.sentinel = await navigator.wakeLock.request('screen');
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  public async disable(): Promise<void> {
    this.active = false;
    if (this.sentinel) {
      try {
        await this.sentinel.release();
      } catch {
        // Ignore release errors
      }
      this.sentinel = null;
    }
  }

  public isHeld(): boolean {
    return Boolean(this.sentinel && !this.sentinel.released);
  }
}

/**
 * Silent low-power Web Audio pulse loop (user-initiated) to help keep mobile
 * browser tabs active when switching apps or locking the screen during transfers.
 */
export class BackgroundKeepAliveAudio {
  private ctx: AudioContext | null = null;
  private osc: OscillatorNode | null = null;
  private gain: GainNode | null = null;
  private running = false;

  public start(): boolean {
    if (this.running) return true;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return false;
      this.ctx = new AudioCtx();
      this.osc = this.ctx.createOscillator();
      this.gain = this.ctx.createGain();
      this.gain.gain.value = 0.0001; // Effectively silent
      this.osc.frequency.value = 20;
      this.osc.connect(this.gain);
      this.gain.connect(this.ctx.destination);
      this.osc.start();
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      this.running = true;
      return true;
    } catch {
      return false;
    }
  }

  public stop(): void {
    this.running = false;
    try {
      this.osc?.stop();
      this.osc?.disconnect();
      this.gain?.disconnect();
      void this.ctx?.close();
    } catch {
      // Ignore cleanup errors
    }
    this.osc = null;
    this.gain = null;
    this.ctx = null;
  }

  public isRunning(): boolean {
    return this.running;
  }
}
