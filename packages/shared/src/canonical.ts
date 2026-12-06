import type { ChatMessage } from './enums';

/**
 * Canonical JSON for a session's messages. Used for storage and for the content hash that
 * powers duplicate detection, so the key order here must never change.
 */
export function canonicalMessagesJson(messages: readonly ChatMessage[]): string {
  return JSON.stringify(
    messages.map((m) => {
      const out: ChatMessage = {
        seq: m.seq,
        sender: m.sender,
        senderName: m.senderName,
        content: m.content,
        sentAt: m.sentAt,
      };
      if (m.rawSentAt !== undefined) out.rawSentAt = m.rawSentAt;
      return out;
    }),
  );
}

export async function sha256Hex(input: string | ArrayBuffer | Uint8Array): Promise<string> {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function messagesContentHash(messages: readonly ChatMessage[]): Promise<string> {
  return sha256Hex(canonicalMessagesJson(messages));
}

/**
 * Lightweight language guess for a conversation (stored on chat_sessions.language and used as the
 * translation source language). Script-based, so it is fast and needs no model.
 */
export function detectLanguage(text: string): string {
  let han = 0, kana = 0, hangul = 0, thai = 0, latin = 0, viet = 0;
  // South Asian scripts (ICX INR / PKR workspaces). Arabic script is counted as Urdu here.
  const indic: Record<string, number> = { hi: 0, bn: 0, pa: 0, ta: 0, te: 0, kn: 0, ur: 0 };
  for (const ch of text.slice(0, 4000)) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x3040 && cp <= 0x30ff) kana++;
    else if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf)) han++;
    else if (cp >= 0xac00 && cp <= 0xd7af) hangul++;
    else if (cp >= 0x0e00 && cp <= 0x0e7f) thai++;
    else if (cp >= 0x0900 && cp <= 0x097f) indic.hi!++;
    else if (cp >= 0x0980 && cp <= 0x09ff) indic.bn!++;
    else if (cp >= 0x0a00 && cp <= 0x0a7f) indic.pa!++;
    else if (cp >= 0x0b80 && cp <= 0x0bff) indic.ta!++;
    else if (cp >= 0x0c00 && cp <= 0x0c7f) indic.te!++;
    else if (cp >= 0x0c80 && cp <= 0x0cff) indic.kn!++;
    else if ((cp >= 0x0600 && cp <= 0x06ff) || (cp >= 0x0750 && cp <= 0x077f) || (cp >= 0xfb50 && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfeff)) indic.ur!++;
    else if (/[a-z]/i.test(ch)) latin++;
    if (/[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i.test(ch)) viet++;
  }
  // One CJK/Thai character carries roughly as much as a short Latin word, so a few are enough.
  if (kana >= 2 && kana >= han * 0.1) return 'ja';
  if (hangul >= 2 && hangul >= han && hangul >= latin * 0.1) return 'ko';
  if (thai >= 2 && thai >= latin * 0.1) return 'th';
  if (han >= 2 && han >= latin * 0.1) return 'zh';
  // Indic letters are closer to Latin letters in information per character.
  const [topIndic, topCount] = Object.entries(indic).sort((a, b) => b[1] - a[1])[0]!;
  if (topCount >= 3 && topCount >= latin * 0.3) return topIndic;
  if (viet > 2) return 'vi';
  return latin > 0 ? 'en' : topCount > 0 ? topIndic : 'unknown';
}

/**
 * Romanised Hindi / Urdu (and Telugu, Tamil, Bengali, see below) ("Hinglish", "Roman Urdu"), e.g. "sir mera deposit nahi aaya". Script-based
 * detection sees Latin letters and says English, so this looks for common Hindi / Urdu words.
 * Words that are also common English words ("main", "do", "to") are not counted.
 */
const ROMAN_STRONG = new Set([
  'nahi', 'nahin', 'nhi', 'nai', 'mera', 'meri', 'mere', 'mujhe', 'mujhko', 'hai', 'hain', 'kya', 'kyu', 'kyun', 'kyon', 'kab', 'kaise',
  'kitna', 'kitne', 'aap', 'aapka', 'aapki', 'apka', 'apki', 'bhai', 'bhaiya', 'paisa', 'paise', 'paisay', 'abhi', 'gaya', 'gayi', 'aaya',
  'aayi', 'aya', 'raha', 'rahi', 'rahe', 'kiya', 'kijiye', 'karo', 'krdo', 'kardo', 'karna', 'krna', 'chahiye', 'batao', 'bataiye', 'bataye',
  'hoga', 'hogi', 'mila', 'mili', 'bahut', 'bohot', 'bohat', 'shukriya', 'dhanyavad', 'jazakallah', 'yaar', 'theek', 'thik', 'accha', 'acha',
  'jaldi', 'galat', 'wapas', 'kaha', 'kahan', 'kuch', 'koi', 'sab', 'kab', 'tak', 'liye', 'wala', 'wali', 'tha', 'thi', 'hua', 'hui',
]);
// Romanised Telugu, Tamil and Bengali (also seen in the INR workspace), e.g. "Nenu meeku inkemaina sahayam cheyagalana?".
const ROMAN_STRONG_OTHER = [
  // Telugu
  'nenu', 'naaku', 'naku', 'meeku', 'miku', 'meeru', 'cheyandi', 'cheyyandi', 'cheyagalana', 'cheyagalanu', 'chesanu', 'chesaru', 'chestunna', 'chestunnanu',
  'chestunnamu', 'chesi', 'cheyakapothe', 'cheyadam', 'ledu', 'ledhu', 'undi', 'unnadi', 'unnayi', 'unnanu', 'emaina', 'inkemaina', 'enti', 'enduku', 'ekkada',
  'kosam', 'kuda', 'avunu', 'kaadu', 'sahayam', 'dhanyavadalu', 'cheppandi', 'raledu', 'vachindi', 'pampandi', 'chudandi', 'mariyu', 'andi', 'garu', 'ayyindi',
  'ayya', 'chala', 'konchem', 'dabbulu', 'dabbu', 'chestuna', 'chestunnaru', 'chirakestadi', 'memu', 'maa', 'mottam', 'mottaniki', 'artham', 'inka',
  'cherukoledu', 'chesukuntunnamu', 'sambandhinchi', 'prastutaniki', 'nunchi', 'lavadevini', 'dhriveekarinche', 'varaku', 'dayachesi', 'avagahanaku',
  // Tamil
  'ungal', 'ungaluku', 'illai', 'irukku', 'pannunga', 'panren', 'vanakkam', 'nandri', 'sollunga', 'eppo', 'epdi', 'romba', 'konjam', 'theriyala', 'varala',
  'vandhuchu', 'anuppunga',
  // Bengali
  'amar', 'apni', 'apnar', 'tumi', 'kichu', 'hoyni', 'hoyeche', 'dhonnobad', 'dhonnyobad', 'korun', 'korben', 'ashche', 'keno', 'kothay', 'ekhon', 'ektu',
];
for (const w of ROMAN_STRONG_OTHER) ROMAN_STRONG.add(w);
const TELUGU_ENDINGS = /(tunnamu|tunnanu|tunnaru|unnamu|unnanu|koledu|ledu|ledhu|aniki|inchi|andi)$/;
const ROMAN_WEAK = new Set(['ji', 'haan', 'han', 'na', 'ho', 'ke', 'ka', 'ki', 'se', 'ko', 'ye', 'yeh', 'wo', 'woh', 'bhi', 'mein', 'diya', 'de', 'karo', 'kar']);

export function isRomanizedSouthAsian(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  if (words.length === 0 || /[^\x00-\x7F₹]/.test(text.replace(/[‘’“”…–—]/g, ''))) return false;
  let strong = 0;
  let weak = 0;
  for (const w of words) {
    // Telugu verb / case endings ("chesukuntunnamu", "cherukoledu", "mottaniki") also mark a romanised Indian language.
    if (ROMAN_STRONG.has(w) || (w.length >= 6 && TELUGU_ENDINGS.test(w))) strong++;
    else if (ROMAN_WEAK.has(w)) weak++;
  }
  if (words.length <= 3) return strong >= 1;
  return (strong >= 1 && strong + weak >= 2) || strong >= 2;
}
