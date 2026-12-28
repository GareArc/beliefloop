import { OperationError, OperationErrorCode } from "@beliefloop/contracts"

// The startup configuration of a model profile, or the credentials it names, cannot work. Retrying does not help, and
// every other call with this profile fails in the same way, so an operator has to correct it and restart. The message is
// fixed text of the gateway, and the fields are names from the configuration, never a key or a provider answer.
export class ModelConfigurationError extends OperationError {
  override name = "ModelConfigurationError"

  constructor(
    reason: string,
    readonly profile: { profile: string; provider: string; model: string },
  ) {
    super(OperationErrorCode.Misconfigured, reason)
  }
}
