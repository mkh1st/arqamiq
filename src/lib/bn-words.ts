import { MAX_POISHA, type Locale } from './money';

/**
 * Amount in words for receipts (CONTEXT §9): lakh/crore system.
 *   bn: "এক লক্ষ পঁচিশ হাজার টাকা মাত্র"   en: "One Lakh Twenty-Five Thousand Taka Only"
 * Bangla 0-99 are irregular, so they are a full table (standard Bangla Academy spellings).
 * ponytail: spellings need a native-speaker pass before go-live (tracked in the ledger).
 */
const BN = [
  'শূন্য', 'এক', 'দুই', 'তিন', 'চার', 'পাঁচ', 'ছয়', 'সাত', 'আট', 'নয়',
  'দশ', 'এগারো', 'বারো', 'তেরো', 'চৌদ্দ', 'পনেরো', 'ষোলো', 'সতেরো', 'আঠারো', 'ঊনিশ',
  'বিশ', 'একুশ', 'বাইশ', 'তেইশ', 'চব্বিশ', 'পঁচিশ', 'ছাব্বিশ', 'সাতাশ', 'আটাশ', 'ঊনত্রিশ',
  'ত্রিশ', 'একত্রিশ', 'বত্রিশ', 'তেত্রিশ', 'চৌত্রিশ', 'পঁয়ত্রিশ', 'ছত্রিশ', 'সাঁইত্রিশ', 'আটত্রিশ', 'ঊনচল্লিশ',
  'চল্লিশ', 'একচল্লিশ', 'বিয়াল্লিশ', 'তেতাল্লিশ', 'চুয়াল্লিশ', 'পঁয়তাল্লিশ', 'ছেচল্লিশ', 'সাতচল্লিশ', 'আটচল্লিশ', 'ঊনপঞ্চাশ',
  'পঞ্চাশ', 'একান্ন', 'বায়ান্ন', 'তিপ্পান্ন', 'চুয়ান্ন', 'পঞ্চান্ন', 'ছাপ্পান্ন', 'সাতান্ন', 'আটান্ন', 'ঊনষাট',
  'ষাট', 'একষট্টি', 'বাষট্টি', 'তেষট্টি', 'চৌষট্টি', 'পঁয়ষট্টি', 'ছেষট্টি', 'সাতষট্টি', 'আটষট্টি', 'ঊনসত্তর',
  'সত্তর', 'একাত্তর', 'বাহাত্তর', 'তিয়াত্তর', 'চুয়াত্তর', 'পঁচাত্তর', 'ছিয়াত্তর', 'সাতাত্তর', 'আটাত্তর', 'ঊনআশি',
  'আশি', 'একাশি', 'বিরাশি', 'তিরাশি', 'চুরাশি', 'পঁচাশি', 'ছিয়াশি', 'সাতাশি', 'অষ্টাশি', 'ঊননব্বই',
  'নব্বই', 'একানব্বই', 'বিরানব্বই', 'তিরানব্বই', 'চুরানব্বই', 'পঁচানব্বই', 'ছিয়ানব্বই', 'সাতানব্বই', 'আটানব্বই', 'নিরানব্বই',
];

const EN_ONES = [
  'Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
];
const EN_TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const en99 = (n: number): string => (n < 20 ? EN_ONES[n]! : EN_TENS[Math.floor(n / 10)]! + (n % 10 ? `-${EN_ONES[n % 10]}` : ''));

const divmod = (n: number, d: number): [number, number] => [(n - (n % d)) / d, n % d]; // exact for safe integers

/** n > 0, in words. The crore part can itself be >= 100, so it recurses. */
function words(n: number, locale: Locale): string {
  const [crore, r1] = divmod(n, 10_000_000);
  const [lakh, r2] = divmod(r1, 100_000);
  const [thousand, r3] = divmod(r2, 1_000);
  const [hundred, rest] = divmod(r3, 100);
  const bn = locale === 'bn';
  const small = (x: number) => (bn ? BN[x]! : en99(x));
  const parts: string[] = [];
  if (crore) parts.push(`${words(crore, locale)} ${bn ? 'কোটি' : 'Crore'}`);
  if (lakh) parts.push(`${small(lakh)} ${bn ? 'লক্ষ' : 'Lakh'}`);
  if (thousand) parts.push(`${small(thousand)} ${bn ? 'হাজার' : 'Thousand'}`);
  if (hundred) parts.push(bn ? `${BN[hundred]}শত` : `${EN_ONES[hundred]} Hundred`);
  if (rest) parts.push(small(rest));
  return parts.join(' ');
}

export function amountInWords(poisha: number, locale: Locale): string {
  if (!Number.isSafeInteger(poisha) || poisha < 0 || poisha > MAX_POISHA) {
    throw new RangeError(`amount must be a non-negative safe integer of poisha: ${poisha}`);
  }
  const [taka, paisa] = divmod(poisha, 100);
  const bn = locale === 'bn';
  const takaPart = `${taka === 0 ? (bn ? BN[0] : EN_ONES[0]) : words(taka, locale)} ${bn ? 'টাকা' : 'Taka'}`;
  const paisaPart = paisa ? `${bn ? BN[paisa] : en99(paisa)} ${bn ? 'পয়সা' : 'Paisa'}` : '';
  const body = taka === 0 && paisa ? paisaPart : paisa ? `${takaPart} ${bn ? 'ও' : 'and'} ${paisaPart}` : takaPart;
  return `${body} ${bn ? 'মাত্র' : 'Only'}`;
}
