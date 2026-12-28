import type { ModelSettings } from "@beliefloop/contracts/http"
import { useState } from "react"
import { useApiMutation } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { Field, Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { searchChangeFor, searchProviders } from "@/features/model-providers/model-choice"
import { Note } from "@/features/model-providers/outcome-note"
import { useUiStore } from "@/store/ui"

// What Radix needs in place of an empty value.
const OTHER = "-"

export function ChooseSearchModelDialog({ settings, onClose }: { settings: ModelSettings; onClose: () => void }) {
  const showToast = useUiStore(state => state.showToast)
  const update = useApiMutation("updateModelSettings")
  const { embedding } = settings
  const providers = searchProviders(settings)
  const [name, setName] = useState(embedding.provider)
  const [chosen, setChosen] = useState(embedding.model)
  const [typed, setTyped] = useState("")
  const [dimensions, setDimensions] = useState("")
  const provider = settings.providers.find(each => each.name === name)
  // The present one stays among them, also if this version does not know it.
  const models = provider?.embeddingModels.map(({ model }) => model) ?? []
  const known = name === embedding.provider && !models.includes(embedding.model) ? [embedding.model, ...models] : models
  const isServer = provider?.baseUrl === null
  const isTyped = chosen === OTHER
  const isSame = name === embedding.provider && chosen === embedding.model
  const change = isSame ? null : searchChangeFor(settings, name, isTyped ? typed.trim() : chosen, dimensions)

  const chooseProvider = (next: string) => {
    setName(next)
    setChosen(settings.providers.find(each => each.name === next)?.embeddingModels[0]?.model ?? OTHER)
  }
  const save = () => {
    if (!change) return
    update.mutate(
      { body: { expectedVersion: settings.version, ...change } },
      {
        onSuccess: () => {
          showToast("The index for the new model is built in the background")
          onClose()
        },
      },
    )
  }

  return (
    <Modal
      open
      onOpenChange={open => !open && onClose()}
      title="Choose the model for the search"
      description="Choose the model that finds Beliefs by their meaning"
      locked={update.isPending}
    >
      <ModalBody className="space-y-4">
        <Field label="Provider" htmlFor="search-provider" hint="Add another provider first if it is not listed. One without its key is left out.">
          <Select value={name} onValueChange={chooseProvider} disabled={update.isPending}>
            <SelectTrigger id="search-provider" data-initial="">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {settings.providers
                .filter(each => each.name === embedding.provider || providers.includes(each))
                .map(each => (
                  <SelectItem key={each.name} value={each.name}>
                    {each.label}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Model" htmlFor="search-model">
          <Select value={chosen} onValueChange={setChosen} disabled={update.isPending}>
            <SelectTrigger id="search-model">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {known.map(model => (
                <SelectItem key={model} value={model}>
                  {model}
                </SelectItem>
              ))}
              {!isServer && <SelectItem value={OTHER}>Another model…</SelectItem>}
            </SelectContent>
          </Select>
        </Field>
        {isTyped && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name of the model" htmlFor="search-model-name" required hint="As the provider writes it.">
              <Input id="search-model-name" value={typed} onChange={event => setTyped(event.target.value)} disabled={update.isPending} />
            </Field>
            <Field
              label="Dimensions"
              htmlFor="search-dimensions"
              required={!models.includes(typed.trim())}
              hint="The length of its vectors, from its documentation."
            >
              <Input
                id="search-dimensions"
                inputMode="numeric"
                value={dimensions}
                onChange={event => setDimensions(event.target.value.trim())}
                disabled={update.isPending}
              />
            </Field>
          </div>
        )}
        {!isSame && (
          <Note tone="unsure" title="The index is built anew">
            {isServer
              ? "This server reads every Belief again, which costs nothing and can take a while."
              : `The text of every Belief goes to ${provider?.label ?? name}, and later every new Belief and every search. The provider can charge for that.`}{" "}
            The earlier index answers until the new one is ready.
          </Note>
        )}
        <ApiErrorBanner error={update.error} />
      </ModalBody>
      <ModalFooter>
        <Button disabled={!change || update.isPending} onClick={save}>
          {update.isPending ? "Saving…" : "Save and build the index"}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
