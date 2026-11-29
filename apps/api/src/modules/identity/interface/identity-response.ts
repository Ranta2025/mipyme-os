/**
 * The slice of the HTTP response the identity endpoints use.
 *
 * A structural type keeps `express` types — not a dependency of the API — out of
 * the controllers, exactly like the logging middleware does with its request and
 * response views, and lets a test pass a plain object.
 */
export interface IdentityResponse {
  setHeader(name: string, value: string): unknown;
}
