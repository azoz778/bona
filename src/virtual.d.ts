/** The size of every own listing photo (/listings/..., /land/...), measured by the build: scripts/media/pictures-integration.mjs. */
declare module 'virtual:bona-own-pictures' {
  const sizes: Record<string, { w: number; h: number }>;
  export default sizes;
}
