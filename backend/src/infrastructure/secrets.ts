import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto"
import type { Seal } from "../application/sign-in"
import type { SessionTokens } from "../modules/sessions"
import type { SecretVault } from "../modules/settings"
import type { SetupTokens } from "../modules/sign-in"

const KEY_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16
const CIPHER = "aes-256-gcm"

// One key per purpose, so that a value of one kind can never pass as another one.
const keyOf = (secret: string, purpose: string) => Buffer.from(hkdfSync("sha256", secret, "beliefloop", purpose, KEY_BYTES))

function createTokens(secret: string, purpose: string): SessionTokens & SetupTokens {
  const key = keyOf(secret, purpose)
  return {
    create: () => randomBytes(32).toString("base64url"),
    idOf: token => createHmac("sha256", key).update(token).digest("base64url"),
  }
}

export const createSessionTokens = (secret: string): SessionTokens => createTokens(secret, "session token v1")
// The code from the command line, and the cookie of the browser that redeemed it.
export const createSetupTokens = (secret: string): SetupTokens => createTokens(secret, "setup token v1")

// Encrypts and authenticates a short text for a cookie. Whoever holds it can neither read nor change it.
export function createSeal(secret: string, purpose: string): Seal {
  const key = keyOf(secret, purpose)
  return {
    close(text) {
      const nonce = randomBytes(NONCE_BYTES)
      const cipher = createCipheriv(CIPHER, key, nonce, { authTagLength: TAG_BYTES })
      const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final()])
      return Buffer.concat([nonce, cipher.getAuthTag(), sealed]).toString("base64url")
    },
    open(sealed) {
      const bytes = Buffer.from(sealed, "base64url")
      if (bytes.length < NONCE_BYTES + TAG_BYTES) return null
      try {
        const decipher = createDecipheriv(CIPHER, key, bytes.subarray(0, NONCE_BYTES), { authTagLength: TAG_BYTES })
        decipher.setAuthTag(bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES))
        return Buffer.concat([decipher.update(bytes.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8")
      } catch {
        return null
      }
    },
  }
}

// Each place has a key of its own, so a sealed secret opens nowhere else.
export const createVault = (secret: string): SecretVault => ({
  close: (place, text) => createSeal(secret, `setting ${place} v1`).close(text),
  open: (place, sealed) => createSeal(secret, `setting ${place} v1`).open(sealed),
})
