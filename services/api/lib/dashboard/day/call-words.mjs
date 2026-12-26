/** What the Calls list and a call's own page both say: the kind of call, how it ended, how long it was. */
import { REASON_CODES, isOutbound } from '../render-calls.mjs';
import { WEB_SAVED } from '../../calls.mjs';

export const CALL_WORDS = Object.freeze({
  k_in: ['Incoming call', 'مكالمة واردة'], k_out: ['Outgoing call', 'مكالمة صادرة'], k_missed: ['Missed call', 'مكالمة فائتة'], k_web: ['Call on the website', 'مكالمة من الموقع'],
  hidden_number: ['Hidden number', 'رقم مخفي'], visitor: ['Website visitor', 'زائر الموقع'], not_answered: ['Not answered', 'لم يُرد عليها'],
  call_back: ['Call back', 'معاودة الاتصال'], call_again: ['Call again', 'اتصال مجددًا'], open_client: ['Open the client', 'فتح ملف العميل'],
  as_client: ['Saved as a client', 'حُفظ كعميل'],
  r_goodbye: ['Ended with goodbyes', 'انتهت بالتوديع'], r_caller_hung_up: ['Caller hung up', 'أنهى المتصل المكالمة'], r_time_limit: ['Time limit', 'انتهى الوقت المسموح'], r_cap: ['Daily limit', 'الحد اليومي'],
  r_owner_took_over: ['Owner took over', 'أكملها المالك'], r_limit: ['Time limit', 'انتهى الوقت المسموح'], r_service_restart: ['Line restarted', 'أُعيد تشغيل الخط'], r_failed: ['Failed', 'تعذّرت'], r_missed: ['Missed', 'فائتة'],
  r_silence: ['Silent caller', 'متصل صامت'], r_visitor: ['Visitor ended it', 'أنهاها الزائر'], r_closed: ['Connection closed', 'انقطع الاتصال'], r_abandoned: ['Page left open', 'بقيت الصفحة مفتوحة'],
  r_shutdown: ['Server restart', 'أُعيد تشغيل الخادم'], r_tamper: ['Stopped (bad data)', 'أُوقفت (بيانات غير سليمة)'], r_sideband_failed: ['Could not connect', 'تعذّر الاتصال'],
  r_no_answer: ['No answer', 'لم يُرد'], r_not_connected: ['Not connected', 'لم تتصل'], r_customer_hung_up: ['They hung up', 'أنهى العميل المكالمة'], r_staff_hung_up: ['Hung up by us', 'أنهيناها نحن'], r_off: ['Dialling was off', 'كان الاتصال موقوفًا'],
});

/** How a call ended, in this language; a reason we have no word for as it came, '' for none. */
export const reasonWords = (t, code) => (REASON_CODES.includes(code) ? t(`r_${code.replace(/ /g, '_')}`) : String(code ?? ''));

/** `45 s`, `2 min 05 s`. */
export function durationWords(seconds, lang) {
  const s = Math.max(0, Math.round(Number(seconds) || 0)); const [min, sec] = lang === 'ar' ? ['د', 'ث'] : ['min', 's'];
  return s < 60 ? `${s} ${sec}` : `${Math.floor(s / 60)} ${min} ${String(s % 60).padStart(2, '0')} ${sec}`;
}

/** `[icon, text key]` of a call. */
export const kindOf = (call) => (call.missed ? ['phone-missed', 'k_missed'] : call.kind === 'web' ? ['globe', 'k_web'] : isOutbound(call) ? ['phone-outgoing', 'k_out'] : ['phone-incoming', 'k_in']);

/** Did the visitor of a website call leave their details? The list has no `details`, so its summary says it. */
export const webSaved = (call) => Boolean(call.lead_id) || Boolean(call.details?.lead_saved) || String(call.summary ?? '').endsWith(WEB_SAVED);
