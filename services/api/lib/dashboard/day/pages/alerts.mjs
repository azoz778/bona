/**
 * Phone alerts: the switch for this device (the Inbox's own panel, app.js) and what each alert means. The names are the ones the phone
 * shows (assets/sw.js), the rules are lib/alerts.mjs. There is one switch per device; an alert never holds a name or a message.
 */
import { box, empty, esc, icon } from '../parts.mjs';
import { INBOX_TEXTS, ALERT_STYLES, alertsPanel } from './inbox.mjs';

const TEXTS = Object.freeze({
  ...INBOX_TEXTS,
  devices_0: ['Not on for any of your devices yet', 'غير مفعّلة على أي من أجهزتك بعد'], devices_1: ['On for 1 of your devices', 'مفعّلة على جهاز واحد من أجهزتك'], devices_n: ['On for {n} of your devices', 'مفعّلة على {n} من أجهزتك'],
  each: ['Turn them on once on every phone and computer where you want them. Signing out of a device turns them off there', 'فعّلها مرة واحدة على كل جوال أو حاسوب تريدها عليه. تسجيل الخروج من الجهاز يوقفها عليه'],
  no_key: ['Phone alerts are not set up on the server', 'تنبيهات الجوال غير مهيأة على الخادم'], no_key_2: ['Until then, look at the Inbox for new messages', 'إلى ذلك الحين راجع المحادثات لمعرفة الرسائل الجديدة'],
  what: ['What each alert means', 'معنى كل تنبيه'], private_: ['An alert never shows a name or a message. Those are here, after you sign in', 'لا يعرض التنبيه اسمًا ولا رسالة. تجدها هنا بعد تسجيل الدخول'],
  a_in: ['A client wrote. It goes to the person who handles the chat, or to everyone when nobody does or when the client asked for a person', 'كتب عميل. يصل التنبيه إلى المسؤول عن المحادثة، أو إلى الجميع إن لم يكن لها مسؤول أو طلب العميل التحدث مع شخص'],
  a_in_3: ['No alert while Dana answers the chat herself', 'لا يصل تنبيه ما دامت دانة ترد على المحادثة بنفسها'],
  a_in_own: ['You also get this one when Bona’s WhatsApp line or Dana needs attention', 'يصلك هذا التنبيه أيضًا عندما يحتاج خط واتساب بونا أو دانة إلى متابعة'],
  a_in_2: ['At most one alert in 2 minutes for the same chat. A tap opens your newest unread chat', 'تنبيه واحد كل دقيقتين على الأكثر للمحادثة نفسها. الضغط عليه يفتح أحدث محادثة غير مقروءة لديك'],
  a_check: ['Somebody new wrote to Bona’s number and is not in the Inbox yet. You decide whether it is a client', 'كتب شخص جديد إلى رقم بونا وليس ضمن المحادثات بعد. أنت تقرر إن كان عميلًا'], a_check_2: ['Owners only. A tap opens the chats to check', 'للملاك فقط. الضغط عليه يفتح المحادثات التي تحتاج قرارك'],
  a_funds: ['Dana cannot answer calls and chats until Retell is topped up. A client may be waiting', 'لا تستطيع دانة الرد على المكالمات والمحادثات حتى يُشحن رصيد Retell. قد يكون عميل بانتظارك'], a_funds_2: ['Owners only. A tap opens the first unread chat, else the team page', 'للملاك فقط. الضغط عليه يفتح أول محادثة غير مقروءة، وإلا فصفحة الفريق'],
});

/** The name the phone shows (English on every phone, as in sw.js), the two lines about it, and whether only owners get it. */
const KINDS = [
  ['message-circle', 'New Bona message', 'a_in', false], ['user-plus', 'Bona: new chat to check', 'a_check', true], ['phone', 'Bona: Dana is out of Retell credit', 'a_funds', true],
];

const STYLES = `${ALERT_STYLES}
.al { display: grid; gap: 16px; max-inline-size: 720px; } .al .alerts { margin: 0; padding: 16px; border-radius: var(--r-card); font-size: var(--fs-base); }
.al-n { margin-block-end: 20px; padding: 0 4px; color: var(--text-2); } .al-n b { color: var(--text); } .kind { display: flex; gap: 14px; padding: 14px 16px; border-block-start: 1px solid var(--line); } .kind > .i { margin-block-start: 2px; color: var(--accent); } .kind p { margin-block-start: 4px; color: var(--text-2); }
.priv { padding: 12px 16px 16px; border-block-start: 1px solid var(--line); color: var(--text-2); }
`;

export const alertsPage = {
  texts: TEXTS,
  styles: STYLES,
  render(c) {
    const { t, me } = c;
    const n = c.section('alerts.devices', () => c.alertDevices(), null);
    const on = n === null ? '' : `<b>${esc(n === 0 ? t('devices_0') : n === 1 ? t('devices_1') : t('devices_n').replace('{n}', String(n)))}</b><br>`;
    const kinds = KINDS.filter(([, , , owners]) => !owners || me.role === 'owner').map(([name, says, key]) => `<li class="kind">${icon(name)}<div class="grow"><b><bdi lang="en">${esc(says)}</bdi></b><p>${esc(t(key))}</p><p>${esc(t(`${key}_2`))}</p>${key === 'a_in' ? `<p>${esc(t('a_in_3'))}</p>${me.role === 'owner' ? `<p>${esc(t('a_in_own'))}</p>` : ''}` : ''}</div></li>`).join('');
    // The switch stands above `#live`: app.js fills it once, and the page drawn again would empty it.
    return {
      title: t('alerts'),
      top: `<div class="page-h"><h1>${esc(t('alerts'))}</h1></div>${c.pushKey ? `<div class="al">${alertsPanel(t)}<p class="al-n" id="al-n" data-again>${on}${esc(t('each'))}</p></div>` : ''}`,
      body: `<div class="al">${c.pushKey ? '' : empty('bell', t('no_key'), t('no_key_2'))}${box({ id: 'kinds', title: t('what'), body: `<ul>${kinds}</ul><p class="priv">${esc(t('private_'))}</p>` })}</div>`,
    };
  },
};
