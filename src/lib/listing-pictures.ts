import own from 'virtual:bona-own-pictures';
import stored from '../data/storage-pictures.json';
import { HERO_PHONE, phoneCut, pictureAttrs, posterFor } from './pictures.mjs';
import type { Listing } from './listings';

type Photo = Listing['images'][number];
type Place = 'card' | 'cardWide' | 'strip' | 'hero' | 'portrait' | 'portraitTall' | 'band' | 'tour';
const sizes = { own, stored };

/** `srcset` and `sizes` of a listing photo in a place of the site: <img src={…} {...photoAttrs(img, 'card')} />. */
export const photoAttrs = (img: Photo, place: Place) => pictureAttrs(img, place, sizes);
/** The cut of a home hero photo for a phone as the attributes of a <source>, or undefined: src/lib/pictures.mjs. */
export const photoPhoneSource = (img: Photo) => { const srcset = phoneCut(img, sizes); return srcset && { media: HERO_PHONE, type: 'image/webp', srcset }; };
/** The still of a video that has no poster of its own. */
export const photoPoster = (img: Photo) => posterFor(img, sizes);
