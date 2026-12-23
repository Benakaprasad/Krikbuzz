/**
 * Bonus: Wicket Push Notifications (Notification API + SW subscription)
 * and lightweight Web Audio stadium chimes for wickets/sixes.
 */

let audioCtx = null;

function ensureAudioCtx() {
  if (!audioCtx && (window.AudioContext || window.webkitAudioContext)) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    audioCtx = new Ctx();
  }
  return audioCtx;
}

export function playCue(type) {
  try {
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume();

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (type === 'wicket') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(190, now + 0.28);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      osc.start(now);
      osc.stop(now + 0.32);
    } else if (type === 'six') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(523, now);
      osc.frequency.setValueAtTime(659, now + 0.09);
      osc.frequency.setValueAtTime(784, now + 0.18);
      gain.gain.setValueAtTime(0.07, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
      osc.start(now);
      osc.stop(now + 0.34);
    }
  } catch {
    // audio autoplay policy safe fallback
  }
}

export async function requestWicketAlertsPermission() {
  if (!('Notification' in window)) {
    return { granted: false, reason: 'Browser notifications are not supported on this device.' };
  }
  if (Notification.permission === 'granted') return { granted: true };
  if (Notification.permission === 'denied') {
    return { granted: false, reason: 'Notifications are blocked in browser settings.' };
  }
  const result = await Notification.requestPermission();
  return { granted: result === 'granted', reason: result !== 'granted' ? 'Notification permission denied.' : null };
}

export function showWicketNotification({ title, body }) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    if (navigator.serviceWorker?.controller) {
      navigator.serviceWorker.ready.then((reg) => {
        reg.showNotification(title, {
          body,
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          tag: 'krikbuzz-wicket',
          renotify: true,
        });
      }).catch(() => {});
    } else {
      new Notification(title, { body, icon: '/icons/icon-192.png' });
    }
  } catch {
    // fallback handled by in-app toast
  }
}
