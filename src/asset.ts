/**
 * URL of a file in `public/`, relative to the page. The build uses `base: './'` so the
 * whole `dist/` folder works from any path (or unzipped from the delivery zip) with no
 * root-absolute URLs.
 */
export const asset = (path: string) => `${import.meta.env.BASE_URL}${path.replace(/^\/+/, '')}`
