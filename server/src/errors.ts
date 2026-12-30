export const noModel = 'No model is set up. Set FLAGSWEEP_MODEL in .env, then restart the server.'

/** Shown to the person as it is written, so say what to do next. */
export class UserError extends Error {
  readonly statusCode: number
  constructor(message: string, statusCode = 400) {
    super(message)
    this.statusCode = statusCode
  }
}
