export const MAX_SHEET_AGE_DAYS: number;
export const FAQ_PLACEHOLDERS: string[];
export type SummaryRow = { key: string; label: { en: string; ar: string }; count: number; areaMin: number; areaMax: number; cashFrom: number };
export type Summary = { rows: SummaryRow[]; count: number; areaMin: number; areaMax: number; cashFrom: number; delivery: string | null; updated: string | null };
export function unitSummary(record: unknown): Summary | null;
export function sheetAgeDays(updated: string, now?: Date): number;
export function isSheetDate(s: unknown): boolean;
export function isSheetCurrent(record: unknown, now?: Date): boolean;
export function recordFor(unitsData: unknown, listingId: string): any;
export function liveSummary(record: unknown, listing: { status?: string } | null | undefined, now?: Date): Summary | null;
/** The data-units-summary attribute (ProjectDetails.astro): the summary the table prints, without the rows' key. */
export type UnitsSummaryData = Omit<Summary, 'rows'> & { listingId: string; rows: Omit<SummaryRow, 'key'>[] };
export function unitsSummaryData(summary: Summary | null, listingId: string): UnitsSummaryData | null;
export function sheetDateText(iso: string, locale: 'en' | 'ar'): string;
export function sheetVars(summary: Summary | null, locale: 'en' | 'ar'): Record<string, string | null> | null;
export function localFaq(faq: unknown, locale: 'en' | 'ar', vars: Record<string, string | null> | null): { id: string; q: string; a: string[] }[];
export function isDeliveryDate(s: unknown): boolean;
