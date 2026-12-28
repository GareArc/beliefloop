import type { ModelProviderCheck, ModelProviderKind, ModelSettings } from "@beliefloop/contracts/http"
import { ChevronDown, Loader2 } from "lucide-react"
import { useState } from "react"
import { useApiMutation } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { Field, Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { providerNameFor } from "@/features/model-providers/model-choice"
import { OutcomeNote } from "@/features/model-providers/outcome-note"

const describe = ({ defaultBaseUrl, baseUrls, needsKey, listsModels }: ModelProviderKind) =>
  [
    defaultBaseUrl === null ? "An address that the operator approved" : baseUrls.length > 1 ? "One address for each region" : new URL(defaultBaseUrl).host,
    needsKey ? "needs an API key" : "works without a key",
    listsModels ? null : "model names are typed",
  ]
    .filter(Boolean)
    .join(" · ")

// Kind, key, test. Nothing here chooses a model or starts paid work.
export function AddProviderDialog({
  settings,
  onClose,
  onChooseModel,
}: {
  settings: ModelSettings
  onClose: () => void
  onChooseModel: (provider: string) => void
}) {
  const [kind, setKind] = useState<ModelProviderKind | null>(null)
  const [name, setName] = useState("")
  const [address, setAddress] = useState("")
  const [key, setKey] = useState("")
  // With the address that was stored, because a key belongs to one address.
  const [added, setAdded] = useState<{ name: string; address: string } | null>(null)
  const [check, setCheck] = useState<ModelProviderCheck | null>(null)
  const update = useApiMutation("updateModelSettings")
  const test = useApiMutation("testModelProvider")

  const choose = (next: ModelProviderKind) => {
    setKind(next)
    setName(providerNameFor(settings, next))
    setAddress(next.defaultBaseUrl ?? "")
  }

  const addresses = kind ? [...new Set([...kind.baseUrls, ...settings.approvedBaseUrls])] : []
  const isPending = update.isPending || test.isPending
  const isMoved = added !== null && added.address !== address
  const canSave = Boolean(kind && name.trim() && address && (key.trim() || !kind.needsKey || (added && !isMoved)))

  // Saving is separate from testing, so a provider that is down at the moment can still be added.
  const saveAndTest = async () => {
    if (!kind) return
    setCheck(null)
    const provider = added?.name ?? name.trim()
    try {
      if (!added || isMoved || key.trim()) {
        await update.mutateAsync({
          body: {
            expectedVersion: settings.version,
            providers: { [provider]: { ...(!added && { adapter: kind.adapter }), baseUrl: address } },
            ...(key.trim() && { credentials: { [provider]: { action: "replace", value: key.trim() } } }),
          },
        })
        setAdded({ name: provider, address })
        setKey("")
        // The mutation remembers what it sent.
        update.reset()
      }
      setCheck(await test.mutateAsync({ params: { provider }, body: {} }))
    } catch {
      // The banner tells it.
    }
  }

  return (
    <Modal
      open
      onOpenChange={open => !open && onClose()}
      title={kind ? `Add ${kind.label}` : "Add provider"}
      description="Add a provider of language models"
      back={kind !== null && added === null}
      onBack={() => {
        setKind(null)
        setKey("")
        update.reset()
      }}
      locked={isPending}
    >
      <ModalBody className="space-y-4">
        {!kind && (
          <ul className="flex flex-col gap-2">
            {settings.providerKinds.map(each => (
              <li key={each.adapter}>
                <button
                  type="button"
                  onClick={() => choose(each)}
                  className="flex w-full cursor-pointer flex-col gap-0.5 rounded-[8px] border border-hairline px-3.5 py-2.5 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
                >
                  <span className="text-sm font-medium text-foreground">{each.label}</span>
                  <span className="text-xs text-muted-foreground">{describe(each)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        {kind && (
          <form
            id="add-provider"
            className="space-y-4"
            onSubmit={event => {
              event.preventDefault()
              void saveAndTest()
            }}
          >
            {(kind.defaultBaseUrl === null || kind.baseUrls.length > 1) && (
              <Field
                label="Address"
                htmlFor="provider-address"
                required
                hint={
                  kind.defaultBaseUrl === null
                    ? "The operator approves addresses with MODEL_ENDPOINT_ALLOWLIST. Any other one is refused."
                    : "A key works in the region where it was created."
                }
              >
                <AddressSelect id="provider-address" value={address} addresses={addresses} onChange={setAddress} disabled={isPending} />
              </Field>
            )}
            <Field
              label={kind.needsKey ? "API key" : "API key, if the server asks for one"}
              htmlFor="provider-key"
              required={kind.needsKey && (!added || isMoved)}
              hint={
                isMoved
                  ? "The address changed. Enter the key for it."
                  : added
                    ? "The key is stored. Enter another one to replace it."
                    : "It is stored encrypted and never shown again."
              }
            >
              <Input
                id="provider-key"
                data-initial=""
                type="password"
                autoComplete="new-password"
                value={key}
                onChange={event => setKey(event.target.value)}
                disabled={isPending}
              />
            </Field>
            {!added && (
              <Collapsible>
                <CollapsibleTrigger className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
                  <ChevronDown aria-hidden="true" className="size-3.5" />
                  Advanced
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-4 pt-3">
                  <Field
                    label="Name in BeliefLoop"
                    htmlFor="provider-name"
                    hint="Stands in front of the model in usage and prices. Lowercase letters, digits and hyphens."
                  >
                    <Input id="provider-name" value={name} onChange={event => setName(event.target.value)} disabled={isPending} />
                  </Field>
                  {kind.defaultBaseUrl !== null && kind.baseUrls.length === 1 && (
                    <Field label="Address" htmlFor="provider-address">
                      <AddressSelect id="provider-address" value={address} addresses={addresses} onChange={setAddress} disabled={isPending} />
                    </Field>
                  )}
                </CollapsibleContent>
              </Collapsible>
            )}
          </form>
        )}

        <ApiErrorBanner error={update.error ?? test.error} />
        {check && <OutcomeNote outcome={check.outcome} isKeyValid={check.isKeyValid} />}
      </ModalBody>
      {kind && (
        <ModalFooter>
          <Button type="submit" form="add-provider" variant={added ? "outline" : "default"} disabled={!canSave || isPending}>
            {isPending && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
            {added ? "Test again" : "Save and test"}
          </Button>
          {added && (
            <Button disabled={isPending || isMoved} onClick={() => onChooseModel(added.name)}>
              Choose a model
            </Button>
          )}
        </ModalFooter>
      )}
    </Modal>
  )
}

function AddressSelect({
  id,
  value,
  addresses,
  onChange,
  disabled,
}: {
  id: string
  value: string
  addresses: string[]
  onChange: (address: string) => void
  disabled: boolean
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id}>
        <SelectValue placeholder="Choose an approved address" />
      </SelectTrigger>
      <SelectContent>
        {addresses.map(address => (
          <SelectItem key={address} value={address}>
            {address}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
