/**
 * Bonus: Voice "Ask the match" using Web Speech API (SpeechRecognition + optional SpeechSynthesis).
 */
export function isVoiceSupported() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function startVoiceRecognition({ onResult, onStateChange, onError }) {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    onError?.('Voice input is not supported in this browser. Try Chrome, Edge, or Safari.');
    return null;
  }

  const recognition = new SpeechRec();
  recognition.lang = 'en-IN';
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;
  recognition.continuous = false;

  recognition.onstart = () => onStateChange?.(true);
  recognition.onend = () => onStateChange?.(false);
  recognition.onerror = (ev) => {
    onStateChange?.(false);
    if (ev.error !== 'aborted') {
      onError?.(`Voice input error: ${ev.error}`);
    }
  };
  recognition.onresult = (ev) => {
    let transcript = '';
    let isFinal = false;
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      transcript += ev.results[i][0].transcript;
      if (ev.results[i].isFinal) isFinal = true;
    }
    onResult?.(transcript.trim(), isFinal);
  };

  recognition.start();
  return recognition;
}

export function speakAnswer(text) {
  if (!('speechSynthesis' in window) || !text) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-IN';
    utter.rate = 1.04;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore speech synthesis restrictions
  }
}
