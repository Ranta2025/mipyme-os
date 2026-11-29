/**
 * Domain failures of the identity block.
 *
 * Messages are for developers and logs only: the interface layer maps each error
 * to the stable code and the Spanish message of the contracts, so a web client
 * never switches on text written here.
 */

/** A business already exists: setup is refused from the second request on (S2). */
export class SetupAlreadyCompletedError extends Error {
  constructor() {
    super('The install already has a business.');
    this.name = 'SetupAlreadyCompletedError';
  }
}

/**
 * The username of the requested owner already exists. Only reachable when the
 * install is not fresh any more, so the client sees the same 409 as setup.
 */
export class UsernameAlreadyTakenError extends Error {
  constructor() {
    super('The requested username already exists.');
    this.name = 'UsernameAlreadyTakenError';
  }
}

/** No session, or an expired, revoked or orphaned one (S4, S5). */
export class UnauthenticatedError extends Error {
  constructor() {
    super('The request has no usable session.');
    this.name = 'UnauthenticatedError';
  }
}
