/**
 * Shapes shared by the API and the web app.
 * Only transport-level types live here: no framework or database types.
 */

/** Payload returned by the API placeholder endpoint. */
export interface ApiPlaceholderResponse {
  readonly app: string;
  readonly status: 'ok';
}
