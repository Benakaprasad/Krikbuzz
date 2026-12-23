/**
 * Two-layer chat moderation:
 * 1) Fast deterministic safety filter (zero latency, catches EN & Hinglish abuse, slurs, threats, spam links)
 * 2) Optional LLM toxicity classifier when an AI API key is configured (handles nuanced abuse)
 *
 * Returns { allowed: boolean, reason: string | null, layer: string }.
 * Blocked messages return HTTP 422 from POST /api/matches/:id/chat.
 */

const BLOCKED_PATTERNS = [
  // Direct English profanity & slurs (word-boundary aware)
  { re: /\b(fuck|fucking|fucker|motherfucker|shit|bullshit|bitch|asshole|bastard|dickhead|cunt|slut|whore|retard|retarded|faggot|nigger|nigga|pussy|cock|wanker|twat)\b/i, reason: 'Profanity or abusive language is not allowed in fan chat.' },
  // Common obfuscated variants
  { re: /\b(f[\W_]*u[\W_]*c[\W_]*k|s[\W_]*h[\W_]*i[\W_]*t|b[\W_]*i[\W_]*t[\W_]*c[\W_]*h|a[\W_]*s[\W_]*s[\W_]*h[\W_]*o[\W_]*l[\W_]*e)\b/i, reason: 'Obfuscated profanity is not allowed in fan chat.' },
  // Hinglish cricket-chat abuse
  { re: /\b(madarchod|bhenchod|behenchod|bhosdike|bsdk|chutiya|chutiye|gandu|harami|kamina|kamine|randi|lodu|laude|mc\b|bc\b|tmkc)\b/i, reason: 'Abusive language is not allowed in fan chat.' },
  // Violence / self-harm / threats
  { re: /\b(kill yourself|kys|i will kill|i'll kill|hope you die|go die|shoot you|bomb the stadium|stab you|murder you)\b/i, reason: 'Threats or violent content are strictly prohibited.' },
  // Harassment / personal insults commonly used in spam
  { re: /\b(idiot|moron|stupid loser|scumbag|piece of trash|you are worthless|shut up idiot)\b/i, reason: 'Please keep chat respectful and free of personal attacks.' },
  // Scam / phishing / crypto spam links
  { re: /(free\s+bet|guaranteed\s+fix|match\s+fix(?:ing)?|telegram\.me\/|t\.me\/|wa\.me\/|bit\.ly\/|crypto\s+giveaway|double\s+your\s+money)/i, reason: 'Promotional spam, betting scams, and suspicious links are blocked.' },
];

export function checkDeterministicModeration(text) {
  const cleaned = String(text || '').trim();
  if (!cleaned) {
    return { allowed: false, reason: 'Message cannot be empty.', layer: 'validation' };
  }
  if (cleaned.length > 280) {
    return { allowed: false, reason: 'Message must be 280 characters or fewer.', layer: 'validation' };
  }

  for (const rule of BLOCKED_PATTERNS) {
    if (rule.re.test(cleaned)) {
      return { allowed: false, reason: rule.reason, layer: 'rule-filter' };
    }
  }

  // Excessive repeated-character spam (e.g. "aaaaaaaaaaaaaaa")
  if (/(.)\1{14,}/i.test(cleaned)) {
    return { allowed: false, reason: 'Repeated character spam is not allowed.', layer: 'rule-filter' };
  }

  // Aggressive all-caps abuse (>24 letters, >90% uppercase)
  const letters = cleaned.replace(/[^a-zA-Z]/g, '');
  if (letters.length >= 24) {
    const upper = letters.replace(/[^A-Z]/g, '').length;
    if (upper / letters.length > 0.92 && /\b(hate|die|stupid|worst|trash|loser|fraud|cheat)\b/i.test(cleaned)) {
      return { allowed: false, reason: 'Aggressive or hostile messaging is not allowed.', layer: 'rule-filter' };
    }
  }

  return { allowed: true, reason: null, layer: 'rule-filter' };
}

export async function moderateChatMessage(text, aiService) {
  const fastCheck = checkDeterministicModeration(text);
  if (!fastCheck.allowed) return fastCheck;

  // Optional LLM moderation for subtle toxicity / hate / harassment
  if (aiService && aiService.hasLlm()) {
    try {
      const verdict = await aiService.moderateWithLlm(text);
      if (verdict && verdict.allowed === false) {
        return {
          allowed: false,
          reason: verdict.reason || 'Message flagged by AI moderation for respectful chat.',
          layer: 'llm-moderation',
        };
      }
      if (verdict && verdict.allowed === true) {
        return { allowed: true, reason: null, layer: 'llm-moderation' };
      }
    } catch {
      // Fail open to rule-filter if LLM is temporarily unavailable
    }
  }

  return fastCheck;
}
