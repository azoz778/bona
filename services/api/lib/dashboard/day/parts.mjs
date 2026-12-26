/** Small pieces every page of the new look uses. Each one escapes what it is given; `body` and `link` parts are ready HTML. */
import { esc, initials, maskPhone } from '../render.mjs';
import { icon } from './icons.mjs';

export { esc, icon };

const cls = (...names) => names.filter(Boolean).join(' ');

/** A person's name, else the last digits of the number, else "No name". Names are isolated: Arabic and English stand in one line. */
export function personName(t, name, phone = null) {
  const own = String(name ?? '').trim();
  if (own) return `<bdi>${esc(own)}</bdi>`;
  return phone ? `${esc(t('no_name'))} <bdi dir="ltr">${esc(maskPhone(phone))}</bdi>` : esc(t('no_name'));
}

/** A person is shown by initials, never by a picture. */
export const avatar = (name) => `<span class="av" aria-hidden="true">${String(name ?? '').trim() ? esc(initials(name)) : icon('user')}</span>`;

/** The title of a home in this language, else in the other one. */
export const homeTitle = (listing, lang) => listing?.title?.[lang] ?? listing?.title?.en ?? listing?.title?.ar ?? listing?.id ?? '';

/**
 * The photo of a home, from our own address (photo.mjs). Without a listing or a photo: a quiet tile. `large` is for the one big
 * photo on a client's page; `n` is the number of the photo, from 1. A photo that does not load is taken out by day.js, and the tile behind it shows.
 */
export function homePhoto(t, listing, { large = false, className = '', n = null, alt = null, lazy = true, id = '' } = {}) {
  const has = Boolean(listing?.id && listing.images?.[(n ?? 1) - 1]?.src);
  const img = has
    ? `<img src="/dashboard/day/photo/${encodeURIComponent(listing.id)}${n ? `/${n}` : ''}${large ? '/large' : ''}" alt="${esc(alt ?? homeTitle(listing, t.lang))}"${lazy ? ' loading="lazy"' : ''} decoding="async" data-photo>`
    : `<span class="vh">${esc(t('no_photo'))}</span>`;
  return `<span class="${cls('ph', className)}"${id ? ` id="${esc(id)}"` : ''}>${icon('building-2')}${img}</span>`;
}

/** A titled box. `id` marks it for the script and the tests; `link` is `[href, words]`. */
export function box({ id, title, link = null, body, className = '', again = false }) {
  return `<section class="${cls('box', className)}" id="${esc(id)}"${again ? ' data-again' : ''}><header><h2>${esc(title)}</h2>${link ? `<a href="${esc(link[0])}">${esc(link[1])}</a>` : ''}</header>${body}</section>`;
}

/** What a list says when there is nothing in it. */
export const empty = (iconName, title, line = '') => `<div class="empty">${icon(iconName)}<b>${esc(title)}</b>${line ? `<span>${esc(line)}</span>` : ''}</div>`;

/** A box whose data could not be read: the rest of the page is right. */
export const failedBox = (t, id, title) => box({ id, title, body: empty('circle-alert', t('part_failed'), t('part_failed_2')) });

/**
 * The attributes and hidden fields of a form day.js posts in place (`data-day`); without the script it is the same plain post.
 * `done` is what the toast says after it was saved. `undo`: the fields to post again, over the form's own, to take it back.
 * `next`: `[href, words]`, a link in the toast to the step that follows. `go`: the page that opens once it was saved, for a form
 * whose own page is then gone. `keep`: words typed into it are not drawn over (a form that always stands open). `{lead_id}` in either address (or any other key) is what the server answered.
 */
export function postForm({ action, fields = {}, done, undo = null, next = null, go = null, keep = false, className = '', body }) {
  const data = ` data-done="${esc(done)}"${undo ? ` data-undo="${esc(JSON.stringify(undo))}"` : ''}${next ? ` data-next="${esc(next[0])}" data-next-words="${esc(next[1])}"` : ''}${go ? ` data-go="${esc(go)}"` : ''}${keep ? ' data-keep' : ''}`;
  const hidden = Object.entries({ _dash: '1', ...fields }).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
  return `<form method="post" action="${esc(action)}" data-day${className ? ` class="${esc(className)}"` : ''}${data}>${hidden}${body}</form>`;
}
